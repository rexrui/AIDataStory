import {randomUUID} from 'node:crypto';
import type {Db} from '../db.js';
import {revokeAssistant} from '../identity/access.js';
import {digest,sessionToken} from '../identity/security.js';

// This key is outside the v4 one-shot permit space. Suspension and account
// removal already invalidate all consent rows, including this preference.
const key='00000000-0000-0000-0000-000000000000';
export async function preference(db:Db,account:string){
 const row=(await db.query<{digest:string;result:{allowed:boolean}}>(`SELECT digest,result FROM assistant_requests
   WHERE owner_id=$1 AND op='consent' AND request_id=$2 AND chat_id=$2 AND expires_at='infinity'`,[account,key])).rows[0];
 return {account,state:!row?'unset':row.result?.allowed===true?'allowed':'denied',revision:row?.digest??'0'};
}

export async function choose(db:Db,account:string,enabled:boolean){
 await revokeAssistant(db,account);
 const revision=randomUUID();
 await db.query(`INSERT INTO assistant_requests(owner_id,op,request_id,chat_id,digest,result,expires_at)
   VALUES($1,'consent',$2,$2,$3,$4,'infinity')`,[account,key,revision,JSON.stringify({allowed:enabled})]);
 return {account,state:enabled?'allowed':'denied',revision};
}

export async function active(db:Db,owner:string,cookie:string|undefined){
 return !!(await db.query('SELECT id FROM users WHERE id=$1 AND disabled_at IS NULL FOR UPDATE',[owner])).rows.length&&
  !!(await db.query('SELECT user_id FROM sessions WHERE user_id=$1 AND token_hash=$2 AND expires_at>clock_timestamp() FOR SHARE',[owner,digest(sessionToken(cookie))])).rows.length;
}

// Start fetch under the same account lock as revocation. Only the promise
// wrapper crosses COMMIT, so slow remote responses never hold database locks.
export async function dispatch(db:Db,owner:string,cookie:string|undefined,revision:string,start:()=>Promise<Response>){
 if(!db.serialized)throw Error('Missing transaction');
 const result=await db.serialized('capture:'+owner,async conn=>{
   if(!await active(conn,owner,cookie))return;
   const policy=await preference(conn,owner);
   if(policy.state!=='allowed'||policy.revision!==revision)return;
   const pending=start();
   void pending.catch(()=>{});
   return {pending};
 });
 if(!result)return new Response(null,{status:403});
 return result.pending;
}

// Schema 022 rollback target only. Run before constructing the server, with
// the previous writers stopped. A failed transaction must prevent startup.
export async function prepareRollback(db:Db){
 if(!db.serialized)throw Error('Rollback preparation requires a transaction');
 await db.serialized('relationship-ai',async tx=>{
  const affected=`SELECT owner_id FROM assistant_requests
   WHERE op='consent' AND request_id=$1 AND chat_id=$1 AND expires_at='infinity'
   AND result->>'scope'='account-ai'`;
  await tx.query(`SELECT id FROM users WHERE id IN (${affected}) ORDER BY id FOR UPDATE`,[key]);
  // Snapshot the owners before removing their jobs and previews. Other
  // legacy preferences are paused by the server configuration, not rewritten.
  await tx.query(`UPDATE relationship_settings SET enabled=false WHERE enabled AND owner_id IN (
   ${affected} UNION SELECT owner_id FROM relationship_jobs WHERE state IN ('queued','running')
   UNION SELECT owner_id FROM relationship_previews)`,[key]);
  // A revocation or suspension can leave a job with no remaining consent row.
  await tx.query("UPDATE relationship_jobs SET state='cancelled',lease_until=NULL WHERE state IN ('queued','running')");
  await tx.query('DELETE FROM relationship_previews');
  await tx.query(`DELETE FROM assistant_requests WHERE op='consent' AND expires_at<>'infinity'
   AND owner_id IN (${affected})`,[key]);
  await tx.query(`UPDATE document_drafts SET content=content-'grant',seq=DEFAULT
   WHERE kind='capture_chat' AND base_version=-1 AND content ? 'grant' AND owner_id IN (${affected})`,[key]);
  // Remove the new scope once. Never convert a refusal to an unset preference.
  await tx.query(`UPDATE assistant_requests SET result='{"allowed":false}'::jsonb,digest=gen_random_uuid()::text
   WHERE op='consent' AND request_id=$1 AND chat_id=$1 AND expires_at='infinity'
   AND result->>'scope'='account-ai'`,[key]);
 });
}
