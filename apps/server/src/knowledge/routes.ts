import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Db} from '../db.js';
import {assetStore} from '../assets/store.js';
import {fileList,field,uuid,type Form} from '../assets/model.js';
import type {AttachmentStorage} from '../assets/files.js';
import type {Profile} from '../identity/store.js';
import {equalHex} from '../identity/security.js';
import {esc,page} from '../identity/views.js';
import {extractText} from './extract.js';
import {mutate,tree,hydrate,fail} from './store.js';
import {lookup,visible,matches} from './search.js';
import {network} from './network.js';
import {panel,documentPage,picker} from './views.js';

type Context=(req:FastifyRequest)=>Promise<{actor?:Profile|null;csrf:string}>;
const problem=(p:FastifyReply,code:number,message:string)=>p.code(code).type('text/html').send(page('资产关联',`<p>${esc(message)}</p><a href="/workspace">返回我的资产</a>`));
const absent=(p:FastifyReply)=>problem(p,404,'内容不存在或已不可访问。');
const query=(req:FastifyRequest)=>req.query as Record<string,string>;
function term(req:FastifyRequest){
 const q=query(req).q??'';
 if(typeof q!=='string'||q.length>120||q.trim().split(/\s+/).length>12)throw Object.assign(Error(),{statusCode:400});
 return q.trim();
}
export async function connections(db:Db,id:string,viewer:string|null,csrf='',opts:{index?:string;relationPage?:string}={},publicRoot=false){
 const rows=await tree(db,viewer,id);
 const owned=csrf&&viewer?(await assetStore(db).owned(viewer,id))[0]:null;
 const net=await network(db,viewer,{focus:'a:'+id,publicRoot:publicRoot?id:undefined,relationPage:owned?opts.relationPage??'1':undefined});
 const indexed=owned?(await db.query<{file_id:string;truncated:boolean}>('SELECT file_id,truncated FROM knowledge_files WHERE asset_id=$1',[id])).rows:[];
 return panel(id,rows,net,owned?csrf:'','',owned?fileList(owned.content):[],indexed,opts.index);
}

export function knowledge(app:FastifyInstance,db:Db,context:Context,files?:AttachmentStorage,officeDir?:string,origins?:ReadonlySet<string>){
 let parsing=false;
 const recent=new Map<string,number[]>();
 async function index(owner:string,form:Form){
  const id=field(form,'id'),fid=field(form,'file');
  if(!uuid.test(id)||!uuid.test(fid))return fail(404,'附件不存在。');
  const row=(await assetStore(db).owned(owner,id))[0];
  const file=row&&fileList(row.content).find(f=>f.id===fid);
  if(!file)return fail(404,'附件不存在。');
  const back='/workspace/'+id+'?read=1&index=';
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
 app.post('/workspace/:id/knowledge',{bodyLimit:1600*1024},async(req,p)=>{
  const {actor,csrf}=await context(req),f=(req.body??{}) as Form;
  if(!actor||!equalHex(field(f,'csrf'),csrf))return p.code(403).send();
  try{
   const {id}=req.params as {id:string};
   if(!uuid.test(id))return absent(p);
   const run=(tx:Db)=>mutate(tx,actor.id,id,f,origins);
   const dest=field(f,'action')==='index'?await index(actor.id,{...f,id})
    :await (db.serialized?db.serialized(id,run):run(db));
   return p.redirect(dest,303);
  }catch(e){
   const err=e as {knowledge?:boolean;statusCode:number;message:string};
   if(!err.knowledge)throw e;
   return problem(p,err.statusCode,err.message);
  }
 });
 app.get('/workspace/reference-targets',async(req,p)=>{
  const {actor}=await context(req);
  if(!actor)return p.code(401).send();
  return lookup(db,actor.id,term(req));
 });
 app.get('/knowledge',async(_req,p)=>p.redirect('/workspace'));
 app.get('/knowledge/graph',async(req,p)=>{
  const raw=query(req),params=new URLSearchParams({view:'graph'});
  for(const key of ['q','tag','topic','type','sort'])if(typeof raw[key]==='string')params.set(key,raw[key]);
  if(raw.scope==='mine'||raw.mine==='1')params.set('scope','mine');
  else if(raw.feed==='following')params.set('feed','following');
  if(raw.deleted==='1')params.set('deleted','1');
  return p.redirect('/discover?'+params);
 });
 for(const route of ['/assets/:id/docs/:document','/workspace/:id/docs/new']){
  app.get(route,async(req,p)=>{
   const {actor,csrf}=await context(req),viewer=actor?.id??null;
   const {id,document}=req.params as {id:string;document?:string};
   if(!uuid.test(id)||document&&!uuid.test(document))return absent(p);
   const [root]=await matches(db,viewer,['a:'+id]);
   const editing=!document||query(req).edit==='1';
   if(!root||editing&&!root.mine)return absent(p);
   const rows=await tree(db,viewer,id);
   const n=rows.find(r=>r.id===document),parent=query(req).parent;
   if(document&&!n||parent&&!rows.some(r=>r.id===parent))return absent(p);
   const content=n?(await db.query<{body:string;bodyHtml:string}>(`${visible('a.id=$2')}
    SELECT d.body,d.html AS "bodyHtml" FROM asset_documents d JOIN allowed h ON h.key='d:'||d.id
    WHERE d.asset_id=$2 AND d.id=$3 AND d.version=$4`,[viewer,id,n.id,n.version])).rows[0]:undefined;
   if(n&&!content)return absent(p);
   const token=root.mine?csrf:'';
   const markup=documentPage(id,rows,token,root.title,editing,n,content&&await hydrate(db,viewer,content,editing,origins),parent);
   const links=n?panel(id,rows,await network(db,viewer,{focus:'d:'+n.id,relationPage:token?query(req).relationPage??'1':undefined}),token,n.id):'';
   return p.type('text/html').send(page('子文档',markup+links+(token?picker:''),actor??undefined,csrf));
  });
 }
}
