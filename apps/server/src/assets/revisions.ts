import {AddressError,guardName} from './default-address.js';
import {createHash} from 'node:crypto';
import type {Db} from '../db.js';
import {hydrateMany} from '../knowledge/store.js';
import {matches} from '../knowledge/search.js';
import {choices,readTopics} from '../discovery/store.js';
import {planTags,TagPolicyError} from '../tags/store.js';
import {assetStore,type Asset} from './store.js';
import {configuration,verifySaved} from '../assets/experience-package.js';
import {contentKeys,fileList,uuid,validate,type Content} from './model.js';
import {draftFor,historical,safeMetadata} from './documents.js';
import {inspect,ReviewUnavailable,type Review} from './duplicates.js';
import {checkSubmission,splitTags} from './assist.js';
import {renderedText} from './rich-content.js';
import type {AttachmentStorage} from './files.js';

export class HistoryError extends Error{
 constructor(public status:number,message:string,public review?:Review,public code?:'PATH_CONFLICT'){super(message);}
}
function missing():never{throw new HistoryError(404,'资产或修订不可用。');}
function blocked(message:string):never{throw new HistoryError(409,message);}
export function requireValid(ok:unknown):asserts ok{
 if(!ok)throw new HistoryError(400,'请核对资产、修订、工作版本和确认参数。');
}
export async function own(db:Db,owner:string,id:string,lock=false){
 requireValid(uuid.test(id));
 const a=(await db.query<Asset>(`SELECT a.id,a.type,a.version,a.working_status,a.working_revision_id,a.published_revision_id,r.content
 FROM assets a JOIN users u ON u.id=a.owner_id JOIN asset_revisions r ON r.asset_id=a.id AND r.id=a.working_revision_id
 WHERE a.id=$1 AND a.owner_id=$2 AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL`+
 (lock?' FOR UPDATE OF a FOR SHARE OF u':''),[id,owner])).rows[0];
 return a??missing();
}
export const state=(a:Asset)=>({asset_id:a.id,type:a.type,version:a.version,working_status:a.working_status,
 working_revision_id:a.working_revision_id,published_revision_id:a.published_revision_id});
type Row={revision_id:string;created_at:string;content:Content};
const select="SELECT id AS revision_id,created_at,content FROM asset_revisions WHERE asset_id=$1";
export async function revision(db:Db,id:string,rev:string){
 requireValid(uuid.test(rev));
 return (await db.query<Row>(select+' AND id=$2',[id,rev])).rows[0]??missing();
}
export async function revisions(db:Db,id:string,limit:number,offset=0,cursor?:string){
 requireValid(Number.isSafeInteger(limit)&&limit>0&&limit<=50&&Number.isSafeInteger(offset)&&offset>=0&&offset<=1000000);
 if(cursor!==undefined)await revision(db,id,cursor);
 const {rows}=await db.query<Row>(select+` AND ($4::uuid IS NULL OR (created_at,id) <
 (SELECT created_at,id FROM asset_revisions WHERE asset_id=$1 AND id=$4))
 ORDER BY created_at DESC,id DESC LIMIT $2 OFFSET $3`,[id,limit+1,offset,cursor??null]);
 return {rows:rows.slice(0,limit),next_cursor:rows.length>limit?rows[limit-1].revision_id:null};
}
export function meta(a:Asset,row:Row){
 return {...(row.content.experience?{experience:row.content.experience}:{}),revision_id:row.revision_id,created_at:row.created_at,title:row.content.title,
   working:row.revision_id===a.working_revision_id,published:row.revision_id===a.published_revision_id};
}
// Resolve both sides under today's permissions. Never spread stored Content into a response.
export async function snapshots(db:Db,owner:string,a:Asset,rows:Row[],origins:ReadonlySet<string>){
 const hydrated=await hydrateMany(db,owner,rows.map(r=>r.content),false,origins);
 return hydrated.map((c,i)=>{
   const fields:Record<string,string>={};
   for(const key of contentKeys(a.type))fields[key]=key==='body'&&c.bodyHtml?renderedText(c.bodyHtml):c[key]||'';
   const files=safeMetadata(c).map(f=>({...f,access:f.access||'follow'}));
   const materials=(c.materialViews??[]).map(({title,href,access})=>({title,href,access}));
   return {...meta(a,rows[i]),fields,files,materials,html:c.bodyHtml||'',
     unavailable:materials.length!==(rows[i].content.materials?.length??0)||fields.body.includes('[引用不可用]')};
 });
}
export type Snapshot=Awaited<ReturnType<typeof snapshots>>[number];
export function differences(from:Snapshot,to:Snapshot){
 const values=(s:Snapshot):Record<string,unknown>=>({...s.fields,experience:s.experience??null,files:s.files,materials:s.materials});
 const left=values(from),right=values(to);
 return Object.keys(left).filter(k=>JSON.stringify(left[k])!==JSON.stringify(right[k])||k==='body'&&from.html!==to.html)
   .map(field=>({field,before:left[field],after:right[field],...(field==='body'&&left.body===right.body?{format_only:true}:{})}));
}
export function privateCopy(s:Snapshot){
 const hide=<T>(v:T)=>({...v,access:'private'});
 return {...s,files:s.files.map(hide),materials:s.materials.map(hide)};
}
async function verifyFiles(content:Content,files?:AttachmentStorage){
 const list=fileList(content);
 for(const m of (content.bodyHtml||'').matchAll(/data-file="([^"]+)"/g))
   if(!list.some(f=>f.id===m[1]))blocked('正文图片已失效，无法完整恢复。');
 for(const file of list){
   if(!files||!uuid.test(file.id))blocked('历史附件不可用。');
   try{
     const hash=createHash('sha256');
     let size=0;
     if(files.stream){
       for await(const chunk of await files.stream(file)){size+=chunk.length;hash.update(chunk);}
     }else{
       const bytes=await files.read(file);size=bytes.length;hash.update(bytes);
     }
     if(size!==file.size||file.sha256&&hash.digest('hex')!==file.sha256)throw Error();
   }catch{blocked('附件缺失或校验失败，无法完整恢复。');}
 }
}
export async function restore(db:Db,owner:string,id:string,rev:string,version:number,origins:ReadonlySet<string>,files?:AttachmentStorage,confirmation=''){
 requireValid(uuid.test(id)&&uuid.test(rev)&&Number.isSafeInteger(version)&&version>0&&typeof confirmation==='string');
 const write=async(conn:Db)=>{
   const a=await own(conn,owner,id,true);
   if(a.version!==version||a.working_revision_id===rev)blocked('工作版已更新，请重新比较。');
   if(await draftFor(conn,owner,id))blocked('请先处理未保存的内容。');
   const content=await historical(conn,id,rev)??missing();
   await guardName(conn,owner,id,a.type,content.title);
   const [source,current]=await snapshots(conn,owner,a,[await revision(conn,id,rev),await revision(conn,id,a.working_revision_id)],origins);
   const refs=new Set(content.refs??[]);
   if(source.unavailable||(await matches(conn,owner,[...refs])).length!==refs.size)blocked('引用或资料已失效，无法完整恢复。');
   if(!differences(current,privateCopy(source)).length)blocked('内容相同，无需恢复。');
   const error=validate(a.type,content,a.working_status==='private',choices(await readTopics(conn)))||await checkSubmission(conn,content,false,a.content);
   if(error)blocked(error);
   const tags=(await conn.query<{selected_id:string}>(`SELECT b.selected_id FROM asset_revision_tags b
      JOIN tags t ON t.id=b.tag_id WHERE b.asset_id=$1 AND b.revision_id=$2 AND t.status='active'
      ORDER BY b.position FOR SHARE OF t`,[id,rev])).rows;
   if(tags.length!==splitTags(content.tags||'').length)blocked('历史标签已停用或绑定缺失，无法完整恢复。');
   const plan=await planTags(conn,owner,tags.map(t=>({id:t.selected_id})),rev);
   if(plan.bindings.length!==tags.length)blocked('历史标签已合并，无法完整恢复。');
   if(content.experience)try{await verifySaved(conn,configuration(origins),id,content.experience);}catch{blocked('体验包暂不可用。');}
   await verifyFiles(content,files);
   const review=await inspect(conn,owner,id,a.type,content,'history',version,confirmation,true,owner,rev);
   if(review.confirmation)throw new HistoryError(409,'发现高度重复资产，请核对后再确认。',review);
   if(!await assetStore(conn,origins).update(owner,id,version,content,a.working_status,false,false,false,plan.bindings,true))
     blocked('工作版已更新，请重新比较。');
   return {...state(await own(conn,owner,id)),restored_from:rev};
 };
 try{
   if(!db.serialized)throw new HistoryError(503,'事务服务不可用。');
   return await db.serialized(id,write);
 }catch(e){
   if(e instanceof AddressError){
     if(e.code==='PATH_CONFLICT')throw new HistoryError(409,e.message,undefined,e.code);
     blocked(e.message);
   }
   if(e instanceof TagPolicyError)blocked(e.message);
   if(e instanceof ReviewUnavailable)throw new HistoryError(503,'查重暂不可用，未恢复。');
   throw e;
 }
}
