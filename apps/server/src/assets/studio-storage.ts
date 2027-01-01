import {AddressError,guardName} from './default-address.js';
import {randomUUID} from 'node:crypto';
import type {Db} from '../db.js';
import {readTopics} from '../discovery/store.js';
import {parseTagSelections,planTags,TagPolicyError} from '../tags/store.js';
import {checkSubmission} from './assist.js';
import {working} from './chat-intent.js';
import {draftFor} from './documents.js';
import {inspect,ReviewUnavailable} from './duplicates.js';
import {fileList,contentFrom,contentKeys,isType,subtypes,uuid,validate,type AssetType} from './model.js';
import {assetStore,type Asset} from './store.js';
import {StudioError,type Draft,type Snapshot,type Target} from './studio-protocol.js';

const unavailable=()=>new StudioError(404,'未找到可编辑的本人资产。');
const conflict=()=>new StudioError(409,'工作版已变化，请重新选择资产并比较差异。');

export async function findTargets(db:Db,owner:string,query:string,type?:AssetType):Promise<Target[]>{
  if(!uuid.test(owner)||typeof query!=='string'||query.length>240||query.includes('\0')||
    (type!==undefined&&!isType(type)))throw new StudioError(422,'请检查资产类型和搜索词。');
  return (await db.query<Target>(`SELECT a.id,a.type,a.version,coalesce(r.content->>'title','') AS title,
      left(coalesce(r.content->>'summary',''),72) AS summary,to_char(a.updated_at,'YYYY-MM-DD') AS updated
    FROM assets a JOIN users u ON a.owner_id=u.id
    JOIN asset_revisions r ON r.id=a.working_revision_id AND r.asset_id=a.id
    WHERE a.owner_id=$1 AND u.disabled_at IS NULL AND a.hidden_at IS NULL AND a.deleted_at IS NULL
      AND ($2::text IS NULL OR a.type=$2)
      AND (a.id::text=$3 OR strpos(lower(coalesce(r.content->>'title','')),lower($3))>0)
      AND NOT EXISTS (SELECT 1 FROM document_drafts d WHERE d.owner_id=a.owner_id AND d.doc_id=a.id AND d.base_version>=0)
    ORDER BY (a.id::text=$3) DESC,(lower(coalesce(r.content->>'title',''))=lower($3)) DESC,
      a.updated_at DESC,a.id LIMIT 10`,[owner,type??null,query.trim()])).rows;
}

async function editable(db:Db,owner:string,id:string,lock:boolean){
  if(!uuid.test(owner)||!uuid.test(id))throw unavailable();
  const a=await working(db,owner,id,lock);
  if(!a)throw unavailable();
  if(await draftFor(db,owner,id))throw new StudioError(409,'有未完成的编辑，请先在工作区处理。');
  return a;
}

async function current(db:Db,owner:string,id:string,version:number,lock:boolean){
  const a=await editable(db,owner,id,lock);
  if(a.version!==version)throw conflict();
  return a;
}

// A snapshot is a text projection. Never hand object keys, raw HTML or private bindings to the planner.
function snapshot(a:Asset):Snapshot{
  const content=contentFrom(a.type,Object.fromEntries(contentKeys(a.type).map(k=>[k,a.content[k]])),undefined,true);
  return {id:a.id,type:a.type,version:a.version,title:content.title,content,status:a.working_status,
    bodyLocked:!!(a.content.bodyHtml||a.content.refs?.length),files:fileList(a.content).length};
}

export async function readTarget(db:Db,owner:string,id:string,version:number):Promise<Snapshot>{
  return snapshot(await current(db,owner,id,version,false));
}

// Used for a read-only comparison, or to restore a saved, unmodified card.
// Edits and writes still require the exact expected version.
export async function readSavedTarget(db:Db,owner:string,previous:Snapshot,lock=false):Promise<Snapshot>{
  const a=await editable(db,owner,previous.id,lock);
  if(a.type!==previous.type||a.version<previous.version)throw conflict();
  return snapshot(a);
}

// Called inside the proposal/receipt transaction. Undo supplies the prior text with the latest target.
// Omitted keys retain their values. Explicit empty strings clear them, including during undo.
export async function saveDraft(tx:Db,owner:string,draft:Draft,target?:Target,confirmation=''):Promise<Snapshot>{
  if(!uuid.test(owner)||!(await tx.query('SELECT 1 FROM users WHERE id=$1 AND disabled_at IS NULL FOR SHARE',[owner])).rows.length)
    throw unavailable();
  if(!draft||!isType(draft.type)||!draft.values||typeof draft.values!=='object'||Array.isArray(draft.values)||target===null)
    throw new StudioError(422,'请检查草稿类型与字段。');
  const {type,values}=draft;
  const keys=contentKeys(type);
  const patch=Object.entries(values);
  if(!patch.length||patch.some(([k,v])=>!keys.some(key=>key===k)||typeof v!=='string'||v.includes('\0')))
    throw new StudioError(422,'草稿含有不适用于此类型的字段。');
  const a=target===undefined?undefined:await current(tx,owner,target.id,target.version,true);
  if(a&&(a.type!==type||a.type!==target?.type))throw conflict();
  const content=a?{...a.content,...values}:contentFrom(type,values,undefined,true);
  if(!keys.some(k=>content[k]?.trim()))throw new StudioError(422,'请先填写草稿内容。');
  if(content.body!==a?.content.body&&(a?.content.bodyHtml||a?.content.refs?.length||content.body.includes('[[')))
    throw new StudioError(422,'请在工作区编辑富文本或引用正文。');
  if(type==='tool'&&content.subtype&&!Object.hasOwn(subtypes,content.subtype))
    throw new StudioError(422,'请选择有效的工具类型。');
  if(a&&keys.every(k=>a.content[k]===content[k]))return snapshot(a);
  const topics=(await readTopics(tx)).map(t=>[t.id,t.name] as const);
  const error=validate(type,content,a?.working_status==='private',topics)||await checkSubmission(tx,content,false,a?.content);
  if(error)throw new StudioError(422,error);
  try{
    const id=a?.id??randomUUID();
    await guardName(tx,owner,id,type,content.title);
    const review=await inspect(tx,owner,a?.id??'',type,content,'studio',a?.version??0,confirmation,true);
    if(review.confirmation)throw new StudioError(409,'存在相似资产，请确认是否继续保存。',review.confirmation);
    const plan=await planTags(tx,owner,parseTagSelections(content.tags),a?.working_revision_id);
    if(!a||content.tags!==a.content.tags)content.tags=plan.labels.join(', ');
    const store=assetStore(tx);
    if(a){
      if(!await store.update(owner,id,a.version,content,a.working_status,false,false,false,plan.bindings,true))throw conflict();
    }else{
      await store.create(owner,type,content,'draft',false,id,plan.bindings,true);
    }
    const saved=await working(tx,owner,id);
    if(!saved)throw conflict();
    return snapshot(saved);
  }catch(e){
    if(e instanceof AddressError)throw new StudioError(409,e.message);
    if(e instanceof TagPolicyError)throw new StudioError(422,e.message);
    if(e instanceof ReviewUnavailable)throw new StudioError(503,'查重暂不可用，请稍后重试。');
    throw e;
  }
}
