import {preference} from '../assets/chat-consent.js';
import {randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import {field,uuid,type Form} from '../assets/model.js';
import type {Profile} from '../identity/store.js';
import {equalHex} from '../identity/security.js';
import {fail} from './store.js';
import {decide,decisions,stale} from './relationship-decisions.js';
import {enqueue,exclusive,startWorker} from './relationship-queue.js';
import type {RelationshipAI} from './relationship-model.js';
import {owned,projection,scopes,type Context} from './relationship-source.js';

type Session=(req:FastifyRequest)=>Promise<{actor?:Profile|null;csrf:string}>;
const absent=()=>fail(404,'内容不存在或已不可访问。');
async function read(db:Db,ctx:Context,configured:boolean){
 const root=await owned(db,ctx);
 if(!root)return absent();
 const {owner,asset}=ctx;
 const [settings]=(await db.query<{enabled:boolean}>('SELECT enabled FROM relationship_settings WHERE owner_id=$1',[owner])).rows;
 const [job]=(await db.query<{state:string;scope:string}>(`SELECT state,scope FROM relationship_jobs WHERE owner_id=$1 AND asset_id=$2
  ORDER BY (state IN ('running','queued')) DESC,queued_at DESC LIMIT 1`,[owner,asset])).rows;
 const choices=await scopes(db,ctx,root);
 return {configured,enabled:settings?.enabled??false,status:job?.state??'idle',
  scope:choices.find(c=>c.value===job?.scope)?.value,scopes:choices,...await decisions(db,ctx)};
}

async function revoke(db:Db,{owner,asset}:Context,all:boolean){
 const args=all?[owner]:[owner,asset];
 const where=' WHERE owner_id=$1'+(all?'':' AND asset_id=$2');
 await db.query('DELETE FROM relationship_previews'+where,args);
 await db.query("UPDATE relationship_jobs SET state='cancelled',lease_until=NULL"+where+" AND state IN ('queued','running')",args);
 if(all){
  await db.query(`UPDATE relationship_jobs j SET state='cancelled' WHERE owner_id=$1 AND state='done'
   AND EXISTS (SELECT 1 FROM relationship_suggestions s WHERE s.owner_id=j.owner_id
    AND s.asset_id=j.asset_id AND s.scope=j.scope AND s.state='pending')`,args);
  await db.query("DELETE FROM relationship_suggestions WHERE owner_id=$1 AND state='pending'",args);
 }
}

async function write(db:Db,ctx:Context,form:Form,configured:boolean){
 const {owner,asset}=ctx;
 if(!await owned(db,ctx))return absent();
 const action=field(form,'action'),scope=field(form,'scope'),id=field(form,'id');
 if(configured&&(action==='enable'||action==='analyze'||action==='preview')){
  await db.query('SELECT id FROM users WHERE id=$1 FOR SHARE',[owner]);
  const policy=await preference(db,owner);
  if(policy.state!=='allowed'||policy.revision!==field(form,'revision')||owner!==field(form,'account'))
   return fail(403,'请在个人设置中核对 AI 授权。');
 }
 if(action==='enable'||action==='disable'){
  if(action==='enable'&&!configured)return fail(503,'外部分析暂不可用。');
  await db.query(`INSERT INTO relationship_settings(owner_id,enabled) VALUES($1,$2)
   ON CONFLICT(owner_id) DO UPDATE SET enabled=excluded.enabled`,[owner,action==='enable']);
  if(action==='disable')await revoke(db,ctx,true);
 }else if(action==='cancel'){
  await revoke(db,ctx,false);
 }else if(['ignore','confirm','review'].includes(action)){
  if(!uuid.test(id))return stale();
  await decide(db,ctx,id,action,field(form,'kind'));
 }else if(action==='preview'||action==='analyze'){
  if(!configured)return fail(503,'外部分析暂不可用。');
  if(action==='analyze'&&field(form,'authorize')!=='1')return fail(403,'请先确认本次发送范围。');
  const view=await projection(db,ctx,scope);
  if(!view)return action==='preview'?absent():stale();
  if(action==='preview'){
   if(!view.pairs.length)return {input:view.input};
   const token=randomUUID();
   await db.query(`INSERT INTO relationship_previews(owner_id,asset_id,scope,token,fingerprint,expires)
    VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes') ON CONFLICT(owner_id,asset_id,scope)
    DO UPDATE SET token=excluded.token,fingerprint=excluded.fingerprint,expires=excluded.expires`,
   [owner,asset,scope,token,view.hash]);
   return {token,input:view.input};
  }
  const token=field(form,'token');
  if(!uuid.test(token)||!view.pairs.length)return stale();
  const grant=await db.query(`DELETE FROM relationship_previews WHERE owner_id=$1 AND asset_id=$2 AND scope=$3
   AND token=$4 AND fingerprint=$5 AND expires>clock_timestamp() RETURNING token`,[owner,asset,scope,token,view.hash]);
  if(!grant.rows.length)return stale();
  await enqueue(db,ctx,scope,{...view,automatic:false});
 }else return fail(400,'操作无效。');
 return {ok:true};
}

export function relationshipRoutes(app:FastifyInstance,db:Db,session:Session,origins:ReadonlySet<string>,options?:RelationshipAI){
 if(options&&options.intervalMs!==0)app.addHook('onClose',startWorker(db,options,origins));
 app.route({method:['GET','POST'],url:'/workspace/:id/relationship-ai',async handler(req,p){
  const {actor,csrf}=await session(req);
  const form=(req.body??{}) as Form;
  if(!actor||req.method==='POST'&&!equalHex(field(form,'csrf'),csrf))return p.code(403).send();
  const {id:asset}=req.params as {id:string};
  if(!uuid.test(asset))return p.code(404).send();
  const ctx={asset,owner:actor.id,origins};
  try{
   return req.method==='POST'?await exclusive(db,tx=>write(tx,ctx,form,!!options)):await read(db,ctx,!!options);
  }catch(e){
   const err=e as {knowledge?:boolean;statusCode:number;message:string};
   if(!err.knowledge)throw e;
   return p.code(err.statusCode).send({error:err.message});
  }
 }});
}
