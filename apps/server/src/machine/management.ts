import {entry,previewPath,receipt,guardName,reserveName,AddressError} from '../assets/default-address.js';
import {MiB,reserve,transfer} from '../assets/sandbox-storage.js';
import {approved,preflightData,prepareBundle,configuration,InvalidBundle,verifySaved} from '../assets/experience-package.js';
import {unshared} from '../assets/team-access.js';
import {registerSourceMachine,sourcePaths} from '../assets/source-import.js';
import {own,meta,state,revision,revisions,snapshots,differences,restore,HistoryError,requireValid} from '../assets/revisions.js';
import type {AttachmentStorage} from '../assets/files.js';
import {inspect,ReviewUnavailable,duplicateGroups,type Review,type Match} from '../assets/duplicates.js';
import {randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import {checkSubmission,splitTags} from '../assets/assist.js';
import {listCandidates,parseTagSelections,planTags,TagPolicyError,type PlannedTag,type TagSelection} from '../tags/store.js';
import {draftFor} from '../assets/documents.js';
import {bilingualTitle,contentFrom,contentKeys,isType,subtypes,uuid,validate,type AssetType,type Content,type Form} from '../assets/model.js';
import {normalizeRefs} from '../knowledge/store.js';
import {assetStore,type Asset} from '../assets/store.js';
import {BadQuery,choices,discover,filters,readTopics} from '../discovery/store.js';
import {prepareBody} from '../knowledge/store.js';

export type Grants=Record<'private_read'|'manage_assets'|'can_publish'|'can_withdraw'|'can_delete',boolean>;
export type Credential=Grants&{user_id:string;nickname:string;expires_at:Date};
export type AfterPublish=(owner:string,asset:string,previous?:string|null)=>Promise<void>;
type Authorize=(req:FastifyRequest,reply:FastifyReply)=>Promise<Credential|null|undefined>;
type Failure='INVALID_ARGUMENT'|'SCOPE_REQUIRED'|'ASSET_NOT_FOUND'|'CONFLICT';
type Reject=(req:FastifyRequest,reply:FastifyReply,code:Failure,detail?:string)=>FastifyReply;

const prefix='/api/v1/manage';
const listPath=prefix+'/assets';
const historyPath=listPath+'/:id/history';
const actions=['create','update','publish','withdraw','delete'] as const;
type Action=typeof actions[number];
const endpoint=(action:Action)=>action==='create'?listPath:listPath+'/:id/'+action;
// The global Origin exception is keyed by the matched Fastify route, not the raw URL.
export const managementWrites=new Set([prefix+'/app-upload',...sourcePaths,...actions.map(endpoint),listPath+'/check',historyPath+'/:revision/restore']);

function object(value:unknown):value is Form{
 return !!value&&typeof value==='object'&&!Array.isArray(value);
}
const only=(input:Form,allowed:string[])=>Object.keys(input).every(key=>allowed.includes(key));
const validText=(value:unknown):value is string=>typeof value==='string'&&!/[\0\p{Cs}]/u.test(value);
const statusOf=(a:Asset)=>a.published_revision_id?'public':a.working_status;
function summary(a:{id:string;type:AssetType;version?:number;content:Content;topic_name?:string|null},status?:string){
 const {title,summary,topic,tags}=a.content;
 return {...(a.content.experience?{experience:a.content.experience}:{}),asset_id:a.id,version:a.version,status,type:a.type,title,summary,topic,topic_name:a.topic_name??null,tags:splitTags(tags)};
}

// Whitelist the same textual fields as the web editor. Attachment metadata,
// materials, rich HTML and canonical references come only from the saved revision.
function changedContent(type:AssetType,input:Form,previous?:Content){
 const keys=contentKeys(type);
 if(!only(input,['status',...keys]))return;
 const content=previous?{...previous}:contentFrom(type,{});
 for(const key of keys){
  if(!Object.hasOwn(input,key))continue;
  const value=input[key];
  if(key==='tags'){
   // Strings are names; objects carry a stable {"id":"uuid"} choice for same-name words.
   const tagValid=Array.isArray(value)&&value.every(v=>{
    if(typeof v==='string')return validText(v)&&!!v.trim()&&!/[,，、\p{Cc}]/u.test(v)&&v.trim().length<=40;
    if(v&&typeof v==='object'){const id=(v as {id?:unknown;tag_id?:unknown}).id??(v as {tag_id?:unknown}).tag_id;return typeof id==='string'&&uuid.test(id);}
    return false;
   });
   if(!tagValid)return;
   content.tags=value.map(v=>typeof v==='string'?v.trim():'').filter(Boolean).join(', ');
  }else{
   if(!validText(value))return;
   content[key]=value.trim();
  }
 }
 content.title=bilingualTitle(content.title)||content.title;
 if(content.subtype&&!Object.hasOwn(subtypes,content.subtype))return;
 if(Object.hasOwn(input,'body')&&content.body!==previous?.body)delete content.bodyHtml;
 return content;
}

type Outcome={asset_id:string;status:string;version:number;warnings?:Match[]}|{validation:string}|Review|Failure;
async function write(db:Db,origins:ReadonlySet<string>,owner:string,id:string,action:Action,payload:Form,preview=false):Promise<Outcome>{
 const {confirm_duplicate:confirmation='',...body}=payload;
 if(typeof confirmation!=='string'||(confirmation&&(preview||action==='delete'||action==='withdraw')))return 'INVALID_ARGUMENT';
 const store=assetStore(db,origins);
 let current:Asset|undefined;
 let type:AssetType,changes:Form;
 if(action==='create'){
  if(typeof body.type!=='string'||!isType(body.type))return 'INVALID_ARGUMENT';
  ({type,...changes}=body);
 }else{
  const {version}=body;
  if(typeof version!=='number'||!Number.isSafeInteger(version)||version<1)return 'INVALID_ARGUMENT';
  if(action==='update'){
   if(!only(body,['version','changes'])||!object(body.changes)||!Object.keys(body.changes).length)return 'INVALID_ARGUMENT';
   changes=body.changes;
  }else{
   if(!only(body,['version','confirm'])||body.confirm!==true)return 'INVALID_ARGUMENT';
   changes={};
  }
  [current]=await store.owned(owner,id);
  if(!current||current.hidden_at)return 'ASSET_NOT_FOUND';
  if(current.version!==version||await draftFor(db,owner,id))return 'CONFLICT';
  if(action==='delete'||action==='withdraw'){
   if(action==='withdraw'&&!current.published_revision_id)return 'CONFLICT';
   if(!await store.removePublic(owner,id,version,action,'draft'))return 'CONFLICT';
   return {asset_id:id,version:version+1,status:action==='delete'?'deleted':'draft'};
  }
  if(current.published_revision_id){
   const live=(await store.visible(id))[0];
   if(!current.content.experience&&!live?.content.experience&&!changes.app)return 'CONFLICT';
   if(action==='publish'&&current.working_revision_id===current.published_revision_id)return 'CONFLICT';
  }
  type=current.type;
 }
 const status=Object.hasOwn(changes,'status')?changes.status:current?.working_status??'draft';
 if(status!=='draft'&&status!=='private')return 'INVALID_ARGUMENT';
 const publish=action==='publish';
 const {app:bundle,remove_app:remove,...text}=changes;
 if((bundle!==undefined||remove!==undefined)&&(!['skill','ai_app','agent'].includes(type)||
   remove!==undefined&&(remove!==true||bundle!==undefined||!current?.content.experience)))return 'INVALID_ARGUMENT';
 if(Buffer.byteLength(JSON.stringify(text))>256*1024)return 'INVALID_ARGUMENT';
 const content=changedContent(type,text,current?.content);
 if(!content)return 'INVALID_ARGUMENT';
 if(remove)content.experience=null;
 const persist=bundle===undefined?undefined:await prepareBundle(db,configuration(origins),id,owner,content,bundle);
 if(publish&&content.experience)await verifySaved(db,configuration(origins),id,content.experience);
 // Resolve names/ids to stable owner-scoped tag ids inside the same transaction.
 // Unchanged tags carry the previous revision binding; stale ids reject the write.
 const tagSelections:TagSelection[]=Object.hasOwn(changes,'tags')
  ?parseTagSelections(changes.tags)
  :parseTagSelections(content.tags);
 const tagPlan=await planTags(db,owner,tagSelections,current?.working_revision_id??null);
 content.tags=tagPlan.labels.join(', ');
 const bindings:PlannedTag[]=tagPlan.bindings;
 const validation=validate(type,content,publish||status==='private',choices(await readTopics(db)))
  ||await checkSubmission(db,content,publish,current?.content);
 if(validation)return {validation};
 if(!publish&&status!=='private'&&!content.experience)await guardName(db,owner,id,type,content.title);
 const path=(publish||status==='private'||content.experience)?await reserveName(db,owner,id,type,content.title,undefined,!publish&&!!content.experience):undefined;
 const normalized=await normalizeRefs(db,owner,content,origins);
 const review=await inspect(db,owner,current?.id??'',type,normalized,action+':'+status,current?.version??0,confirmation,!preview);
 if(preview)return {matches:review.matches};
 if(review.confirmation)return review;
 await persist?.();
 // assetStore normalizes body references for both create and update.
 if(current){
  if(!await store.update(owner,id,current.version,content,status,publish,false,false,bindings))return 'CONFLICT';
 }else await store.create(owner,type,content,status,false,id,bindings);
 return {...receipt(origins,path&&!publish&&(content.experience||current?.published_revision_id)?previewPath(path):path),
 ...(content.experience?{experience:content.experience}:{}),asset_id:id,version:(current?.version??0)+1,status:publish?'public':status,
  ...(review.matches.length?{warnings:review.matches}:{})};
}

export function management(app:FastifyInstance,db:Db,origins:ReadonlySet<string>,authorize:Authorize,reject:Reject,afterPublish:AfterPublish,files?:AttachmentStorage){
 registerSourceMachine(app,db,authorize);
 app.post(prefix+'/app-upload',{bodyLimit:5*1024*1024},async(req,reply)=>{
  const actor=await authorize(req,reply);
  if(!actor)return;
  const config=configuration(origins);
  if(config&&!config.sandbox&&object(req.body)&&req.body.op==='begin')return {legacy:true};
  if(!config?.sandbox)return reject(req,reply,'INVALID_ARGUMENT');
  if(process.env.ICE_APP_STORAGE==='private-pg-v1'&&object(req.body)&&req.body.op==='begin'&&'review' in req.body){
   try{await preflightData(db,config,actor.user_id,req.body.review)}
   catch(error){return reject(req,reply,'INVALID_ARGUMENT',error instanceof InvalidBundle?error.message:'应用预检不可用。')}
  }
  try{return await transfer(config.root,actor.user_id,'static',req.body)}
  catch{return reject(req,reply,'INVALID_ARGUMENT','分块、归属、可用空间或上传期限无效。')}
 });
 for(const mode of ['list','revision','compare','restore'] as const){
   const suffix=mode==='list'?'':'/:revision'+(mode==='revision'?'':'/'+mode);
   app.route({method:mode==='restore'?'POST':'GET',url:historyPath+suffix,bodyLimit:4096,handler:async(req,reply)=>{
     const token=await authorize(req,reply);
     if(!token)return;
     const owner=token.user_id,{id,revision:rev}=req.params as {id:string;revision:string};
     const q=req.query as Record<string,string>;
     try{
       requireValid(only(q,mode==='list'?['cursor','limit']:mode==='compare'?['against']:[])&&Object.values(q).every(validText));
       if(mode==='restore'){
         const b=req.body;
         requireValid(req.headers['content-type']?.split(';')[0].trim().toLowerCase()==='application/json'&&object(b)&&only(b,['version','confirm','confirm_duplicate'])&&b.confirm===true&&typeof b.version==='number'&&(b.confirm_duplicate===undefined||typeof b.confirm_duplicate==='string'));
         return await restore(db,owner,id,rev,b.version,origins,files,b.confirm_duplicate);
       }
       const a=await own(db,owner,id);
       if(mode==='list'){
         requireValid(q.limit===undefined||/^[1-9]\d?$/.test(q.limit));
         const {rows,next_cursor}=await revisions(db,id,Number(q.limit??10),0,q.cursor);
         return {...state(a),items:rows.map(r=>meta(a,r)),next_cursor};
       }
       const row=await revision(db,id,rev);
       if(mode==='revision'){
         const [item]=await snapshots(db,owner,a,[row],origins);
         return {...state(a),...item};
       }
       const [from,to]=await snapshots(db,owner,a,[row,await revision(db,id,q.against??a.working_revision_id)],origins);
       return {...state(a),from,to,changes:differences(from,to)};
     }catch(e){
       if(!(e instanceof HistoryError))throw e;
       const code=e.review?'DUPLICATE_CONFIRMATION_REQUIRED':e.status===409?'CONFLICT':e.status===404?'ASSET_NOT_FOUND':e.status===503?'SERVICE_UNAVAILABLE':'INVALID_ARGUMENT';
       return reply.code(e.status).send({error:{code,message:e.message},request_id:req.id,...e.review});
     }
   }});
 }
 app.get(prefix+'/topics',async(req,reply)=>{
  if(!await authorize(req,reply))return;
  return {items:(await readTopics(db)).map(({id,name})=>({id,name}))};
 });
 app.get(prefix+'/tags',async(req,reply)=>{
  const token=await authorize(req,reply);
  if(token)return {items:await listCandidates(db,token.user_id)};
 });
 app.get(listPath,async(req,reply)=>{
  const token=await authorize(req,reply);
  if(!token)return;
  const query=req.query as Form;
  const {status=''}=query;
  if(!only(query,['q','type','topic_id','status','days','tag','sort','limit','cursor'])||!Object.values(query).every(validText)
   ||typeof status!=='string'||!['','draft','private','public'].includes(status))
   return reject(req,reply,'INVALID_ARGUMENT');
  try{
   const {items,total,next_cursor}=await discover(db,filters(query),{owner:token.user_id,managementStatus:status},origins);
   return {items:items.map(a=>({...summary(a,a.visibility),...receipt(origins,entry(a)),modified:!!a.modified,updated:a.updated})),total,next_cursor};
  }catch(error){
   if(error instanceof BadQuery)return reject(req,reply,'INVALID_ARGUMENT');
   throw error;
  }
 });
 app.get(listPath+'/:id',async(req,reply)=>{
  const token=await authorize(req,reply);
  if(!token)return;
  const {id}=req.params as {id:string};
  if(!uuid.test(id))return reject(req,reply,'INVALID_ARGUMENT');
  const [asset]=await assetStore(db,origins).owned(token.user_id,id);
  if(!asset||asset.hidden_at)return reject(req,reply,'ASSET_NOT_FOUND');
  const {content}=prepareBody(asset.content,origins);
  const fields=Object.fromEntries(contentKeys(asset.type).map(k=>[k,content[k]??'']));
  const path=entry({...asset,visibility:statusOf(asset),modified:!!asset.published_revision_id&&asset.published_revision_id!==asset.working_revision_id});
  return {...fields,...summary(asset,statusOf(asset)),...receipt(origins,path)};
 });

 app.get(prefix+'/duplicates',async(req,reply)=>{
  const token=await authorize(req,reply);
  if(!token)return;
  const q=req.query as Form;
  const {cursor='',limit='20'}=q;
  if(!only(q,['cursor','limit'])||!validText(cursor)||cursor&&!uuid.test(cursor)||!validText(limit)||!/^([1-9][0-9]?|100)$/.test(limit))
   return reject(req,reply,'INVALID_ARGUMENT');
  return duplicateGroups(db,token.user_id,false,cursor,Number(limit));
 });

 for(const command of [...actions,'check'] as const)app.post(command==='check'?listPath+'/check':endpoint(command),{bodyLimit:['create','update','check'].includes(command)?24*1024*1024:256*1024},async(req,reply)=>{
  const token=await authorize(req,reply);
  if(!token)return;
  if(command!=='check'&&command!=='create'&&command!=='update'&&!token[`can_${command}`])return reject(req,reply,'SCOPE_REQUIRED');
  const body=req.body;
  if(req.headers['content-type']?.split(';')[0].trim().toLowerCase()!=='application/json'||!object(body)||Object.keys(req.query as Form).length)
   return reject(req,reply,'INVALID_ARGUMENT');
  const envelope={...body};
  if(object(envelope.changes)){
   const {app:_,...rest}=envelope.changes;
   envelope.changes=rest;
  }
  delete envelope.app;
  if(Buffer.byteLength(JSON.stringify(envelope))>262144)return reject(req,reply,'INVALID_ARGUMENT');
  const preview=command==='check';
  const {asset_id,...fields}=body;
  const action=command==='check'?(asset_id===undefined?'create':'update'):command;
  const id=action==='create'?randomUUID():preview?asset_id:(req.params as {id:string}).id;
  if(typeof id!=='string')return reject(req,reply,'INVALID_ARGUMENT');
  if(!uuid.test(id))return reject(req,reply,'INVALID_ARGUMENT');
  // Roll back provisional words on preview, duplicate confirmation and rejected writes.
  const incoming=object(body.changes)?body.changes.app:body.app;
  const config=configuration(origins);
  let release:(()=>void)|undefined;
  if(config?.sandbox&&process.env.ICE_APP_STORAGE!=='private-pg-v1'&&object(incoming)&&typeof incoming.sha256==='string'&&approved(config,id,incoming.sha256)&&Array.isArray(incoming.files)&&
     incoming.files.some(f=>object(f)&&f.path==='schema.json')){
   try{release=await reserve(config.root,'data',MiB,db)}
   catch{return reject(req,reply,'INVALID_ARGUMENT','应用数据容量或登记状态不可用。')}
  }
  const rollback = {result: null as Outcome|null};
  const save=async(conn:Db)=>{
   const outcome=await write(conn,origins,token.user_id,id,action,preview?fields:body,preview);
   if(preview||typeof outcome==='string'||!('asset_id' in outcome)){
    rollback.result=outcome;
    throw rollback;
   }
   return outcome;
  };
  try{
   // Share the web editor's per-document lock; a snapshot cannot land between
   // the pending-save check and the optimistic versioned write.
   const result:Outcome=await (db.serialized?db.serialized(id,save):save(db)).catch(error=>{
    if(error===rollback && rollback.result!==null)return rollback.result;
    throw error;
   });
   if(result==='CONFLICT'&&['delete','withdraw','publish'].includes(action)&&
      (await db.query(`SELECT FROM assets WHERE owner_id=$1 AND id=$2 AND deleted_at IS NULL AND NOT (${unshared})`,[token.user_id,id])).rows.length)
    return reject(req,reply,'CONFLICT','请升级客户端并在网页中核对团队发布状态，先撤回团队版再操作。');
   if(typeof result==='string')return reject(req,reply,result);
   if('validation' in result)return reject(req,reply,'INVALID_ARGUMENT',result.validation);
   if('matches' in result&&result.confirmation)return reply.code(409).send({
    error:{code:'DUPLICATE_CONFIRMATION_REQUIRED',message:'发现高度重复资产，请先对比再决定是否继续。'},
    request_id:req.id,...result});
   if(action==='publish')await afterPublish(token.user_id,id);
   return result;
  }catch(error){
   if(error instanceof AddressError)return reply.code(error.code==='PATH_CONFLICT'?409:400).send({error:{code:error.code,message:error.message},request_id:req.id});
   if(error instanceof InvalidBundle)return reject(req,reply,'INVALID_ARGUMENT',error.message);
   if(error instanceof ReviewUnavailable)return reply.code(503).send({
    error:{code:'DUPLICATE_CHECK_UNAVAILABLE',message:'查重暂时不可用，未写入。请稍后重试。'},request_id:req.id});
   if(error instanceof TagPolicyError)return reply.code(422).send({
    error:{code:error.code,message:error.message,...(error.candidates?{candidates:error.candidates}:{})},request_id:req.id});
   const e=error as {code?:string;knowledge?:boolean;statusCode?:number};
   if(e.code==='23503')return reject(req,reply,'CONFLICT');
   if(e.knowledge&&e.statusCode===400)return reject(req,reply,'INVALID_ARGUMENT');
   throw error;
  }finally{release?.()}
 });
}
