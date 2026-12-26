import {createHash} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import type {Profile} from '../identity/store.js';
import {withIdentity} from '../identity/access.js';
import {equalHex} from '../identity/security.js';
import {page,esc} from '../identity/views.js';
import {assetStore} from './store.js';
import {fileList,contentFrom,validate,field,uuid,type Form} from './model.js';
import type {AttachmentStorage} from './files.js';
import {extractPages,selection,sourceLimit} from './material-pages.js';

const root='/workspace/materials';
const fields={scenario:'场景',input:'输入',steps:'步骤',output:'输出',limits:'限制',checks:'检查项',example:'脱敏示例'};
const digest=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
const head='<link rel="stylesheet" href="/material-skill.css"><script type="module" src="/material-skill.mjs"></script>';
function view(csrf:string,options:string){
 return `<div id="material-skill" data-csrf="${esc(csrf)}">
 <p>仅本人可读 · 本次选取的文件仅在站内临时解析。保存只包含手填模板，不附原件、不发模型。</p>
 <div class="ms-grid"><section><h2>1　选择原页</h2>
 <label>材料来源<select id="ms-source"><option value="">本机文件或逐页粘贴</option>${options}</select></label>
 <label id="ms-upload">咨询方案、PPTX 或文字 PDF<input type="file" id="ms-file" accept=".pptx,.ppt,.pdf,.txt,.md"></label>
 <small>每次最多 5 MiB、60 页、6 万字。大文件请改传节选，TXT / Markdown 用换页符分页。</small>
 <label>节选起始原页号<input id="ms-first" type="number" min="1" max="1000000" value="1"></label>
 <label>要读取的原页码<input id="ms-range" value="1" placeholder="例如 2,4,6-9"></label>
 <button id="ms-read">读取所选页</button> <button id="ms-paste">按页补录</button>
 <p role="status" id="ms-status"></p><nav aria-label="已读原页" id="ms-links"></nav>
 <button id="ms-clear">移除材料与选段</button></section>
 <section><h2>2　逐页校对</h2><p>核对图表、数字和遗漏，勾选要使用的页。重读保留已校对内容。</p>
 <div id="ms-pages"></div><button id="ms-next">用已核实页手填模板</button>
 <button id="ms-ai">预览 AI 提炼选段</button><p id="ms-review" role="status"></p></section></div>
 <form id="ms-template" hidden autocomplete="off"><h2>3　手工整理 Skill</h2>
 <p>仅填写可复用的方法，去掉客户、人员和报价等信息。后续发布需另行确认。</p>
 <label>名称<input name="title" maxlength="120" placeholder="中文名 | English Name" required></label>
 ${Object.entries(fields).map(([key,label])=>`<label>${label}<textarea name="${key}" rows="${key==='steps'?5:2}" maxlength="6000"></textarea></label>`).join('')}
 <button type="submit">保存私有草稿</button><p id="ms-result" role="status"></p></form></div>`;
}
type Context=(req:FastifyRequest)=>Promise<{actor?:Profile|null;csrf:string;token:string}>;
export function register(app:FastifyInstance,db:Db,context:Context,files?:AttachmentStorage){
 app.get(root,async(req,reply)=>{
   reply.header('Cache-Control','private, no-store');
   const {actor,csrf}=await context(req);
   if(!actor)return reply.redirect('/login');
   const assets=files?await assetStore(db).owned(actor.id):[];
   const options=assets.flatMap(a=>fileList(a.content).filter(f=>/\.(pdf|pptx?|txt|md)$/i.test(f.name))
     .map(f=>`<option value="${esc([a.id,f.id,a.working_revision_id].join(':'))}">${esc(a.content.title)} · ${esc(f.name)}</option>`)).join('');
   return reply.type('text/html').send(page('从材料提炼 Skill',view(csrf,options),actor,csrf,head));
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
