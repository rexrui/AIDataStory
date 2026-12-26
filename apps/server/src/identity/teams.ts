import type {FastifyInstance,FastifyRequest} from 'fastify';
import {randomUUID} from 'node:crypto';
import type {Db} from '../db.js';
import {appendEvent,seat,seats,teamRevision,type Seat} from '../assets/team-access.js';
import {uuid} from '../assets/model.js';
import {withIdentity} from './access.js';
import {digest,equalHex} from './security.js';
import type {Profile} from './store.js';
import {esc,page} from './views.js';

type Context=(req:FastifyRequest)=>Promise<{actor?:Profile;token:string;csrf:string}>;
type Fields=Record<string,string>;
const active=`SELECT t.id,t.team_name FROM ads_ext_team_events t WHERE kind='create'
 AND NOT EXISTS(SELECT FROM ads_ext_team_events d WHERE d.team_id=t.id AND d.kind='disable')`;
const hidden=(name:string,value:string)=>`<input type="hidden" name="${name}" value="${esc(value)}">`;
const header=(csrf:string,action:string)=>'<form class="fields" method="post">'+hidden('csrf',csrf)+hidden('action',action);
const exact=(f:Fields,keys:string[])=>Object.keys(f).every(k=>['csrf','action',...keys].includes(k)&&typeof f[k]==='string');

export async function myTeam(db:Db,id:string){
 const {rows}=await db.query<Seat>(`WITH members AS (${seats}) SELECT * FROM members
 WHERE team_id=(SELECT team_id FROM members WHERE member_id=$1) ORDER BY nickname,member_id`,[id]);
 return '<section class="wb-paper team-space"><h2>我的团队</h2>'+(rows.length?
  '<h3>'+esc(rows[0].team_name)+'</h3><ul>'+rows.map(r=>'<li>'+esc(r.nickname)+' · '+esc(r.user_code??'')+'</li>').join('')+'</ul>':'<p>未加入</p>')+'</section>';
}

async function manage(tx:Db,actor:string,f:Fields){
 const {action,teamId,memberCode,expected}=f;
 if(action==='create'){
  const name=f.name?.trim();
  if(!exact(f,['name'])||!name||name.length>60||/[\p{Cc}]/u.test(name))return 400;
  if((await tx.query(active+' AND lower(t.team_name)=lower($1)',[name])).rows.length)return 409;
  await appendEvent(tx,action,actor,{name,team:randomUUID()});
 }else{
  if(!['disable','assign','remove'].includes(action))return 400;
  if(action!=='remove'&&(!uuid.test(teamId)||!(await tx.query(active+' AND t.id=$1',[teamId])).rows.length))return 409;
  if(action==='disable'){
   if(!exact(f,['teamId','confirm'])||f.confirm!=='1')return 400;
   await appendEvent(tx,action,actor,{team:teamId});
  }else{
   if(!exact(f,['memberCode','expected','teamId','confirm'])||f.confirm!=='1'||!memberCode)return 400;
   const member=(await tx.query<{id:string}>('SELECT id FROM users WHERE lower(user_code)=lower($1) AND disabled_at IS NULL',[memberCode])).rows[0]?.id;
   if(!member)return 404;
   const before=await seat(tx,member);
   if((before?.id??'none')!==expected||(action==='remove'?!before:before?.team_id===teamId))return 409;
   await appendEvent(tx,action,actor,{member,team:action==='remove'?before!.team_id:teamId});
  }
 }
 return 303;
}

async function adminPage(db:Db,csrf:string){
 const teams=(await db.query<{id:string;team_name:string}>(active+' ORDER BY t.team_name')).rows;
 const members=(await db.query<Seat>(seats+' ORDER BY t.team_name,u.nickname')).rows;
 const options=(current='')=>teams.filter(t=>t.id!==current).map(t=>`<option value="${t.id}">${esc(t.team_name)}</option>`).join('');
 const check='<label><input type="checkbox" required name="confirm" value="1">确认变更。离队成员立即失权，原团队发布暂停，重新加入不会恢复。</label>';
 const audit=(await db.query<{kind:string;seq:string;name:string;code:string;actor:string;time:string}>(`SELECT e.kind,e.seq,to_char(e.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') AS time,t.team_name name,u.user_code code,a.user_code actor
 FROM ads_ext_team_events e JOIN users a ON a.id=e.actor_id LEFT JOIN users u ON u.id=e.member_id
 LEFT JOIN ads_ext_team_events t ON t.id=e.team_id WHERE e.kind IN ('create','disable','assign','remove') ORDER BY seq DESC LIMIT 30`)).rows;
 return '<div class="team-space">'+header(csrf,'create')+'<label>团队名称<input required name="name" maxlength="60"></label><button>创建团队</button></form>'+
 (teams.length?header(csrf,'assign')+hidden('expected','none')+'<label>未入队用户 Code<input name="memberCode" required></label><select name="teamId" aria-label="目标团队">'+options()+'</select>'+check+'<button>加入团队</button></form>':'')+
 teams.map(t=>`<section class="wb-paper team-space"><h2>${esc(t.team_name)}</h2>`+members.filter(m=>m.team_id===t.id).map(m=>{
  const fields=hidden('memberCode',m.user_code)+hidden('expected',m.id);
  return '<h3>'+esc(m.nickname)+' · '+esc(m.user_code)+'</h3>'+(teams.length>1?header(csrf,'assign')+fields+'<select name="teamId" aria-label="目标团队">'+options(t.id)+'</select>'+check+'<button>调队</button></form>':'')+
    header(csrf,'remove')+fields+check+'<button>移除成员</button></form>';
 }).join('')+header(csrf,'disable')+hidden('teamId',t.id)+check+'<button>停用团队</button></form></section>').join('')+
 '<h2>最近管理记录（北京时间）</h2>'+audit.map(e=>`<p>#${e.seq} · ${esc(e.time)} · ${esc(e.actor??'')} · ${({create:'创建',disable:'停用',assign:'加入',remove:'移除'} as Fields)[e.kind]} · ${esc(e.name)} ${esc(e.code??'')}</p>`).join('')+'</div>';
}

type Draft={version:number;working_revision_id:string;published_revision_id:string|null;last:string|null;kind:string;content:{title:string;summary:string;body:string}};
async function preview(tx:Db,actor:string,id:string,lock=false){
 return (await tx.query<Draft>(`SELECT a.version,a.working_revision_id,a.published_revision_id,r.content,e.id AS last,e.kind
 FROM assets a JOIN asset_revisions r ON r.asset_id=a.id AND r.id=a.working_revision_id
 LEFT JOIN LATERAL (SELECT id,kind FROM ads_ext_team_events WHERE asset_id=a.id ORDER BY seq DESC LIMIT 1) e ON true
 WHERE a.owner_id=$1 AND a.id=$2 AND a.hidden_at IS NULL AND a.deleted_at IS NULL ${lock?'FOR UPDATE OF a':''}`,[actor,id])).rows[0];
}
const receiptKey=randomUUID();
const proof=(actor:string,id:string,d:Draft,m?:Seat)=>digest(JSON.stringify([receiptKey,actor,id,d.version,d.working_revision_id,d.last,m?.id]));
const shareable=(d:Draft)=>!!d.content.title?.trim()&&!!d.content.body?.trim()&&
 !/(?:https?:|\/(?:workspace|assets)\/|\[\[|data:|<!--)/i.test([d.content.title,d.content.summary,d.content.body].join('\n'));
const display=(c:Draft['content'])=>`<h2>${esc(c.title)}</h2><p>${esc(c.summary||'')}</p><pre>${esc(c.body)}</pre>`;
export async function publicationBar(db:Db,actor:string,id:string,revision:string){
 const row=(await db.query<{revision:string|null;kind:string}>(`SELECT ${teamRevision} AS revision,
  (SELECT kind FROM ads_ext_team_events WHERE asset_id=a.id ORDER BY seq DESC LIMIT 1) kind
  FROM assets a WHERE a.owner_id=$1 AND a.id=$2`,[actor,id])).rows[0];
 const status=row?.revision?'团队已发 '+row.revision.slice(0,8):row?.kind==='publish'?'原团队发布已暂停':'';
 return `<nav class="team-bar"><span>工作稿 ${revision.slice(0,8)}${status?' · '+status:''}</span>
  <a href="/workspace/${id}/team">团队内公开 · 预览已保存版本</a>
  <a href="/workspace/import?asset=${id}">来源与关系</a></nav>`;
}
export async function shared(db:Db,actor:string,id:string){
 return (await db.query<{revision:string;content:Draft['content']}>(`SELECT r.id revision,r.content FROM assets a
 JOIN asset_revisions r ON r.asset_id=a.id AND r.id=${teamRevision} WHERE a.id=$2`,[actor,id])).rows[0];
}
export function teamDetail(id:string,item:NonNullable<Awaited<ReturnType<typeof shared>>>){
 return `<article class="wb-paper team-space"><p>团队内公开 · 已确认修订 ${item.revision.slice(0,8)}</p>${display(item.content)}
 <button type="button" data-copy-source="/assets/${id}/team-copy?revision=${item.revision}" data-team>复制正文</button>
 <p role="status" data-copy-status></p></article><script type="module" src="/asset-copy.mjs"></script>`;
}
export function teamRoutes(app:FastifyInstance,db:Db,context:Context){
 app.get('/admin/teams',async(req,r)=>{
  const {actor,csrf}=await context(req);
  if(actor?.role!=='admin')return r.code(403).send();
  return r.type('text/html').send(page('团队与成员',await adminPage(db,csrf),actor,csrf));
 });
 app.post<{Body:Fields}>('/admin/teams',async(req,r)=>{
  const {actor,csrf,token}=await context(req);
  if(actor?.role!=='admin'||!equalHex(req.body?.csrf,csrf))return r.code(403).send();
  const code=await withIdentity(db,token,actor.id,(tx,role)=>role==='admin'?manage(tx,actor.id,req.body):Promise.resolve(403));
  return code===303?r.redirect('/admin/teams',303):r.code(code??403).send('请核对账号、团队和最新归属后重试。');
 });
 app.get<{Params:{id:string};Querystring:{revision:string}}>('/assets/:id/team-copy',async(req,r)=>{
  const {actor}=await context(req),{id}=req.params;
  const item=actor&&uuid.test(id)&&await shared(db,actor.id,id);
  return item&&item.revision===req.query.revision?r.type('text/plain').send(item.content.body):r.code(404).send();
 });
 app.get<{Params:{id:string}}>('/workspace/:id/team',async(req,r)=>{
  const {actor,csrf}=await context(req),{id}=req.params;
  const d=actor&&uuid.test(id)&&await preview(db,actor.id,id);
  if(!actor||!d)return r.code(404).send();
  const m=await seat(db,actor.id);
  const ticket=hidden('proof',proof(actor.id,id,d,m));
  const stop=d.kind==='publish'?header(csrf,'withdraw')+ticket+'<button>撤回团队发布记录</button></form>':'';
  const info=!m?'未加入团队，无法发布。':d.published_revision_id?'请先撤回全站公开版。':!shareable(d)?'请补齐标题与正文，并移除网址、引用及证据链接。':'';
  const content=info?'<p>'+info+'</p><button disabled>团队内公开</button>':
   '<p>团队内公开 · 修订 '+d.working_revision_id.slice(0,8)+' · '+esc(m!.team_name)+' · 成员只会看到以下内容，不含附件、批注及原件。</p>'+display(d.content)+header(csrf,'publish')+ticket+
   '<label><input required type="checkbox" name="rights" value="1">我有权分享这些内容</label><label><input required type="checkbox" name="redacted" value="1">已检查脱敏与来源</label><button>确认团队发布</button></form>';
  return r.type('text/html').send(page('团队发布预览',`<section class="wb-paper team-space"><a href="/workspace/${id}">取消并返回</a>${stop}${content}</section>`,actor,csrf));
 });
 app.post<{Params:{id:string};Body:Fields}>('/workspace/:id/team',async(req,r)=>{
  const {actor,csrf,token}=await context(req),{id}=req.params,f=req.body;
  if(!actor||!equalHex(f?.csrf,csrf))return r.code(403).send();
  if(!uuid.test(id)||!exact(f,['proof','rights','redacted'])||!['publish','withdraw'].includes(f.action))return r.code(400).send();
  const status=await withIdentity(db,token,actor.id,async tx=>{
   const d=await preview(tx,actor.id,id,true);
   if(!d)return 404;
   const m=await seat(tx,actor.id);
   if(!equalHex(f.proof,proof(actor.id,id,d,m)))return 409;
   if(f.action==='publish'){
    if(!m||d.published_revision_id||!shareable(d)||f.rights!=='1'||f.redacted!=='1')return 403;
   }else if(d.kind!=='publish')return 409;
   await appendEvent(tx,f.action,actor.id,{asset:id,team:m?.team_id,membership:m?.id,revision:d.working_revision_id});
   await tx.query('UPDATE assets SET version=version+1 WHERE id=$1',[id]);
   return 303;
  });
  return status===303?r.redirect('/workspace/'+id,303):r.code(status??403).send('发布未生效，请刷新并重新预览。');
 });
}
