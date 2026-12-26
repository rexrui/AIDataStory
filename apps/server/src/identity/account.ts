import {removeSeat} from '../assets/team-access.js';
import { revokeAssistant,withIdentity } from './access.js';
import { sessionToken } from './security.js';
import type { FastifyInstance,FastifyReply,FastifyRequest } from 'fastify';
import type { Db } from '../db.js';
import { checkPassword,digest,equalHex,hashPassword,randomToken,setSessionCookie } from './security.js';
import { esc,page } from './views.js';
import type { Profile } from './store.js';

type Session={actor?:Profile;csrf:string};
type Fields=Record<string,unknown>;
const field=(f:Fields,k:string)=>typeof f[k]==='string'?f[k]:'';
const token=(v:string)=>`<input type="hidden" name="csrf" value="${esc(v)}">`;
export function accountRoutes(db:Db,app:FastifyInstance,context:(req:FastifyRequest)=>Promise<Session>,secure:boolean,reserveAuth:(ip:string)=>null|(()=>void)){
 const send=(reply:FastifyReply,title:string,body:string,s:Session={csrf:''},status=200)=>reply.code(status).type('text/html').send(page(title,body,s.actor,s.csrf));
 const recoverForm=`<p>使用在账号安全页保存的恢复码。恢复成功后旧会话和 CLI 凭证将失效。</p><form method="post" class="fields wb-paper wb-editor"><label>邮箱 <input name="email" type="email" autocomplete="username" required></label><label>恢复码 <input name="code" autocomplete="off" required></label><label>新密码 <input name="password" type="password" autocomplete="new-password" required></label><button class="primary">设置新密码</button></form>`;
 app.get('/recover',async(_req,r)=>send(r,'恢复账号',recoverForm));
 app.post('/recover',async(req,r)=>{
  const f=(req.body??{}) as Fields,email=field(f,'email').trim().toLowerCase(),code=field(f,'code').trim(),password=field(f,'password');
  const invalid=()=>send(r,'恢复账号','<p role="alert">邮箱或恢复码不正确，或恢复码已使用。</p>'+recoverForm,undefined,400);
  if(!/^rec_[a-f0-9]{64}$/.test(code)||!email||email.length>254||!password)return invalid();
  const release=reserveAuth(req.ip);if(!release)return r.code(429).send();
  try{
  const hash=digest(code);
  if(!(await db.query('SELECT 1 FROM account_recovery c JOIN users u ON u.id=c.user_id WHERE c.code_hash=$1 AND u.email=$2 AND u.disabled_at IS NULL',[hash,email])).rows.length)return invalid();
  const result=await db.query(`WITH used AS (DELETE FROM account_recovery c USING users u WHERE c.user_id=u.id AND c.code_hash=$1 AND u.email=$2 AND u.disabled_at IS NULL RETURNING c.user_id),
   updated AS (UPDATE users u SET password_hash=$3 FROM used WHERE u.id=used.user_id RETURNING u.id),
   sessions_gone AS (DELETE FROM sessions WHERE user_id IN (SELECT id FROM updated)),
   tokens_gone AS (UPDATE machine_tokens SET revoked_at=now() WHERE user_id IN (SELECT id FROM updated) AND revoked_at IS NULL)
   SELECT id FROM updated`,[hash,email,await hashPassword(password)]);
  return result.rows.length?r.header('set-cookie',setSessionCookie('',secure)).redirect('/login',303):invalid();
  }finally{release();}
 });
 app.get('/settings/security',async(req,r)=>{
  const s=await context(req);if(!s.actor)return r.redirect('/login');
  return send(r,'账号安全',`<p>生成一次性恢复码并离线保存。重新生成会使旧恢复码失效。</p>
  <form class="wb-paper wb-editor fields" method="post">${token(s.csrf)}<label>当前密码 <input type="password" name="password" autocomplete="current-password" required></label><button class="primary" name="action" value="recovery">生成恢复码</button></form>
  ${s.actor.role==='admin'?'':`<details><summary>删除账号</summary><p>删除后立即停用登录、撤销凭证并下架个人资产；无法自行恢复。</p><form class="wb-paper wb-editor fields" method="post">${token(s.csrf)}<label>当前密码 <input type="password" name="password" autocomplete="current-password" required></label><label class="choice"><input type="checkbox" name="confirm" value="1" required>确认删除账号并下架资产</label><button class="secondary" name="action" value="delete">删除账号</button></form></details>`}`,s);
 });
 app.post('/settings/security',async(req,r)=>{
  const s=await context(req),f=(req.body??{}) as Fields,action=field(f,'action'),password=field(f,'password');
  if(!s.actor||!equalHex(field(f,'csrf'),s.csrf))return r.code(403).send();
  if(!password||!['recovery','delete'].includes(action)||action==='delete'&&field(f,'confirm')!=='1')return r.code(400).send();
  const release=reserveAuth(req.ip);if(!release)return r.code(429).send();
  try{
  const {id}=s.actor;
  const row=(await db.query<{password_hash:string}>('SELECT password_hash FROM users WHERE id=$1 AND disabled_at IS NULL',[id])).rows[0];
  if(!row||!await checkPassword(password,row.password_hash))return send(r,'密码不正确','<a href="/settings/security">返回账号安全</a>',s,403);
  if(action==='recovery'){
   const raw='rec_'+randomToken();
   await db.query('INSERT INTO account_recovery(user_id,code_hash) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET code_hash=excluded.code_hash,issued_at=now()',[id,digest(raw)]);
   return send(r,'恢复码已生成',`<p>本页只显示一次，请离线保存。</p><pre>${raw}</pre><a href="/settings/security">返回账号安全</a>`,s);
  }
  const deleted=await withIdentity(db,sessionToken(req.headers.cookie),id,async(tx,role)=>{
   if(role==='admin')return false;
   await removeSeat(tx,id,id);
   const result=await tx.query(`WITH disabled AS (UPDATE users SET disabled_at=now(),nickname='已删除账号',bio='',interests='{}' WHERE id=$1 AND role='member' AND disabled_at IS NULL RETURNING id),
   hidden AS (UPDATE assets SET deleted_at=now(),published_revision_id=NULL,published_topic_id=NULL,version=version+1 WHERE owner_id IN (SELECT id FROM disabled) AND deleted_at IS NULL),
   sessions_gone AS (DELETE FROM sessions WHERE user_id IN (SELECT id FROM disabled)),
   tokens_gone AS (UPDATE machine_tokens SET revoked_at=now() WHERE user_id IN (SELECT id FROM disabled) AND revoked_at IS NULL),
   recovery_gone AS (DELETE FROM account_recovery WHERE user_id IN (SELECT id FROM disabled)),
   comments_gone AS (DELETE FROM comments WHERE user_id IN (SELECT id FROM disabled))
   SELECT id FROM disabled`,[id]);
   if(!result.rows.length)return undefined;
   await revokeAssistant(tx,id);
   return true;
  });
  if(deleted===false)return send(r,'无法注销','<p role="alert">站主账号不可注销。</p>',s,409);
  if(!deleted)return r.code(403).send();
  return r.header('set-cookie',setSessionCookie('',secure)).redirect('/discover',303);
  }finally{release();}
 });
}
