import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance,FastifyRequest,FastifyReply } from 'fastify';
import type { Db } from '../db.js';
import { field,uuid } from '../assets/model.js';
import { anotherAdmin,revokeAssistant,withIdentity } from './access.js';
import { digest,equalHex,sessionToken } from './security.js';
import { page,esc } from './views.js';
import type { Profile } from './store.js';

type Session={actor?:Profile;csrf:string};
type Fields=Record<string,unknown>;
type Row=Pick<Profile,'id'|'nickname'|'user_code'|'role'>&{
  created_at:Date;disabled:boolean;restorable:boolean;last_event:string|null;total?:number;
};
const validReason=(v:string)=>v.length>0&&v.length<=80&&!/[\p{Cc}]|ads_|rec_|bearer\s|password|密码|令牌|[0-9a-f]{32}/iu.test(v);
const columns=`u.id,u.nickname,u.user_code,u.role,u.created_at,u.disabled_at IS NOT NULL AS disabled,
  e.id AS last_event,EXISTS(SELECT 1 FROM user_admin_suspensions s WHERE s.user_id=u.id
    AND s.disabled_at=u.disabled_at AND s.event_id=e.id AND e.action='disable' AND e.resulting_role=u.role) AS restorable`;
const source=`users u LEFT JOIN LATERAL (SELECT id,action,resulting_role FROM user_admin_events
  WHERE target_id=u.id ORDER BY created_at DESC,id DESC LIMIT 1) e ON true`;
function present({last_event,total,...user}:Row){
  return {...user,version:digest(JSON.stringify([user.id,user.role,user.disabled,user.restorable,last_event]))};
}
async function target(tx:Db,id:string){
  return (await tx.query<Row>(`SELECT ${columns} FROM ${source} WHERE u.id=$1 FOR UPDATE OF u`,[id])).rows[0];
}
async function change(db:Db,token:string,actor:string,id:string,action:string,version:string,reason:string){
  return withIdentity(db,token,actor,async(tx,role)=>{
    if(role!=='admin'||actor===id)return;
    const before=await target(tx,id);
    if(!before||!equalHex(version,present(before).version))return false;
    if(before.disabled ? action!=='restore'||!before.restorable :
      action!=='disable'&&action!==(before.role==='member'?'promote':'demote'))return false;
    if(before.role==='admin'&&action!=='restore'&&!await anotherAdmin(tx,id))return false;
    const next=action==='promote'?'admin':action==='demote'?'member':before.role;
    const event=randomUUID();
    await tx.query(`INSERT INTO user_admin_events(id,actor_id,target_id,action,reason,previous_role,resulting_role)
      VALUES($1,$2,$3,$4,$5,$6,$7)`,[event,actor,id,action,reason,before.role,next]);
    await tx.query(`UPDATE users SET role=$2,disabled_at=CASE WHEN $3 THEN clock_timestamp() ELSE NULL END WHERE id=$1`,[id,next,action==='disable']);
    await tx.query('DELETE FROM user_admin_suspensions WHERE user_id=$1',[id]);
    if(action==='disable')await tx.query(`INSERT INTO user_admin_suspensions(user_id,event_id,disabled_at)
      SELECT id,$2,disabled_at FROM users WHERE id=$1`,[id,event]);
    await tx.query('DELETE FROM sessions WHERE user_id=$1',[id]);
    await tx.query('UPDATE machine_tokens SET revoked_at=now() WHERE user_id=$1 AND revoked_at IS NULL',[id]);
    await revokeAssistant(tx,id);
    return present(await target(tx,id));
  });
}

const root='/admin/users';
const size=25;
export function userAdminRoutes(db:Db,app:FastifyInstance,context:(req:FastifyRequest)=>Promise<Session>){
  async function authorized(req:FastifyRequest,r:FastifyReply){
    r.header('Cache-Control','private, no-store');
    const {actor,csrf}=await context(req);
    if(actor?.role==='admin')return {actor,csrf};
    r.code(actor?403:401).send();
  }
  for(const ext of ['css','mjs']){
    app.get(root+'/admin.'+ext,async(req,r)=>{
      if(!await authorized(req,r))return;
      return r.type(ext==='css'?'text/css':'text/javascript').send(await readFile(new URL('../../../web/user-admin.'+ext,import.meta.url)));
    });
  }
  app.get(root,async(req,r)=>{
    const s=await authorized(req,r);if(!s)return;
    r.header('Content-Security-Policy',"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    return r.type('text/html').send(page('用户管理',`
      <section id="user-admin" data-owner="${s.actor.id}" data-csrf="${esc(s.csrf)}">
        <div class="ua-bar"><span id="ua-count"></span><button class="secondary" id="ua-history">变更记录</button></div>
        <form id="ua-filter" role="search">
          <input type="search" name="q" maxlength="80" placeholder="搜昵称或用户名" aria-label="搜昵称或用户名">
          <select aria-label="角色" name="role"><option value="">全部角色</option><option value="member">普通用户</option><option value="admin">管理员</option></select>
          <select aria-label="状态" name="status"><option value="">全部状态</option><option value="active">正常</option><option value="disabled">已停用</option></select>
          <button class="secondary" type="reset">清除筛选</button>
        </form>
        <p id="ua-note" role="status"></p>
        <div class="ua-row ua-labels"><span>用户</span><span>角色</span><span>状态</span><span>注册时间</span><span>操作</span></div>
        <div id="ua-list"></div><div id="ua-tail" role="status"></div>
        <dialog id="ua-panel" aria-labelledby="ua-title"></dialog>
      </section>`,s.actor,s.csrf,'<link rel="stylesheet" href="/admin/users/admin.css"><script type="module" src="/admin/users/admin.mjs"></script>'));
  });
  app.get(root+'/session',async(req,r)=>{
    const s=await authorized(req,r);if(s)return {owner:s.actor.id,csrf:s.csrf};
  });
  app.get(root+'/list',async(req,r)=>{
    const s=await authorized(req,r);if(!s)return;
    const f=req.query as Fields;
    const q=field(f,'q').replace(/^@/,''),role=field(f,'role'),status=field(f,'status'),cursor=field(f,'cursor');
    if(Object.values(f).some(v=>typeof v!=='string')||q.length>80||!['','admin','member'].includes(role)
      ||!['','disabled','active'].includes(status)||cursor&&!uuid.test(cursor))return r.code(400).send();
    const {rows}=await db.query<Row>(`SELECT ${columns},count(*) OVER()::int AS total FROM ${source}
      WHERE ($1='' OR strpos(lower(u.nickname),lower($1))>0 OR strpos(lower(u.user_code),lower($1))>0)
      AND ($2='' OR u.role=$2) AND ($3='' OR (u.disabled_at IS NULL)=($3='active'))
      AND ($4::uuid IS NULL OR (u.created_at,u.id)<(SELECT created_at,id FROM users WHERE id=$4))
      ORDER BY u.created_at DESC,u.id DESC LIMIT ${size+1}`,[q,role,status,cursor||null]);
    return {owner:s.actor.id,items:rows.slice(0,size).map(present),total:cursor?undefined:rows[0]?.total??0,
      cursor:rows.length>size?rows[size-1].id:null};
  });
  app.get(root+'/history',async(req,r)=>{
    const s=await authorized(req,r);if(!s)return;
    const f=req.query as Fields,id=field(f,'id'),cursor=field(f,'cursor');
    if(Object.values(f).some(v=>typeof v!=='string')||id&&!uuid.test(id)||cursor&&!uuid.test(cursor))return r.code(400).send();
    const {rows}=await db.query<{id:string}>(`SELECT e.id,e.created_at,e.action,e.reason,e.previous_role,e.resulting_role,
      a.nickname AS actor,a.user_code AS actor_code,a.id AS actor_id,t.nickname AS target,t.user_code AS target_code,t.id AS target_id
      FROM user_admin_events e JOIN users a ON a.id=e.actor_id JOIN users t ON t.id=e.target_id
      WHERE ($1::uuid IS NULL OR e.target_id=$1)
      AND ($2::uuid IS NULL OR (e.created_at,e.id)<(SELECT created_at,id FROM user_admin_events WHERE id=$2))
      ORDER BY e.created_at DESC,e.id DESC LIMIT ${size+1}`,[id||null,cursor||null]);
    return {owner:s.actor.id,items:rows.slice(0,size),cursor:rows.length>size?rows[size-1].id:null};
  });
  app.post(root,async(req,r)=>{
    const s=await authorized(req,r);if(!s)return;
    const f=(req.body??{}) as Fields,id=field(f,'id'),action=field(f,'action'),reason=field(f,'reason');
    if(!equalHex(field(f,'csrf'),s.csrf)||id===s.actor.id)return r.code(403).send();
    if(!uuid.test(id)||!['promote','demote','disable','restore'].includes(action)||field(f,'confirm')!=='1'
      ||!validReason(reason)||!field(f,'version'))return r.code(400).send();
    const user=await change(db,sessionToken(req.headers.cookie),s.actor.id,id,action,field(f,'version'),reason);
    if(!user)return r.code(user===false?409:403).send();
    return {owner:s.actor.id,user};
  });
}
