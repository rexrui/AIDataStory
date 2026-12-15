import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Db} from '../db.js';
import {assetStore} from '../assets/store.js';
import {fileList,field,uuid,type Form} from '../assets/model.js';
import type {AttachmentStorage} from '../assets/files.js';
import type {Profile} from '../identity/store.js';
import {equalHex} from '../identity/security.js';
import {esc,page} from '../identity/views.js';
import {extractText} from './extract.js';
import {mutate,pins,tree,target,fail} from './store.js';
import {lookup} from './search.js';
import {network} from './network.js';
import {shell,library,article,assetPage,graph,relations,results} from './views.js';

type Context=(req:FastifyRequest)=>Promise<{actor?:Profile|null;csrf:string}>;
const problem=(p:FastifyReply,code:number,message:string)=>p.code(code).type('text/html').send(page('知识库',`<p>${esc(message)}</p><a href="/knowledge">返回知识库</a>`));
const absent=(p:FastifyReply)=>problem(p,404,'内容不存在或已不可访问。');
const query=(req:FastifyRequest)=>req.query as Record<string,string>;
function term(req:FastifyRequest){
 const q=query(req).q??'';
 if(typeof q!=='string'||q.length>120||q.trim().split(/\s+/).length>12)throw Object.assign(Error(),{statusCode:400});
 return q.trim();
}
export async function connections(db:Db,id:string,owner?:string,signedIn=!!owner){
 const key='a:'+id;
 const action=signedIn?'<a class="kb-open" href="/knowledge/asset/'+id+'">关联知识与附件检索 ↗</a>':'';
 return action+relations(await network(db,owner??null,key),key,'',true,!!owner);
}

export function knowledge(app:FastifyInstance,db:Db,context:Context,files?:AttachmentStorage,officeDir?:string){
 let parsing=false;
 const recent=new Map<string,number[]>();
 async function index(owner:string,form:Form){
  const id=field(form,'id'),fid=field(form,'file');
  if(!uuid.test(id)||!uuid.test(fid))return fail(404,'附件不存在。');
  const row=(await assetStore(db).owned(owner,id))[0];
  const file=row&&fileList(row.content).find(f=>f.id===fid);
  if(!file)return fail(404,'附件不存在。');
  const back='/knowledge/asset/'+id+'?index=';
  if(!files)return back+'failed';
  const now=Date.now();
  for(const [key,times] of recent)if(times.at(-1)!<now-60000)recent.delete(key);
  const times=(recent.get(owner)||[]).filter(n=>n>now-60000);
  if(times.length>=20||recent.size>1024||parsing)return back+'busy';
  recent.set(owner,[...times,now]);parsing=true;
  try{
   const result=await extractText(file,await files.read(file),officeDir);
   if(result.state!=='ready')return back+result.state;
   // A concurrent replacement must not attach the extracted text to a new version.
   const stored=await db.query(`INSERT INTO knowledge_files(asset_id,file_id,body,truncated)
    SELECT a.id,$2,$3,$4 FROM assets a WHERE a.id=$1 AND a.owner_id=$5 AND a.working_revision_id=$6 AND a.deleted_at IS NULL
    ON CONFLICT(asset_id,file_id) DO UPDATE SET body=excluded.body,truncated=excluded.truncated RETURNING asset_id`,
    [id,fid,result.text,result.truncated,owner,row.working_revision_id]);
   return back+(stored.rows.length?'ready':'changed');
  }catch{return back+'failed';}finally{parsing=false;}
 }
 app.post('/knowledge',{bodyLimit:1600*1024},async(req,p)=>{
  const {actor,csrf}=await context(req),f=(req.body??{}) as Form;
  if(!actor||!equalHex(field(f,'csrf'),csrf))return p.code(403).send();
  try{
   const run=(tx:Db)=>mutate(tx,actor.id,f);
   const dest=field(f,'action')==='index'?await index(actor.id,f)
    :await (db.serialized?db.serialized('knowledge:'+actor.id,run):run(db));
   return p.redirect(dest,303);
  }catch(e){
   const err=e as {knowledge?:boolean;statusCode:number;message:string};
   if(!err.knowledge)throw e;
   return problem(p,err.statusCode,err.message);
  }
 });
 app.get('/knowledge/targets',async(req,p)=>{
  const {actor}=await context(req);
  if(!actor)return p.code(401).send();
  return lookup(db,actor.id,term(req),query(req).assets==='1');
 });
 app.get('/knowledge/graph',async(req,p)=>{
  const {actor,csrf}=await context(req),mine=query(req).mine==='1';
  if(mine&&!actor)return p.redirect('/login');
  const net=await network(db,mine?actor!.id:null);
  return p.type('text/html').send(shell(graph(net,mine),actor??undefined,csrf));
 });
 for(const route of ['/knowledge','/knowledge/:id','/knowledge/asset/:id']){
  app.get(route,async(req,p)=>{
   const {actor,csrf}=await context(req);
   if(!actor)return p.redirect('/login');
   const owner=actor.id,{id}=req.params as {id?:string},q=term(req);
   const rows=await tree(db,owner);
   const show=(s:string,selected='')=>p.type('text/html').send(shell(library(rows,csrf,s,selected,q),actor,csrf));
   if(!id&&q){
    const offset=Number(query(req).offset||0);
    if(!Number.isSafeInteger(offset)||offset<0||offset>1000000)return problem(p,400,'页码无效。');
    return show(results(await lookup(db,owner,q,false,true,offset),q,offset));
   }
   if(id&&!uuid.test(id))return absent(p);
   if(id&&route.includes('/asset/')){
    const key='a:'+id,hit=await target(db,owner,key);
    if(!hit)return absent(p);
    const owned=hit.mine?(await assetStore(db).owned(owner,id))[0]:undefined;
    const indexed=owned?(await db.query<{file_id:string;truncated:boolean}>('SELECT file_id,truncated FROM knowledge_files WHERE asset_id=$1',[id])).rows:[];
    return show(assetPage(rows,hit,csrf,await network(db,owner,key),owned?fileList(owned.content):[],indexed,query(req).index));
   }
   const current=rows.find(r=>r.id===id);
   if(id&&!current)return absent(p);
   const note=current?.kind==='note'?(await db.query<{body:string;html:string;version:number}>('SELECT body,html,version FROM knowledge_nodes WHERE id=$1 AND owner_id=$2',[id,owner])).rows[0]:undefined;
   if(current?.kind==='note'&&(!note||note.version!==current.version))return problem(p,409,'文档已更新，请刷新。');
   const net=note?await network(db,owner,'n:'+id):undefined;
   return show(article(rows,current,csrf,await pins(db,owner),note,net,query(req)),id);
  });
 }
}
