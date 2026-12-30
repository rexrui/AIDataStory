import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db.js';
import type { Profile } from '../identity/store.js';
import { equalHex } from '../identity/security.js';
import { esc, page } from '../identity/views.js';
import { field, uuid, types } from '../assets/model.js';
import {active,lockPublic,detailSnapshot,commentPage,interact} from './social.js';
import {socialView} from './social-view.js';
import {changeUsage,usage} from './usage.js';
import {usageView} from './usage-view.js';
import { topicLabel } from '../assets/workspace.js';
import { readItem } from '../discovery/store.js';
import { prepareBody } from '../knowledge/store.js';

type Session={token:string;actor?:Profile;csrf:string};
const reasons={copyright:'版权或来源',unsafe:'不安全内容',privacy:'隐私信息',spam:'垃圾信息',other:'其他'};
const publicWhere="a.deleted_at IS NULL AND a.hidden_at IS NULL AND a.published_revision_id IS NOT NULL";
const token=(csrf:string)=>`<input type="hidden" name="csrf" value="${esc(csrf)}">`;
const button=(name:string,value:string,label:string)=>`<button class="secondary" name="${name}" value="${value}">${label}</button>`;
const send=(reply:FastifyReply,title:string,body:string,{actor,csrf}:Session,code=200)=>reply.code(code).type('text/html; charset=utf-8').send(page(title,body,actor,csrf));
const form=(req:FastifyRequest)=>(req.body??{}) as Record<string,unknown>;
const empty='<p class="wb-note">暂无可见记录。</p>';
type AssetRow={id:string;type:keyof typeof types;title:string;summary:string;topic_name:string|null;author:string;updated:string};
const publicFields=`a.id,a.type,r.content->>'title' AS title,r.content->>'summary' AS summary,t.name AS topic_name,
 u.nickname AS author,to_char(r.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD') AS updated`;
const publicJoins=`JOIN asset_revisions r ON r.id=a.published_revision_id AND r.asset_id=a.id
 JOIN users u ON u.id=a.owner_id AND u.disabled_at IS NULL LEFT JOIN topics t ON t.id=r.content->>'topic'`;
const assetsHTML=(rows:AssetRow[],from:string)=>rows.length?rows.map(a=>`<article class="wb-row community-asset" data-asset="${a.id}">
 <div><h2><a href="/assets/${a.id}?from=${encodeURIComponent(from)}" title="${esc(a.title)}">${esc(a.title)}</a></h2>
 <p>${esc(a.summary||'')}</p><div class="asset-byline">${topicLabel(a.topic_name)}<span>${esc(a.author)}</span><time>${esc(a.updated)}</time></div></div>
 <span class="wb-pill">${types[a.type]}</span></article>`).join(''):empty;
const batch=20;
function listPage(req:FastifyRequest){
 const value=(req.query as {page?:unknown}).page??'1';
 return typeof value==='string'&&/^[1-9]\d{0,6}$/.test(value)?Number(value):0;
}
function communityList(rows:AssetRow[],current:number,s:Session,from:string,heading=''){
 return `<section class="wb-paper wb-list" data-community data-account="${s.actor?.id??'guest'}">${heading}${assetsHTML(rows.slice(0,batch),from)}
 <nav data-pages>${current>1?`<a rel="prev" href="?page=${current-1}">上一页</a>`:''}
 ${rows.length>batch?`<a rel="next" href="?page=${current+1}">下一页</a>`:''}</nav></section>
 <script type="module" src="/page-list.mjs"></script>`;
}
export function community(db:Db,app:FastifyInstance,context:(req:FastifyRequest)=>Promise<Session>,origins:ReadonlySet<string>){
 const getId=(req:FastifyRequest)=>(req.params as {id:string}).id;
 const signed=(s:Session,f:ReturnType<typeof form>)=>s.actor&&equalHex(field(f,'csrf'),s.csrf);
 const absent=(r:FastifyReply,s:Session)=>send(r,'不可访问','<p>该内容不存在或不可访问。</p><a href="/discover">返回发现</a>',s,404);
 app.get('/authors/:id',async(req,reply)=>{
  const s=await context(req),id=getId(req);
  if(!uuid.test(id))return absent(reply,s);
  const person=(await db.query<{nickname:string;bio:string;followed:boolean}>('SELECT nickname,bio,EXISTS(SELECT 1 FROM follows WHERE user_id=$2 AND author_id=users.id) AS followed FROM users WHERE id=$1 AND disabled_at IS NULL',[id,s.actor?.id??null])).rows[0];
  if(!person)return absent(reply,s);
  reply.header('content-security-policy',"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  const current=listPage(req);
  if(!current)return reply.code(400).send();
  const rows=(await db.query<AssetRow>(`SELECT ${publicFields} FROM assets a ${publicJoins} WHERE ${publicWhere} AND a.owner_id=$1 ORDER BY r.created_at DESC,a.id DESC LIMIT $2 OFFSET $3`,[id,batch+1,(current-1)*batch])).rows;
  return send(reply,person.nickname,`<p class="wb-lead">${esc(person.bio)}</p>${s.actor&&s.actor.id!==id?`<form method="post" action="/authors/${id}/follow">${token(s.csrf)}${button('action',person.followed?'remove':'add',person.followed?'取消关注':'关注作者')}</form>`:''}${communityList(rows,current,s,req.url,'<h2>公开资产</h2>')}`,s);
 });
 app.post('/authors/:id/follow',async(req,reply)=>{
  const s=await context(req),f=form(req),id=getId(req),action=field(f,'action');
  if(!signed(s,f)||!s.actor)return reply.code(403).send();
  if(!uuid.test(id)||s.actor.id===id||!['add','remove'].includes(action))return reply.code(400).send();
  if(action==='remove')await db.query('DELETE FROM follows WHERE user_id=$1 AND author_id=$2',[s.actor.id,id]);
  else await db.query('INSERT INTO follows SELECT $1, id FROM users WHERE id=$2 ON CONFLICT DO NOTHING',[s.actor.id,id]);
  return reply.redirect('/authors/'+id,303);
 });
 app.get('/favorites',async(req,reply)=>{
  const s=await context(req);if(!s.actor)return reply.redirect('/login');
  reply.header('content-security-policy',"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
  const current=listPage(req);
  if(!current)return reply.code(400).send();
  const rows=(await db.query<AssetRow>(`SELECT ${publicFields} FROM favorites f JOIN assets a ON a.id=f.asset_id ${publicJoins} WHERE f.user_id=$1 AND ${publicWhere} ORDER BY f.created_at DESC,a.id DESC LIMIT $2 OFFSET $3`,[s.actor.id,batch+1,(current-1)*batch])).rows;
  return send(reply,'我的收藏',communityList(rows,current,s,req.url),s);
 });
 app.get('/moderation-notices',async(req,reply)=>{
  const s=await context(req);if(!s.actor)return reply.redirect('/login');
  const rows=(await db.query<{asset_id:string;decision:string;title:string;topic_name:string|null}>(`SELECT r.asset_id,r.decision,rev.content->>'title' AS title,t.name AS topic_name FROM reports r JOIN assets a ON a.id=r.asset_id
 JOIN asset_revisions rev ON rev.id=a.working_revision_id AND rev.asset_id=a.id
 LEFT JOIN topics t ON t.id=rev.content->>'topic' WHERE a.owner_id=$1 AND r.status='hidden' AND a.deleted_at IS NULL ORDER BY r.created_at DESC LIMIT 100`,[s.actor.id])).rows;
  return send(reply,'治理结果',rows.map(r=>`<article class="wb-row community-asset"><div><h2><a href="/assets/${r.asset_id}?from=%2Fmoderation-notices">${esc(r.title||'未命名资产')}</a></h2><div class="asset-byline">${topicLabel(r.topic_name)}<span>资产已下架</span></div><p>${esc(r.decision)}</p></div></article>`).join('')||empty,s);
 });
 app.get('/assets/:id/comments',async(req,reply)=>{
  const id=getId(req),s=await context(req);
  if(!uuid.test(id)||!await readItem(db,id))return reply.code(404).send();
  const identity=req.headers['x-community-session'];
  if(identity!==undefined&&identity!==(s.actor?s.csrf:'guest'))return reply.code(403).send();
  if(req.method==='HEAD')return reply.code(200).send();
  const page=await commentPage(db,id,s.actor?.id,(req.query as {cursor?:string}).cursor);
  if(!page)return reply.code(400).send();
  return page;
 });
 app.post('/assets/:id/social',async(req,reply)=>{
  const s=await context(req),f=form(req),id=getId(req),action=field(f,'action');
  if(!signed(s,f)||!s.actor)return reply.code(403).send();
  if(!uuid.test(id))return absent(reply,s);
  const user=s.actor.id;
  // Avoid acquiring the assistant asset lock before the account lock.
  const result=await db.serialized!('social:'+id,async tx=>{
   if(!await active(tx,user,s.token))return 403;
   if(!await lockPublic(tx,id))return 404;
   if(['reuse','rate','unrate'].includes(action)){
    const status=await changeUsage(tx,id,user,f);
    return status===200?usage(tx,id,user):status;
   }
   if(action==='report'){
    const reason=field(f,'reason'),note=field(f,'note');
    if(!Object.hasOwn(reasons,reason)||note.length>500)return 400;
    await tx.query('INSERT INTO reports(id,asset_id,reporter_id,reason,note) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING',[randomUUID(),id,user,reason,note]);
    return {reported:true};
   }
   return interact(tx,id,user,f);
  });
  if(typeof result==='number')return reply.code(result).send();
  if(action==='report')return reply.redirect('/assets/'+id+'?reported=1',303);
  if(req.headers.accept?.includes('application/json'))return result;
  return reply.redirect('/assets/'+id+(action.includes('comment')?'#discussion':'#community'),303);
 });
 app.get('/assets/:id/copy',async(req,reply)=>{
  const id=getId(req);if(!uuid.test(id))return reply.code(404).send();
  const a=await readItem(db,id);if(!a||!['prompt','skill'].includes(a.type)||!a.content.body)return reply.code(404).send();
  return reply.type('text/plain; charset=utf-8').send(prepareBody(a.content,origins).content.body);
 });
 app.post('/assets/:id/copied',async(req,reply)=>{
  const id=getId(req);if(!uuid.test(id))return reply.code(404).send();
  const event=await db.query(`INSERT INTO usage_events(id,asset_id,kind) SELECT $1,a.id,'copy' FROM assets a JOIN asset_revisions r ON r.id=a.published_revision_id WHERE a.id=$2 AND ${publicWhere} AND a.type IN ('prompt','skill') AND coalesce(r.content->>'body','')<>'' RETURNING id`,[randomUUID(),id]);
  return reply.code(event.rows.length?204:404).send();
 });
 app.get('/admin/reports',async(req,reply)=>{
  const s=await context(req);if(s.actor?.role!=='admin')return reply.code(403).send();
  const rows=(await db.query<{id:string;asset_id:string;reason:keyof typeof reasons;note:string;title:string|null;topic_name:string|null}>(`SELECT r.id,r.asset_id,r.reason,r.note,rev.content->>'title' AS title,t.name AS topic_name FROM reports r JOIN assets a ON a.id=r.asset_id
 LEFT JOIN asset_revisions rev ON rev.id=a.published_revision_id AND rev.asset_id=a.id AND ${publicWhere}
 LEFT JOIN topics t ON t.id=rev.content->>'topic' WHERE r.status='open' ORDER BY r.created_at LIMIT 100`)).rows;
  const body=rows.map(r=>`<section class="wb-paper wb-editor"><h2>${r.title?`<a href="/assets/${r.asset_id}">${esc(r.title)}</a>`:'资产不再公开'}</h2>${r.title?topicLabel(r.topic_name):''}<p>${esc(reasons[r.reason]??r.reason)}：${esc(r.note)}</p><form class="fields" action="/admin/reports/${r.id}" method="post">${token(s.csrf)}<label>处置原因 <input name="decision" maxlength="300" required></label><div class="actions">${r.title?button('action','hide','下架公开资产'):''}${button('action','dismiss','驳回举报')}</div></form></section>`).join('')||empty;
  return reply.type('text/html; charset=utf-8').send(page('举报审核',body,s.actor,s.csrf,'','reports'));
 });
 app.post('/admin/reports/:id',async(req,reply)=>{
  const s=await context(req),f=form(req),id=getId(req),action=field(f,'action'),decision=field(f,'decision');
  if(s.actor?.role!=='admin'||!signed(s,f))return reply.code(403).send();
  if(!uuid.test(id)||!decision||decision.length>300||!['hide','dismiss'].includes(action))return reply.code(400).send();
  const admin=s.actor.id;
  const status=await db.serialized!('report:'+id,async tx=>{
   if(!await active(tx,admin,s.token,true))return 403;
   const result=action==='hide'?await tx.query(`WITH report AS (SELECT asset_id FROM reports WHERE id=$1 AND status='open' FOR UPDATE), hidden AS (
    UPDATE assets a SET hidden_at=now(),published_revision_id=NULL,published_topic_id=NULL,version=version+1 FROM report WHERE a.id=report.asset_id AND ${publicWhere} RETURNING a.id)
    UPDATE reports SET status='hidden',decision=$2,decided_by=$3 FROM hidden WHERE reports.id=$1 AND reports.asset_id=hidden.id RETURNING reports.id`,[id,decision,admin])
   :await tx.query("UPDATE reports SET status='dismissed',decision=$2,decided_by=$3 WHERE id=$1 AND status='open' RETURNING id",[id,decision,admin]);
   return result.rows.length?303:409;
  });
  return status===303?reply.redirect('/admin/reports',303):reply.code(status).send();
 });
 return {async details(a:{id:string;published_revision_id:string|null;owner?:string;type:string;content:{body:string}},s:Omit<Session,'token'>,reported:boolean){
   const data=await detailSnapshot(db,a.id,s.actor?.id);
   if(!data||!a.published_revision_id)return '';
   const start=`<form method="post" action="/assets/${a.id}/social">${token(s.csrf)}`;
   const panel=usageView(data.usage,start,!s.actor?'guest':!a.owner||a.owner===s.actor.id?'author':'reader');
   const report=s.actor?`<details class="report-disclosure"><summary>举报此资产</summary>${start}<label>原因 <select name="reason">${Object.entries(reasons).map(([k,v])=>`<option value="${k}">${v}</option>`).join('')}</select></label><label>补充说明 <textarea name="note" maxlength="500"></textarea></label>${button('action','report','提交举报')}</form></details>`:'';
   return socialView(a.id,data.state,data.comments,start,!!s.actor,a.published_revision_id)+`<section id="community" class="wb-paper wb-editor" tabindex="-1">
    <h2>使用统计</h2>${panel}${report}${reported?'<p role="status">举报已提交。</p>':''}</section>`;
 }};
}
