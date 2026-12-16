import {fileList} from '../assets/model.js';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db.js';
import type { Profile } from '../identity/store.js';
import { digest, equalHex, randomToken } from '../identity/security.js';
import { esc, page } from '../identity/views.js';
import { field, uuid } from '../assets/model.js';
import type { AttachmentStorage } from '../assets/files.js';
import { BadQuery, discover, filters, readItem, type Item } from '../discovery/store.js';
import { prepareBody } from '../knowledge/store.js';

type Session={actor?:Profile;csrf:string};
const csrfHTML=(v:string)=>`<input type="hidden" name="csrf" value="${esc(v)}">`;
const errors={INVALID_ARGUMENT:[400,'参数无效'],INVALID_CREDENTIAL:[401,'授权凭证无效'],SCOPE_REQUIRED:[403,'凭证没有所需权限'],ASSET_NOT_FOUND:[404,'资产或文件不存在或不可访问'],RATE_LIMITED:[429,'请求过多'],INTERNAL_ERROR:[500,'服务暂时不可用']} as const;
export function machineError(req:FastifyRequest,reply:FastifyReply,code:keyof typeof errors){
 const [status,message]=errors[code];if(status===429)reply.header('retry-after','60');
 return reply.code(status).send({error:{code,message},request_id:req.id});
}
const revisionPath='/api/v1/assets/:id/revisions/:revision';
const listPath='/api/v1/assets';
export function manifest(a:Item,all=false,mine=false){
 const c=a.content;
 const keys=a.type==='prompt'||a.type==='skill'?['body']:a.type==='tool'?['body','subtype','url','permissions','dependencies','risks']:a.type==='agent'?['goal','bounds','url','body','workflow','audience','dependencies']:['audience','url','body'];
 const entries=keys.flatMap(k=>{const value=c[k as keyof typeof c];return typeof value==='string'&&value?[[k,value]]:[];});
 return {schema_version:1,asset_id:a.id,revision_id:a.revision,type:a.type,title:c.title,summary:c.summary,topic:a.topic_name??c.topic,tags:c.tags.split(/[,，、]/).map(t=>t.trim()).filter(Boolean),source:c.source,license:c.license,compatibility:'',updated_at:a.updated,payload:Object.fromEntries(entries),files:fileList(c).filter(f=>mine||f.access!=='private').slice(0,all?10:1).map(({id,name,size})=>({id,name,size})),links:[]};
}
export function machine(db:Db,app:FastifyInstance,context:(req:FastifyRequest)=>Promise<Session>,files:AttachmentStorage|undefined,origins:ReadonlySet<string>){
 const buckets=new Map<string,{count:number;expires:number}>();
 function limit(key:string,max:number){
  const now=Date.now();if(buckets.size>=2048)for(const [k,v] of buckets)if(v.expires<=now)buckets.delete(k);
  const prev=buckets.get(key);
  if(!prev&&buckets.size>=2048)return false;
  const v=prev&&prev.expires>now?prev:{count:0,expires:now+60_000};
  if(v.count>=max)return false;v.count++;buckets.set(key,v);return true;
 }
 async function access(req:FastifyRequest,reply:FastifyReply){
  const {scope}=req.query as {scope?:string};
  if(scope!==undefined&&scope!=='public'&&scope!=='mine'){machineError(req,reply,'INVALID_ARGUMENT');return null;}
  const auth=req.headers.authorization;
  if(!limit('ip:'+req.ip,auth?120:60)){machineError(req,reply,'RATE_LIMITED');return null;}
  if(!auth){if(scope==='mine'){machineError(req,reply,'INVALID_CREDENTIAL');return null;}return {};}
  const raw=/^Bearer (ads_[a-f0-9]{64})$/i.exec(auth)?.[1];
  if(!raw){machineError(req,reply,'INVALID_CREDENTIAL');return null;}
  const hash=digest(raw);
  if(!limit('token:'+hash,120)){machineError(req,reply,'RATE_LIMITED');return null;}
  const found=(await db.query<{user_id:string;private_read:boolean}>(
   'SELECT t.user_id,t.private_read FROM machine_tokens t JOIN users u ON u.id=t.user_id WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>now() AND u.disabled_at IS NULL',[hash])).rows[0];
  if(!found){machineError(req,reply,'INVALID_CREDENTIAL');return null;}
  if(scope==='mine'&&!found.private_read){machineError(req,reply,'SCOPE_REQUIRED');return null;}
  await db.query("UPDATE machine_tokens SET last_used_at=now() WHERE token_hash=$1 AND (last_used_at IS NULL OR last_used_at<now()-interval '5 minutes')",[hash]);
  return scope==='mine'?{owner:found.user_id}:{};
 }
 app.get(listPath,async(req,reply)=>{
  const scope=await access(req,reply);if(!scope)return;
  try{const result=await discover(db,filters(req.query),scope,origins);return {items:result.items.map(a=>{const {payload,files,links,...summary}=manifest(a);return summary;}),total:result.total,next_cursor:result.next_cursor};}
  catch(error){if(error instanceof BadQuery)return machineError(req,reply,'INVALID_ARGUMENT');throw error;}
 });
 for(const route of [listPath+'/:id',revisionPath,revisionPath+'/files/:file'])app.get(route,async(req,reply)=>{
  const scope=await access(req,reply);if(!scope)return;
  const {id,revision,file}=req.params as {id:string;revision?:string;file?:string};
  if(!uuid.test(id)||revision&&!uuid.test(revision)||file&&!uuid.test(file))return machineError(req,reply,'INVALID_ARGUMENT');
  const a=await readItem(db,id,scope);
  if(!a||revision&&a.revision!==revision)return machineError(req,reply,'ASSET_NOT_FOUND');
  if(file){const meta=fileList(a.content).find(f=>f.id===file);if(!files||meta?.id!==file)return machineError(req,reply,'ASSET_NOT_FOUND');
    if(meta.access==='private'&&!scope.owner)return machineError(req,reply,'ASSET_NOT_FOUND');
    return files.download(reply,meta,()=>machineError(req,reply,'ASSET_NOT_FOUND'));
  }
  const {content}=prepareBody(a.content,origins);
  return manifest({...a,content},req.headers['x-ads-files']==='all',Boolean(scope.owner));
 });
 app.get('/settings/tokens',async(req,reply)=>{
  const {actor,csrf}=await context(req);if(!actor)return reply.redirect('/login');
  const rows=(await db.query<{id:string;label:string;private_read:boolean;expires_at:Date;revoked_at:Date|null;last_used_at:Date|null}>('SELECT id,label,private_read,expires_at,revoked_at,last_used_at FROM machine_tokens WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100',[actor.id])).rows;
  return reply.type('text/html').send(page('CLI 授权',`<p>凭证只允许读取；7 天到期，可随时撤销。</p><form class="wb-paper wb-editor fields" method="post">${csrfHTML(csrf)}<label>名称 <input name="label" maxlength="60" required></label><label class="choice"><input type="checkbox" name="private_read" value="1">允许读取我自己的私有资产（不包含草稿）</label><button class="primary" name="action" value="issue">生成凭证</button></form><div class="wb-list">${rows.map(t=>`<article class="wb-row"><div><strong>${esc(t.label)}</strong><p>${t.private_read?'公开及本人私有':'仅公开'} · ${t.revoked_at?'已撤销':new Date(t.expires_at).toISOString()} · 最近使用：${t.last_used_at?new Date(t.last_used_at).toISOString():'未使用'}</p></div>${t.revoked_at?'':`<form method="post">${csrfHTML(csrf)}<input type="hidden" name="id" value="${t.id}"><button class="secondary" name="action" value="revoke">撤销</button></form>`}</article>`).join('')}</div>`,actor,csrf));
 });
 app.post('/settings/tokens',async(req,reply)=>{
  const {actor,csrf}=await context(req),f=(req.body??{}) as Record<string,unknown>;
  if(!actor||!equalHex(field(f,'csrf'),csrf))return reply.code(403).send();
  const action=field(f,'action'),id=field(f,'id'),label=field(f,'label');
  if(action==='revoke'&&uuid.test(id)){await db.query('UPDATE machine_tokens SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL',[id,actor.id]);return reply.redirect('/settings/tokens',303);}
  if(action!=='issue'||!label||label.length>60)return reply.code(400).send();
  const raw='ads_'+randomToken();
  await db.query("INSERT INTO machine_tokens(id,user_id,token_hash,label,private_read,expires_at) VALUES($1,$2,$3,$4,$5,now()+interval '7 days')",[randomUUID(),actor.id,digest(raw),label,field(f,'private_read')==='1']);
  return reply.type('text/html').send(page('凭证已生成',`<p>仅在本页显示一次，不要把它发送给他人。</p><pre id="machine-token">${raw}</pre><a href="/settings/tokens">返回授权管理</a>`,actor,csrf));
 });
}
