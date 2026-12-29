import {teamGrant,teamRevision} from './team-access.js';
import {createHash,randomUUID} from 'node:crypto';
import type {Db} from '../db.js';
import {Invalid,type Redactions} from './extract-review.js';
import {wholeMaterial} from './material-pages.js';
import {uuid} from './model.js';
import {StudioError,type Input,type Remote,type Source,type Target} from './studio-protocol.js';
import {cleanPng,describeImage} from './studio-vision.js';

const limit=20*1024*1024;
function invalid():never{throw new StudioError(400,'材料格式不正确，请检查后重新添加。');}
function unreadable(index:number):never{
 throw new StudioError(400,'第 '+(index+1)+' 份材料无法读取，请移除或替换后重新发送。');
}
function overflow():never{throw new StudioError(413,'每批最多 5 份、20 MiB、500 页和 24 万字，请分批处理。');}

// Match discovery's working / public / team precedence. Never expose the
// working version of someone else's asset, even as a change counter.
export const visibleAssets=(revision:string,selection='')=>`FROM assets a ${selection}
 JOIN users author_user ON author_user.id=a.owner_id AND author_user.disabled_at IS NULL
 JOIN users viewer ON viewer.id=$1 AND viewer.disabled_at IS NULL
 JOIN asset_revisions r ON r.asset_id=a.id AND r.id=${revision}
 WHERE a.hidden_at IS NULL AND a.deleted_at IS NULL`;
const visible=visibleAssets('CASE WHEN a.owner_id=$1 THEN a.working_revision_id ELSE coalesce(a.published_revision_id,'+teamRevision+') END');
const projection=`a.id,a.type,r.content->>'title' AS title,r.id AS revision,
 CASE WHEN a.owner_id=$1 THEN a.version END AS working,
 CASE WHEN a.owner_id<>$1 AND a.published_revision_id IS NULL THEN ${teamGrant} END AS grant_id`;
type Visible=Omit<Target,'version'>&{working:number|null;revision:string;grant_id:string|null};
export function stamp(row:Pick<Visible,'working'|'revision'|'grant_id'>){
 return row.working??(1+createHash('sha256').update(row.revision+':'+(row.grant_id??'public')).digest().readUIntBE(0,6));
}
export async function searchReferences(db:Db,owner:string,query:string):Promise<Target[]>{
 if(typeof query!=='string'||query.length>240||query.includes('\0'))return invalid();
 const result=await db.query<Visible>(`SELECT ${projection} ${visible}
  AND strpos(lower(r.content->>'title'),lower($2))>0
  ORDER BY (a.owner_id=$1) DESC,lower(r.content->>'title'),a.id LIMIT 10`,[owner,query.trim()]);
 return result.rows.map(row=>({id:row.id,type:row.type,title:row.title,version:stamp(row)}));
}

async function reference(db:Db,owner:string,id?:string,version?:number){
 if(typeof id!=='string'||!uuid.test(id)||!Number.isSafeInteger(version)||!version||version<1)return invalid();
 const row=(await db.query<Visible&{summary:string;body:string}>(`SELECT ${projection},
   r.content->>'summary' AS summary,r.content->>'body' AS body ${visible} AND a.id=$2`,[owner,id])).rows[0];
 if(!row)throw new StudioError(404,'引用不可用，请重新选择可见资产。');
 if(stamp(row)!==version)throw new StudioError(409,'引用的版本已变化，请重新选择。');
 return row;
}

export async function recheckSources(db:Db,owner:string,sources:Pick<Source,'kind'|'assetId'|'version'>[]){
 for(const source of sources)if(source.kind==='asset')await reference(db,owner,source.assetId,source.version);
}

// Object spread in the conversation copies this accounting, but JSON and
// the model projection never receive it. Count blank pages and original bytes.
const usage=Symbol('source usage');
type Measured=Source&{[usage]?:{pages:number;bytes:number;fingerprint?:string}};

function prepare(inputs:Input[],total:number){
 if(!Array.isArray(inputs))return invalid();
 if(inputs.length>5)return overflow();
 return inputs.map((item,index)=>{
  if(!item||typeof item!=='object'||Array.isArray(item))return invalid();
  const keys=Object.keys(item).sort().join(',');
  if(keys==='withheldImage'&&'withheldImage' in item&&item.withheldImage===true)return item;
  if(keys==='assetId,version'&&'assetId' in item)return item;
  if(keys==='text'&&'text' in item){
   if(typeof item.text!=='string'||!item.text.trim()||item.text.includes('\0'))return invalid();
   if(item.text.length>240000||(total+=Buffer.byteLength(item.text))>limit)return overflow();
   return item;
  }
  if(keys!=='data,filename'||!('filename' in item))return invalid();
  const {filename,data}=item;
  if(typeof filename!=='string'||filename.length>255||/[\\/:\p{Cc}\p{Cf}]/u.test(filename)||
    !/^.+\.(pdf|pptx|txt|md|png)$/i.test(filename)||typeof data!=='string'||!data)return unreadable(index);
  if(data.length>4*Math.ceil((limit-total)/3))return overflow();
  const bytes=Buffer.from(data,'base64');
  if((total+=bytes.length)>limit)return overflow();
  if(!bytes.length||bytes.toString('base64')!==data)return unreadable(index);
  return {filename,bytes};
 });
}

function conceal(sources:Source[],redactions:Redactions){
 try{
  const pages=sources.flatMap(source=>source.pages);
  // A label can end a page and its value start the next file. Learn both
  // across boundaries and independently so adjacent labels cannot hide one another.
  const joined=pages.map(page=>page.text).join('\n');
  if(/-----BEGIN [^-\n]*PRIVATE KEY-----/i.test(joined))throw new StudioError(400,'请移除材料中的私钥后重试。');
  redactions.learn(joined);
  for(const page of pages)redactions.learn(page.text);
  let size=0;
  for(const source of sources){
   source.name=redactions.clean(source.name);
   for(const page of source.pages){
    // Preserve empty lines as paragraph boundaries, including CRLF and
    // Unicode separators, before grouping examples and instructions.
    page.text=redactions.clean(page.text).replace(/\r\n?|\u2028/g,'\n').replace(/\u2029/g,'\n\n')
     .replace(/(?:file:\/\/|[A-Za-z]:[\\/]|\/(?:Users|home|private|tmp|var|etc|root)\/)[^\s,;。]+/gi,'【路径】');
    if((size+=page.text.length)>240000)return overflow();
   }
  }
 }catch(error){
  if(error instanceof Invalid)throw new StudioError(400,'请清理材料中的敏感字段后重试。');
  throw error;
 }
}

export async function readSources(db:Db,owner:string,inputs:Input[],redactions:Redactions,remote:Remote,existing:Measured[]=[]):Promise<Source[]>{
 // Re-selecting the same document does not create another source or change its page IDs.
 // Keep fingerprints only on the in-memory source, outside the model and API views.
 const seen=new Set(existing.map(s=>s[usage]?.fingerprint).filter(Boolean));
 const sources:Measured[]=[],images:{source:Source;png:Buffer}[]=[];
 let count=0,chars=0,imageBytes=0;
 remote.signal.throwIfAborted();
 if(!Array.isArray(inputs))return invalid();
 if(existing.length+inputs.length>5)return overflow();
 let bytes=0;
 for(const source of existing){
  count+=source[usage]?.pages??source.pages.length;
  bytes+=source[usage]?.bytes??0;
  for(const page of source.pages)chars+=page.text.length;
 }
 if(count>500||bytes>limit||chars>240000)return overflow();
 for(const [index,item] of prepare(inputs,bytes).entries()){
  remote.signal.throwIfAborted();
  const fingerprint='bytes' in item&&!/\.png$/i.test(item.filename)?
   createHash('sha256').update(item.filename.split('.').at(-1)!.toLowerCase()).update(item.bytes).digest('hex'):undefined;
  if(fingerprint&&seen.has(fingerprint))continue;
  if(fingerprint)seen.add(fingerprint);
  const id=randomUUID();
  let source:Measured,pages=1;
  if('assetId' in item){
   const {assetId,version}=item;
   const {title,summary,body,working,grant_id}=await reference(db,owner,assetId,version);
   source={id,kind:'asset',assetId,version,name:title,pages:[{page:1,text:[title,summary,body].filter(Boolean).join('\n')}],warnings:[(working?'本人工作版':grant_id?'团队版':'公开版')+'，仅在站内使用。']};
  }else if('text' in item){
   source={id,kind:'text',name:'粘贴文字',pages:[{page:1,text:item.text.trim()}],warnings:[]};
  }else if('withheldImage' in item){
   source={id,kind:'image',withheld:true,name:'未发送图片',pages:[],warnings:['本次未发送图片，请粘贴图中文字或数据。']};
  }else if(/\.png$/i.test(item.filename)){
   const png=await cleanPng(item.bytes).catch(error=>{
    if(error instanceof StudioError&&error.status===400)return unreadable(index);
    throw error;
   });
   if((imageBytes+=png.length)>limit)return overflow();
   source={id,kind:'image',name:item.filename,pages:[],warnings:[]};
   images.push({source,png});
  }else{
   const result=await wholeMaterial(item.bytes,item.filename).catch(()=>unreadable(index));
   pages=result.pageCount;
   source={id,kind:'file',name:item.filename,pages:result.pages,warnings:/\.(pdf|pptx)$/i.test(item.filename)?[...result.warnings,'仅解析文字，未读取嵌图。可另附截图。']:result.warnings};
  }
  if((count+=pages)>500)return overflow();
  for(const page of source.pages)if((chars+=page.text.length)>240000)return overflow();
  source[usage]={pages,fingerprint,bytes:'bytes' in item?item.bytes.length:'text' in item?Buffer.byteLength(item.text):0};
  sources.push(source);
 }
 // No outbound work until the entire batch passes, including later entries.
 // Work on copies so a failed turn cannot edit an accepted earlier draft.
 const batch=[...existing.map(s=>({...s,pages:s.pages.map(page=>({...page}))})),...sources];
 conceal(batch,redactions);
 await recheckSources(db,owner,batch);
 const local=batch.some(s=>s.kind==='asset');
 for(const [i,{source,png}] of images.entries()){
  remote.signal.throwIfAborted();
  if(local||!remote.send||remote.imageAllowed!==true){
   source.withheld=true;
   source.warnings.push('本次未发送图片，请粘贴图中文字或数据。');
   continue;
  }
  const text=await describeImage(png,i+1,remote);
  if(text){
   source.pages.push({page:1,text});
   source.warnings.push('图'+(i+1)+' 为机器识别，请核对原图、单位和范围。');
  }else source.warnings.push('未能可靠识别图片，请补充文字或数据。');
 }
 remote.signal.throwIfAborted();
 if(images.some(i=>i.source.pages.length))conceal(batch,redactions);
 return sources;
}
