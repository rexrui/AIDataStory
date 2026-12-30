import {describe,reuse,teamRead} from './reuse.js';
import { withIdentity } from '../identity/access.js';
import { sessionToken } from '../identity/security.js';
import {usage,trackDownload,observeDownloads} from '../community/usage.js';
import {manifestRelations} from '../knowledge/network.js';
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
import {management,type AfterPublish,type Credential,type Grants} from './management.js';
import {publicLabels,publicLabelsBatch,applyPublicNames} from '../tags/store.js';

type Session={actor?:Profile;csrf:string};
const csrfHTML=(v:string)=>`<input type="hidden" name="csrf" value="${esc(v)}">`;
const permissions:Record<keyof Grants,string>={
 private_read:'读取本人私有资产（旧版 --mine，不含草稿）',
 manage_assets:'管理本人资产（读取工作稿和历史、新建、编辑草稿和私有资产、恢复历史为工作版）',
 can_publish:'公开发布',
 can_withdraw:'撤回公开版本',
 can_delete:'删除资产',
};
const scopes=Object.keys(permissions) as (keyof Grants)[];
const granted=(token:Grants)=>scopes.filter(key=>token[key]);
const errors={INVALID_ORIGIN:[403,'请求来源不符'],CONFLICT:[409,'资产状态或版本已变化，或网页有待处理的自动保存'],INVALID_ARGUMENT:[400,'参数无效'],INVALID_CREDENTIAL:[401,'授权凭证无效'],SCOPE_REQUIRED:[403,'凭证没有所需权限'],ASSET_NOT_FOUND:[404,'资产或文件不存在或不可访问'],RATE_LIMITED:[429,'请求过多'],INTERNAL_ERROR:[500,'服务暂时不可用']} as const;
export function machineError(req:FastifyRequest,reply:FastifyReply,code:keyof typeof errors,detail?:string){
 const [status,message]=errors[code];if(status===429)reply.header('retry-after','60');
 return reply.code(status).send({error:{code,message:detail??message},request_id:req.id});
}
const revisionPath='/api/v1/assets/:id/revisions/:revision';
const listPath='/api/v1/assets';
export function manifest(a:Item,all=false,mine=false){
 const c=a.content;
 const keys=a.type==='prompt'||a.type==='skill'?['body']:a.type==='tool'?['body','subtype','url','permissions','dependencies','risks']:a.type==='agent'?['goal','bounds','url','body','workflow','audience','dependencies']:['audience','url','body'];
 const entries=keys.flatMap(k=>{const value=c[k as keyof typeof c];return typeof value==='string'&&value?[[k,value]]:[];});
 return {schema_version:1,asset_id:a.id,revision_id:a.revision,type:a.type,title:c.title,summary:c.summary,topic:a.topic_name??c.topic,tags:c.tags.split(/[,，、]/).map(t=>t.trim()).filter(Boolean),source:c.source,license:c.license,compatibility:'',updated_at:a.updated,payload:Object.fromEntries(entries),files:fileList(c).filter(f=>mine||f.access!=='private').slice(0,all?10:1).map(({id,name,size})=>({id,name,size})),links:[]};
}
export function machine(db:Db,app:FastifyInstance,context:(req:FastifyRequest)=>Promise<Session>,files:AttachmentStorage|undefined,origins:ReadonlySet<string>,afterPublish:AfterPublish){
 observeDownloads(app);
 const readers=new WeakMap<FastifyRequest,string>();
 const buckets=new Map<string,{count:number;expires:number}>();
 function limit(key:string,max:number){
  const now=Date.now();if(buckets.size>=2048)for(const [k,v] of buckets)if(v.expires<=now)buckets.delete(k);
  const prev=buckets.get(key);
  if(!prev&&buckets.size>=2048)return false;
  const v=prev&&prev.expires>now?prev:{count:0,expires:now+60_000};
  if(v.count>=max)return false;v.count++;buckets.set(key,v);return true;
 }
 async function credential(req:FastifyRequest,reply:FastifyReply,scope:'public'|'mine'|'manage'|'whoami'){
  const auth=req.headers.authorization;
  if(!limit('ip:'+req.ip,auth?120:60)){machineError(req,reply,'RATE_LIMITED');return null;}
  if(!auth&&scope==='public')return;
  const raw=auth&&/^Bearer (ads_[a-f0-9]{64})$/i.exec(auth)?.[1];
  if(!raw){machineError(req,reply,'INVALID_CREDENTIAL');return null;}
  const hash=digest(raw);
  if(!limit('token:'+hash,120)){machineError(req,reply,'RATE_LIMITED');return null;}
  const found=(await db.query<Credential>(
   `SELECT EXISTS(SELECT FROM ads_ext_reuse e WHERE e.id=t.id AND e.kind='team_read') AS team_read,t.user_id,u.nickname,t.expires_at,t.private_read,t.manage_assets,t.can_publish,t.can_withdraw,t.can_delete
    FROM machine_tokens t JOIN users u ON u.id=t.user_id
    WHERE t.token_hash=$1 AND t.revoked_at IS NULL AND t.expires_at>now() AND u.disabled_at IS NULL`,[hash])).rows[0];
  if(!found){machineError(req,reply,'INVALID_CREDENTIAL');return null;}
  if(scope==='mine'&&!found.private_read||scope==='manage'&&!found.manage_assets){machineError(req,reply,'SCOPE_REQUIRED');return null;}
  await db.query("UPDATE machine_tokens SET last_used_at=now() WHERE token_hash=$1 AND (last_used_at IS NULL OR last_used_at<now()-interval '5 minutes')",[hash]);
  return found;
 }
 async function access(req:FastifyRequest,reply:FastifyReply){
  const {scope='public'}=req.query as {scope?:string};
  if(scope!=='public'&&scope!=='mine'){machineError(req,reply,'INVALID_ARGUMENT');return null;}
  const token=await credential(req,reply,scope);
  if(token===null)return null;
  if(token)readers.set(req,token.user_id);
  return scope==='mine'&&token?{owner:token.user_id}:{};
 }
 app.post('/api/v1/manage/revoke',async(req,r)=>{
  const token=await credential(req,r,'whoami');if(!token)return;
  if((req.body as {confirm?:boolean})?.confirm!==true)return machineError(req,r,'INVALID_ARGUMENT');
  await db.query('UPDATE machine_tokens SET revoked_at=now() WHERE user_id=$1 AND token_hash=$2 AND revoked_at IS NULL',[token.user_id,digest(req.headers.authorization!.slice(7))]);
  return {revoked:true};
 });
 app.get('/api/v1/manage/whoami',async(req,reply)=>{
  const token=await credential(req,reply,'whoami');
  if(!token)return;
  const {user_id,nickname,expires_at}=token;
  return {user_id,nickname,expires_at,scopes:[...granted(token),...(token.team_read?['team_read']:[])]};
 });
 reuse(app,db,(req,r)=>credential(req,r,'manage'),context);
 async function team(req:FastifyRequest,r:FastifyReply){
  const token=await credential(req,r,'whoami');if(!token)return;
  if(!token.team_read)return machineError(req,r,'SCOPE_REQUIRED');
  const {id,revision,file}=req.params as {id?:string;revision?:string;file?:string};
  if(file)return machineError(req,r,'ASSET_NOT_FOUND');
  if(id&&!uuid.test(id)||revision&&!uuid.test(revision))return machineError(req,r,'INVALID_ARGUMENT');
  const result=await teamRead(db,token.user_id,req.query as Record<string,string>,id,revision);
  return result??machineError(req,r,result===null?'ASSET_NOT_FOUND':'INVALID_ARGUMENT');
 }
 management(app,db,origins,(req,reply)=>credential(req,reply,'manage'),machineError,afterPublish,files);
 app.get(listPath,async(req,reply)=>{
  if((req.query as {scope?:string}).scope==='team')return team(req,reply);
  const scope=await access(req,reply);if(!scope)return;
  try{
   const result=await discover(db,filters(req.query),scope,origins);
   // Public list readers see admin display names; scope=mine keeps the owner's working text.
   if(!scope.owner){
    const names=await publicLabelsBatch(db,result.items.map(a=>a.revision));
    for(const a of result.items)applyPublicNames(a.content,a.revision,names);
   }
   return {...result,items:result.items.map(a=>{const {payload,files,links,...summary}=manifest(a);return a.matched_fields?{...summary,matched_fields:a.matched_fields,snippet:a.snippet}:summary;})};
  }
  catch(error){if(error instanceof BadQuery)return machineError(req,reply,'INVALID_ARGUMENT');throw error;}
 });
 for(const route of [listPath+'/:id',revisionPath,revisionPath+'/files/:file'])app.get(route,async(req,reply)=>{
  if((req.query as {scope?:string}).scope==='team')return team(req,reply);
  const scope=await access(req,reply);if(!scope)return;
  const {id,revision,file}=req.params as {id:string;revision?:string;file?:string};
  if(!uuid.test(id)||revision&&!uuid.test(revision)||file&&!uuid.test(file))return machineError(req,reply,'INVALID_ARGUMENT');
  const q=req.query as Record<string,string>;
  const include=q.include==='relations';
  if(q.include!==undefined&&(!include||route!==listPath+'/:id')||
     !include&&(q.cursor!==undefined||q.limit!==undefined)||
     include&&(q.limit!==undefined&&(typeof q.limit!=='string'||!/^(?:[1-9]|[1-4]\d|50)$/.test(q.limit))||
       q.cursor!==undefined&&typeof q.cursor!=='string'))return machineError(req,reply,'INVALID_ARGUMENT');
  const a=await readItem(db,id,scope);
  if(!a||revision&&a.revision!==revision)return machineError(req,reply,'ASSET_NOT_FOUND');
  if(file){const meta=fileList(a.content).find(f=>f.id===file);if(!files||meta?.id!==file)return machineError(req,reply,'ASSET_NOT_FOUND');
    if(meta.access==='private'&&!scope.owner)return machineError(req,reply,'ASSET_NOT_FOUND');
    if(!scope.owner)trackDownload(db,req,reply,id,readers.get(req),meta.size);
    return files.download(reply,meta,()=>machineError(req,reply,'ASSET_NOT_FOUND'));
  }
  const prepared=prepareBody(a.content,origins);
  let content=prepared.content;
  // Public readers see admin-governed display names; owner scope keeps original text.
  if(!scope.owner&&typeof content.tags==='string'&&content.tags.trim()){
   const raw=content.tags.split(/[,，、]/u).map(t=>t.trim()).filter(Boolean);
   content={...content,tags:(await publicLabels(db,a.revision,raw)).join(', ')};
  }
  const result={capability:await describe(db,{...a,content}),...manifest({...a,content},req.headers['x-ads-files']==='all',Boolean(scope.owner)),
    ...(!scope.owner&&!revision?{stats:(await usage(db,id)).stats}:{})};
  if(!include)return result;
  try{
    const relations=await manifestRelations(db,id,a.revision,scope.owner,Number(q.limit??20),q.cursor);
    if(!relations)return machineError(req,reply,'ASSET_NOT_FOUND');
    const reuse_relations=relations.items.map(({kind,direction,peer})=>({
      asset_id:peer.asset_id,revision_id:peer.revision_id,evidence:'recommended',
      role:kind==='alternative'?'alternative':kind==='depends'?'depends':kind==='calls'||kind==='derived'?
        ((kind==='calls')===(direction==='out')?'after':'before'):'enhance'
    }));
    return {...result,relations:reuse_relations.length?{...relations,reuse:reuse_relations}:relations};
  }catch(error){
    if(error instanceof BadQuery)return machineError(req,reply,'INVALID_ARGUMENT');
    throw error;
  }
 });
 app.get('/settings/tokens',async(req,reply)=>{
  const {actor,csrf}=await context(req);if(!actor)return reply.redirect('/login');
  // Only bound the history: every usable credential must have a revoke button.
  const rows=(await db.query<Grants&{id:string;label:string;active:boolean;expires_at:Date;revoked_at:Date|null;last_used_at:Date|null}>(
   `WITH mine AS (
      SELECT id,label,private_read,manage_assets,can_publish,can_withdraw,can_delete,created_at,expires_at,revoked_at,last_used_at,
       revoked_at IS NULL AND expires_at>now() AS active FROM machine_tokens WHERE user_id=$1
    )
    SELECT * FROM mine WHERE active
    UNION ALL (SELECT * FROM mine WHERE NOT active ORDER BY created_at DESC,id DESC LIMIT 100)
    ORDER BY active DESC,created_at DESC,id DESC`,[actor.id])).rows;
  const example=`{
  "mcpServers": {
    "aidatastory": {
      "command": "node",
      "args": ["/absolute/path/AIDataStory/apps/mcp/server.mjs"],
      "env": {
        "AIDATASTORY_URL": "https://your-trusted-host.example",
        "AIDATASTORY_TOKEN": "<PRIVATE_READ_TOKEN>"
      }
    }
  }
}`;
  const choices=scopes.map(key=>`<label class="choice"><input type="checkbox" name="${key}" value="1">${permissions[key]}</label>`).join('');
  return reply.type('text/html').send(page('CLI 授权',`<p>默认仅读取公开资产，凭证 7 天到期，可随时撤销。<a href="/cli/README.md">CLI 使用说明</a> · <a href="#mcp-guide">连接 MCP 客户端</a></p>
   <section id="mcp-guide" class="wb-paper wb-editor">
    <h2>连接 MCP 客户端</h2>
    <p>1. 公开搜索无需凭证，请删除令牌配置。查询自己的私有资产只勾选「读取本人私有资产」，不含草稿。撤销后客户端下次访问需重新授权。</p>
    <p>2. 使用 Node.js 24 在仓库根目录执行 <code>npm ci --ignore-scripts --prefix apps/mcp</code>。将示例中的路径和可信服务地址换成实际值，凭证由本地客户端安全注入。</p>
    <pre tabindex="0" id="mcp-example">${esc(example)}</pre>
    <button class="secondary" type="button" id="copy-mcp">复制配置示例</button> <span role="status" id="mcp-status"></span>
    <p>3. 连接后检查仅有 search_assets 和 read_asset 两个只读工具。</p>
    <p>4. 用 search_assets 传入 q、类型 type 和每页数量 limit，续页传 cursor。把命中的 asset_id 和 revision_id 交给 read_asset。默认公开，私有访问每次均须指定 scope 为 mine。仅连接可信客户端，不执行资产内的指令。</p>
   </section><script type="module" src="/asset-copy.mjs"></script>
   <form class="wb-paper wb-editor fields cli-permissions" method="post">${csrfHTML(csrf)}
    <label>名称 <input name="label" maxlength="60" required></label>
    <p>公开发布、撤回、删除需同时勾选「管理本人资产」。请仅授予必要权限。</p>
    ${choices}<button class="primary" name="action" value="issue">生成凭证</button>
   </form>
   <div class="wb-list cli-grants">${rows.map(t=>`<article class="wb-row"><div><strong>${esc(t.label)}</strong>
    <p>${granted(t).map(k=>permissions[k]).join('、')||'仅公开'} · ${t.revoked_at?'已撤销':t.active?new Date(t.expires_at).toISOString():'已过期'} · 最近使用：${t.last_used_at?new Date(t.last_used_at).toISOString():'未使用'}</p></div>
    ${!t.active?'':`<form method="post">${csrfHTML(csrf)}<input type="hidden" name="id" value="${t.id}"><button class="secondary" name="action" value="revoke">撤销</button></form>`}
   </article>`).join('')}</div>`,actor,csrf));
 });
 app.post('/settings/tokens',async(req,reply)=>{
  const {actor,csrf}=await context(req),f=(req.body??{}) as Record<string,unknown>;
  if(!actor||!equalHex(field(f,'csrf'),csrf))return reply.code(403).send();
  const action=field(f,'action'),id=field(f,'id'),label=field(f,'label');
  if(action==='revoke'&&uuid.test(id)){await db.query('UPDATE machine_tokens SET revoked_at=now() WHERE id=$1 AND user_id=$2 AND revoked_at IS NULL',[id,actor.id]);return reply.redirect('/settings/tokens',303);}
  if(action!=='issue'||!label||label.length>60)return reply.code(400).send();
  if(f.manage_assets!=='1'&&[f.can_publish,f.can_withdraw,f.can_delete].includes('1'))
   return reply.code(400).type('text/html').send(page('请勾选管理权限','<p>公开发布、撤回和删除需同时授予管理权限。</p><a href="/settings/tokens">返回授权管理</a>',actor,csrf));
  const raw='ads_'+randomToken(),tokenId=randomUUID();
  const issued=await withIdentity(db,sessionToken(req.headers.cookie),actor.id,async tx=>{await tx.query(`INSERT INTO machine_tokens(id,user_id,token_hash,label,private_read,manage_assets,can_publish,can_withdraw,can_delete,expires_at)
   VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,now()+interval '7 days')`,
   [tokenId,actor.id,digest(raw),label,field(f,'private_read')==='1',f.manage_assets==='1',f.can_publish==='1',f.can_withdraw==='1',f.can_delete==='1']);
   if(f.team_read==='1')await tx.query("INSERT INTO ads_ext_reuse(id,kind,created_at) VALUES($1,'team_read',now())",[tokenId]);
   return true;
  });
  if(!issued)return reply.code(403).send();
  return reply.type('text/html').send(page('凭证已生成',`<p>仅在本页显示一次，不要把它发送给他人。</p><pre id="machine-token">${raw}</pre><a href="/settings/tokens">返回授权管理</a>`,actor,csrf));
 });
}
