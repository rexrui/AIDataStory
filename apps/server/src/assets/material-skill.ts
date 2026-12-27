import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import type {Profile} from '../identity/store.js';
import {withIdentity} from '../identity/access.js';
import {equalHex} from '../identity/security.js';
import {assetStore} from './store.js';
import {fileList,contentFrom,validate,field,uuid,type Form} from './model.js';
import type {AttachmentStorage} from './files.js';
import {extractPages,selection,sourceLimit} from './material-pages.js';

const root='/workspace/materials';
const fields={scenario:'场景',input:'输入',steps:'步骤',output:'输出',limits:'限制',checks:'检查项',example:'脱敏示例'};
const digest=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
type Context=(req:FastifyRequest)=>Promise<{actor?:Profile|null;csrf:string;token:string}>;
export function register(app:FastifyInstance,db:Db,context:Context,files?:AttachmentStorage){
 app.get(root,async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');
   return reply.redirect('/workspace?assistant=1');
 });
 let parsing=0;
 app.post(root+'/pages',{bodyLimit:7*1024*1024},async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');
   const {actor,csrf,token}=await context(req),body=(req.body||{}) as Form;
   if(!actor||!equalHex(field(body,'csrf'),csrf))return reply.code(403).send();
   const pages=selection(body.pages),first=body.first??1;
   if(!pages.length||typeof first!=='number'||!Number.isInteger(first)||first<1||pages[0]<first)return reply.code(400).send();
   if(parsing>=3)return reply.code(429).send();
   const asset=field(body,'assetId'),source=field(body,'fileId'),version=field(body,'revision');
   const current=async(conn:Db)=>{
     if(![asset,source,version].every(x=>uuid.test(x)))return;
     const [a]=await assetStore(conn).owned(actor.id,asset);
     if(a?.working_revision_id===version)return fileList(a.content).find(f=>f.id===source);
   };
   parsing++;
   try{
     let name=field(body,'filename'),bytes:Buffer;
     if(asset){
       const f=await current(db);
       if(!files||!f||f.size>sourceLimit)return reply.code(404).send();
       name=f.name;bytes=await files.read(f);
       if(bytes.length!==f.size||(f.sha256&&digest(bytes)!==f.sha256))return reply.code(404).send();
     }else bytes=Buffer.from(field(body,'data'),'base64');
     if(!bytes.length||bytes.length>sourceLimit||!name||name.length>255)return reply.code(400).send();
     const rows=await extractPages(bytes,name,pages.map(n=>n-first+1));
     const valid=await withIdentity(db,token,actor.id,async tx=>!asset||!!await current(tx));
     if(!valid)return reply.code(404).send();
     const hash=digest(bytes);
     return {source:asset?source:hash,version:asset?version:hash,pages:rows.map((r,i)=>({...r,page:pages[i]}))};
   }catch{return reply.code(422).send();}
   finally{parsing--;}
 });
 app.post(root+'/draft',async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');
   const {actor,csrf,token}=await context(req),form=(req.body||{}) as Form;
   if(!actor||!equalHex(field(form,'csrf'),csrf))return reply.code(403).send();
   const request=field(form,'requestId'),title=field(form,'title');
   const body=Object.entries(fields).map(([key,label])=>`## ${label}\n${field(form,key)}`).join('\n\n');
   const content=contentFrom('skill',{title,body,summary:field(form,'scenario').slice(0,800).replace(/[\uD800-\uDBFF]$/,'')});
   if(!uuid.test(request)||!title||validate('skill',content,false)||/[\0\uD800-\uDFFF]/u.test(title+body))return reply.code(400).send();
   // A transport retry can only resolve to this author's identical draft.
   const key=digest(JSON.stringify([actor.id,request,content]));
   const id=[key.slice(0,8),key.slice(8,12),'4'+key.slice(13,16),'8'+key.slice(17,20),key.slice(20,32)].join('-');
   const saved=await withIdentity(db,token,actor.id,async tx=>{
     const store=assetStore(tx);
     if((await store.owned(actor.id,id))[0])return id;
     return store.create(actor.id,'skill',content,'draft',false,id,[],true);
   });
   if(!saved)return reply.code(403).send();
   return {id:saved};
 });
}
