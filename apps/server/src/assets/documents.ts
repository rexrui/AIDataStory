import {uploadSlices} from './upload-slices.js';
import {reserveTransfer,smallFileBytes} from './file-limits.js';
import {hydrateMany,normalizeRefs} from '../knowledge/store.js';
import {resolveMaterials} from './materials.js';
import {renderedText} from './rich-content.js';
import {randomUUID} from 'node:crypto';
import type {FastifyInstance, FastifyRequest, FastifyReply} from 'fastify';
import type {Db} from '../db.js';
import {esc} from '../identity/views.js';
import {equalHex} from '../identity/security.js';
import {assetStore,type Asset} from './store.js';
import {field,fileList,withFiles,uuid,isType,contentFrom,fields,type Content,type Attachment,type AssetType,type Form} from './model.js';
import {attachmentFor,locateAttachment,parseAssetForm,type AttachmentStorage} from './files.js';
import {readTopics} from '../discovery/store.js';

type Draft={doc_id:string;seq:string;base_version:number;kind:AssetType;content:Content;visibility:'draft'|'private'|'public';stamp:string};
// Transport bigint tokens as decimal strings, including through JSON and hidden inputs.
export function draftToken(value:unknown='0'){
 const token=typeof value==='string'||Number.isSafeInteger(value)?String(value):'';
 return /^(0|[1-9]\d{0,18})$/.test(token)&&BigInt(token)<=9223372036854775807n?token:undefined;
}
const stamp="to_char(updated_at AT TIME ZONE 'Asia/Shanghai','MM-DD HH24:MI') AS stamp";
export async function draftFor(db:Db,owner:string,id:string){
 if(!uuid.test(id))return;
 return (await db.query<Draft>(`SELECT doc_id,seq::text,base_version,kind,content,visibility,${stamp} FROM document_drafts WHERE owner_id=$1 AND doc_id=$2 AND base_version>=0`,[owner,id])).rows[0];
}
export function matchesDraft(draft:Draft|undefined,seq:string,base:number,type:AssetType){
 return draft?draft.seq===seq&&draft.base_version===base&&draft.kind===type:seq==='0';
}
export async function draftLinks(db:Db,owner:string){
 const drafts=(await db.query<{doc_id:string;title:string;base_version:number;stamp:string}>(`SELECT doc_id,base_version,content->>'title' AS title,${stamp}
 FROM document_drafts d WHERE owner_id=$1 AND base_version>=0 AND (base_version=0 OR EXISTS (SELECT 1 FROM assets a WHERE a.id=d.doc_id AND a.owner_id=d.owner_id AND a.deleted_at IS NULL))
 ORDER BY (base_version=0) DESC,updated_at DESC LIMIT 75`,[owner])).rows;
 return drafts.length?`<details class="draft-list"><summary>继续上次编辑 · ${drafts.length}</summary>${drafts.map(d=>`<a href="/workspace/${d.base_version?d.doc_id+'?resume=1':'new?resume='+d.doc_id}">${esc(d.title||'未命名资产')}　<small>${d.stamp}</small></a>`).join('')}</details>`:'';
}
export function safeMetadata(c:Content){
 return fileList(c).map(({id,name,size,access})=>({id,name,size,access}));
}
export function imageType(file:Attachment){
 const ext=file.name.toLowerCase().split('.').pop();
 return ext==='png'?'image/png':ext==='jpeg'||ext==='jpg'?'image/jpeg':ext==='webp'?'image/webp':'';
}
export async function sendImage(reply:FastifyReply,storage:AttachmentStorage,file?:Attachment){
 if(!file||!imageType(file))return reply.code(404).send();
 return reply.type(imageType(file)).send(storage.stream&&file.size>smallFileBytes?await storage.stream(file):await storage.read(file));
}
// Only authenticated records supply object keys and file names, never submitted JSON.
async function knownFiles(db:Db,owner:string,id:string,type:AssetType,ids:string[],current?:Asset){
 const available=new Map(fileList(current?.content??{} as Content).map(f=>[f.id,f]));
 if(!ids.length)return available;
 const uploads=await db.query<{metadata:Attachment}>(`UPDATE document_uploads SET touched_at=now()
 WHERE owner_id=$1 AND doc_id=$2 AND kind=$3 AND id=ANY($4::uuid[]) RETURNING metadata`,[owner,id,type,ids]);
 for(const {metadata:f} of uploads.rows)available.set(f.id,f);
 if(current&&!current.deleted_at&&ids.some(i=>!available.has(i))){
  const prior=await db.query<{f:Attachment}>(`SELECT DISTINCT ON (f->>'id') f FROM asset_revisions r JOIN assets a ON r.asset_id=a.id
  CROSS JOIN LATERAL jsonb_array_elements(COALESCE(r.content->'attachments',jsonb_build_array(r.content->'attachment'))) f
  WHERE a.id=$1 AND a.owner_id=$2 AND f->>'id'=ANY($3::text[])`,[id,owner,ids]);
  for(const {f} of prior.rows)if(!available.has(f.id))available.set(f.id,f);
 }
 return available;
}
export async function resolveFiles(db:Db,owner:string,id:string,type:AssetType,form:Form,current?:Asset){
 if(typeof form.fileRefs!=='string')return field(form,'removeAttachment')==='1'?[]:current?fileList(current.content):[];
 let refs:Array<{id:string;access?:string}>;
 try{refs=JSON.parse(form.fileRefs);}catch{return;}
 if(!Array.isArray(refs)||refs.length>10||refs.some(r=>!r||typeof r.id!=='string'||!uuid.test(r.id)||!['private','inherit',undefined].includes(r.access)))return;
 const ids=refs.map(r=>r.id);
 if(new Set(ids).size!==ids.length)return;
 const known=await knownFiles(db,owner,id,type,ids,current);
 if(ids.some(i=>!known.has(i)))return;
 return refs.map(r=>{
  const file=known.get(r.id)!;
  return {...file,access:r.access==='inherit'?undefined:r.access==='private'?'private' as const:file.access};
 });
}
export function attached(c:Content,list:Attachment[]){
 const images=new Set(list.filter(imageType).map(f=>f.id));
 const bodyHtml=c.bodyHtml?.replace(/<img\b[^>]*>/g,tag=>images.has(tag.match(/data-file="([^"]+)"/)?.[1]||'')?tag:'');
 return withFiles({...c,bodyHtml},list);
}
export async function historical(db:Db,id:string,revision:string){
 if(!uuid.test(revision))return;
 const row=(await db.query<{content:Content}>('SELECT content FROM asset_revisions WHERE asset_id=$1 AND id=$2',[id,revision])).rows[0];
 if(row)return withFiles({...row.content,materials:row.content.materials?.map(m=>({...m,access:'private'}))},fileList(row.content).map(f=>({...f,access:'private'})));
}
// Forms contain only visible items. Recover hidden ones from the same server-side
// version the author is editing. A matched snapshot supersedes its history seed.
export async function materialSource(db:Db,current:Asset|undefined,revision:unknown,draft?:Draft){
 if(draft)return {prior:draft.content.materials};
 if(revision===undefined)return {prior:current?.content.materials};
 if(!current||current.deleted_at||typeof revision!=='string')return;
 const old=await historical(db,current.id,revision);
 if(old)return {prior:old.materials,revision};
}
const names:Record<keyof typeof fields,string>={
 title:'名称',summary:'用途',body:'正文',topic:'主题',tags:'标签',source:'来源',license:'许可',subtype:'工具类型',url:'入口',
 permissions:'权限',dependencies:'依赖',risks:'风险',goal:'目标',bounds:'能力边界',audience:'适用人群',workflow:'流程',releaseNote:'版本说明'
};
const keys=Object.keys(names) as Array<keyof typeof names>;
export async function historyView(db:Db,current:Asset,offset:number,viewer:string,origins:ReadonlySet<string>){
 const rows=(await db.query<{id:string;content:Content;stamp:string}>(`SELECT id,content,to_char(created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') AS stamp
 FROM asset_revisions WHERE asset_id=$1 ORDER BY created_at DESC,id DESC LIMIT 11 OFFSET $2`,[current.id,offset])).rows;
 const url='/workspace/'+current.id;
 const page=rows.slice(0,10);
 const resolved=await hydrateMany(db,viewer,[current.content,...page.map(row=>row.content)],false,origins);
 const [working,...previous]=resolved.map(c=>c.bodyHtml?{...c,body:renderedText(c.bodyHtml)}:c);
 return `<section class="revision-list"><a href="${url}">← 编辑资产</a><h1>历史版本</h1><p>与当前保存版对照。载入后仍需手动保存，附件和引用资料重新设为仅自己。</p>${page.map(({id,stamp},index)=>{
 const c=previous[index];
 const isCurrent=id===current.working_revision_id;
 const changes=keys.filter(k=>(working[k]||'')!==(c[k]||'')||k==='body'&&working.bodyHtml!==c.bodyHtml);
 const filesChanged=JSON.stringify(safeMetadata(c))!==JSON.stringify(safeMetadata(current.content));
 const labels=changes.map(k=>names[k]);
 if(filesChanged)labels.push('附件');
 const linksChanged=JSON.stringify(c.materials??[])!==JSON.stringify(working.materials??[]);
 if(linksChanged)labels.push('资料');
 const display=(value:Content)=>{
  const chosen=labels.length?changes:keys.filter(k=>value[k]);
  const lines=chosen.map(k=>`<b>${names[k]}</b><pre>${esc(value[k]||'（空）')}</pre>`);
  if(filesChanged||!labels.length&&fileList(value).length)lines.push(`<b>附件</b><pre>${esc(fileList(value).map(f=>f.name+(f.access?' · 仅自己':' · 跟随资产')).join('\n')||'（无）')}</pre>`);
  if(linksChanged||!labels.length&&value.materialViews?.length)lines.push(`<b>资料</b><pre>${esc(value.materialViews?.map(m=>m.title+' · '+m.href+(m.access==='private'?' · 仅自己':' · 跟随资产')).join('\n')||'（无）')}</pre>`);
  return lines.join('');
 };
 return `<details><summary>${stamp}　${esc(c.title||'未命名资产')}　<small>${isCurrent?'当前版':labels.length?'变更：'+labels.join('、'):'内容相同'}${current.published_revision_id===id?' · 公开版':''}</small></summary>
 <div class="revision-pair"><section><h2>此版本</h2>${display(c)}</section>${isCurrent?'':`<section><h2>当前版</h2>${display(working)}</section>`}</div>
 ${isCurrent?'':`<a class="secondary" href="${url}?revision=${id}">载入此版本</a>`}</details>`;
 }).join('')}${offset?`<a href="?offset=${offset-10}">上一页</a>`:''} ${rows.length>10?`<a href="?offset=${offset+10}">下一页</a>`:''}</section>`;
}

type Context=(req:FastifyRequest)=>Promise<{actor?:{id:string}|null;csrf:string}>;
export function documents(app:FastifyInstance,db:Db,storage:AttachmentStorage|undefined,context:Context,origins?:ReadonlySet<string>){
 const assets=assetStore(db);
 app.post('/workspace/discard',async(req,p)=>{
  const {actor,csrf}=await context(req),form=req.body as Form;
  if(!actor||!equalHex(field(form,'csrf'),csrf))return p.code(403).send();
  const id=field(form,'docId'),seq=draftToken(form.seq);
  if(!uuid.test(id)||!seq||seq==='0')return p.code(400).send();
  const discard=(conn:Db)=>conn.query('DELETE FROM document_drafts WHERE owner_id=$1 AND doc_id=$2 AND seq=$3 AND base_version>=0 RETURNING seq',[actor.id,id,seq]);
  const rows=await (db.serialized?db.serialized(id,discard):discard(db));
  if(!rows.rows.length)return p.code(409).send();
  return form.returnToEditor==='1'?p.redirect('/workspace/'+id,303):{ok:true};
 });
 // Tickets are independent of the file id. Never disclose a usable file
 // reference before the private object has been committed.
 type Job={owner:string;percent:number;result?:Pick<Attachment,'id'|'name'|'size'>;failed?:boolean};
 const jobs=new Map<string,Job>();
 app.get('/workspace/upload/:ticket',async(req,p)=>{
  const {actor}=await context(req);
  const job=jobs.get((req.params as {ticket:string}).ticket);
  if(!actor||!job||actor.id!==job.owner)return p.code(404).send();
  if(job.failed)return p.code(502).send();
  if(job.result)return job.result;
  return p.code(202).send({percent:job.percent});
 });
 const slices=uploadSlices();
 app.addHook('onClose',async()=>slices.clear());
 let slots=0;
 for(const action of ['upload','snapshot'])app.post('/workspace/'+action,{bodyLimit:768*1024},async(req,p)=>{
  const {actor,csrf}=await context(req);
  if(!actor)return p.code(403).send();
  if((action==='upload')!==req.isMultipart())return p.code(415).send();
  if(action==='upload'&&slots>=2)return p.code(429).send();
  let release=reserveTransfer(action==='upload'?Number(req.headers['content-length']):0);
  let background=false;
  if(action==='upload')slots++;
  try{
   const {form,upload}=await parseAssetForm(req);
   if(!equalHex(field(form,'csrf'),csrf))return p.code(403).send();
   const id=field(form,'docId'),type=field(form,'type'),base=Number(form.version||0),seq=draftToken(form.seq);
   if(!uuid.test(id)||!isType(type)||!seq||!Number.isInteger(base)||base<0||base>=2147483647)return p.code(400).send();
   const current=(await assets.owned(actor.id,id))[0];
   if(!current&&(base|| (await db.query('SELECT id FROM assets WHERE id=$1',[id])).rows.length))return p.code(404).send();
   if(current&&(current.type!==type||current.version!==base))return p.code(409).send();
   if(action==='upload'){
    if(!storage||!upload)return p.code(400).send();
    const topic=field(form,'topic');
    if(topic&&!(await readTopics(db)).some(t=>t.id===topic))return p.code(400).send();
    if(form.sliceTotal!==undefined){
     const key=JSON.stringify([actor.id,id,type,base,topic,upload.name]);
     const piece=slices.append(key,field(form,'sliceTicket'),Number(form.sliceTotal),Number(form.sliceOffset),upload.bytes);
     if(!piece.bytes)return piece;
     upload.bytes=piece.bytes;release=piece.release;
    }
    const meta=attachmentFor(type,upload);
    if(!meta)return p.code(400).send();
    const file=locateAttachment(meta,topic,type,id,upload.bytes,true);
    const inserted=await db.query(`INSERT INTO document_uploads(id,owner_id,doc_id,kind,metadata)
     SELECT $1,$2,$3,$4,$5 WHERE (SELECT count(*) FROM document_uploads WHERE owner_id=$2 AND touched_at>now()-interval '24 hours')<60 RETURNING id`,[file.id,actor.id,id,type,JSON.stringify(file)]);
    if(!inserted.rows.length)return p.code(429).send();
    if(upload.bytes.length>smallFileBytes&&(form.sliceTotal!==undefined||req.headers.prefer==='respond-async')){
     const ticket=randomUUID(),job:Job={owner:actor.id,percent:0};
     jobs.set(ticket,job);
     background=true;
     void (async()=>{
      try{
       await storage.write(file,upload,fraction=>{job.percent=Math.min(99,Math.floor(fraction*100));});
       job.result=meta;
      }catch{
       job.failed=true;
       await db.query('DELETE FROM document_uploads WHERE id=$1',[file.id]).catch(()=>{});
      }finally{
       release();slots--;
       setTimeout(()=>jobs.delete(ticket),30*60000).unref();
      }
     })();
     return p.code(202).send({ticket});
    }
    try{await storage.write(file,upload);}catch(err){await db.query('DELETE FROM document_uploads WHERE id=$1',[file.id]);throw err;}
    return meta;
   }
   const list=await resolveFiles(db,actor.id,id,type,form,current);
   if(!list)return p.code(400).send();
   const draft=seq==='0'?undefined:await draftFor(db,actor.id,id);
   if(!matchesDraft(draft,seq,base,type))return p.code(409).send();
   const source=await materialSource(db,current,form.sourceRevision,draft);
   if(!source)return p.code(404).send();
   const {materials,valid}=await resolveMaterials(db,actor.id,id,form.materials,source.prior,origins);
   if(!valid)return p.code(400).send();
   const content=await normalizeRefs(db,actor.id,{...attached(contentFrom(type,form,undefined,true),list),materials},origins);
   if(Object.entries(fields).some(([k,max])=>content[k as keyof typeof fields].length>max))return p.code(413).send();
   const visibility=['public','private'].includes(field(form,'visibility'))?form.visibility:'draft';
   const params=[actor.id,id,base,type,JSON.stringify(content),visibility,seq];
   const write=async(conn:Db)=>{
    const latest=(await conn.query<{version:number}>('SELECT version FROM assets WHERE id=$1',[id])).rows[0];
    if((latest?.version??0)!==base)return;
    // Different new documents share the owner's quota, not the document lock.
    if(seq==='0'&&base===0)await conn.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[actor.id]);
    const result=await conn.query<{seq:string}>(seq==='0'?
    `INSERT INTO document_drafts(owner_id,doc_id,base_version,kind,content,visibility) SELECT $1,$2,$3,$4,$5,$6
     WHERE (SELECT count(*) FROM document_drafts WHERE owner_id=$1 AND base_version=0)<50 OR $3::integer>0
     ON CONFLICT DO NOTHING RETURNING seq::text`:
    `UPDATE document_drafts SET content=$5,visibility=$6,seq=DEFAULT,updated_at=now()
     WHERE owner_id=$1 AND doc_id=$2 AND base_version=$3 AND kind=$4 AND seq=$7 RETURNING seq::text`,seq==='0'?params.slice(0,6):params);
    if(!result.rows.length&&seq==='0'&&base===0&&!await draftFor(conn,actor.id,id))return 'full';
    return result.rows[0];
   };
   const saved=await (db.serialized?db.serialized(id,write):write(db));
   if(saved==='full')return p.code(422).send({error:'DRAFT_LIMIT'});
   return saved??p.code(409).send();
  }finally{if(!background){release();if(action==='upload')slots--;}}
 });
 app.get('/workspace/media/:id/:fileId',async(req,p)=>{
  const {actor}=await context(req),{id,fileId}=req.params as Record<string,string>;
  if(!storage||!actor||!uuid.test(id)||!uuid.test(fileId))return p.code(404).send();
  const current=(await assets.owned(actor.id,id))[0];
  if(current)return sendImage(p,storage,(await knownFiles(db,actor.id,id,current.type,[fileId],current)).get(fileId));
  const pending=await db.query<{metadata:Attachment}>('SELECT metadata FROM document_uploads WHERE id=$1 AND doc_id=$2 AND owner_id=$3 AND NOT EXISTS(SELECT 1 FROM assets WHERE id=$2)',[fileId,id,actor.id]);
  return sendImage(p,storage,pending.rows[0]?.metadata);
 });
}
// Retire temporary metadata only after checking every retained version and the author's draft.
// Reading a pending file for submission refreshes touched_at before the save.
export async function cleanUploads(db:Db,storage:Pick<AttachmentStorage,'remove'>){
 const result=await db.query<{metadata:Attachment;retained:boolean}>(`WITH expired AS (
 SELECT id,doc_id,owner_id FROM document_uploads e
 WHERE touched_at < now()-interval '48 hours'
 AND NOT EXISTS(SELECT 1 FROM document_drafts d WHERE d.owner_id=e.owner_id AND d.doc_id=e.doc_id AND
 (d.content->'attachment'->>'id'=e.id::text OR d.content->'attachments' @> jsonb_build_array(jsonb_build_object('id',e.id::text))))
 ORDER BY touched_at LIMIT 50 FOR UPDATE SKIP LOCKED
 ), retired AS (
 DELETE FROM document_uploads u USING expired e WHERE e.id=u.id
 RETURNING u.id,u.doc_id,u.metadata)
 SELECT metadata,EXISTS(SELECT 1 FROM asset_revisions r WHERE r.asset_id=retired.doc_id AND
 (r.content->'attachment'->>'id'=retired.id::text OR r.content->'attachments' @> jsonb_build_array(jsonb_build_object('id',retired.id::text)))) AS retained FROM retired`);
 for(const row of result.rows)if(!row.retained)await storage.remove(row.metadata);
}
