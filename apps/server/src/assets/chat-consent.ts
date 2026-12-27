import {randomUUID} from 'node:crypto';
import type {Db} from '../db.js';
import {revokeAssistant} from '../identity/access.js';
import {digest,sessionToken} from '../identity/security.js';

// This key is outside the v4 one-shot permit space. Suspension and account
// removal already invalidate all consent rows, including this preference.
const key='00000000-0000-0000-0000-000000000000';
export async function preference(db:Db,account:string){
 const row=(await db.query<{digest:string;result:{allowed:boolean;scope?:string}}>(`SELECT digest,result FROM assistant_requests
   WHERE owner_id=$1 AND op='consent' AND request_id=$2 AND chat_id=$2 AND expires_at='infinity'`,[account,key])).rows[0];
 return {account,state:row?.result?.allowed===false?'denied':row?.result?.allowed===true&&row.result.scope==='account-ai'?'allowed':'unset',revision:row?.digest??'0'};
}

export async function choose(db:Db,account:string,enabled:boolean){
 // A legacy automatic setting is not permission under the expanded scope.
 const keepAutomatic=enabled&&(await preference(db,account)).state==='allowed';
 await revokeAssistant(db,account);
 if(!keepAutomatic)await db.query('UPDATE relationship_settings SET enabled=false WHERE owner_id=$1',[account]);
 const revision=randomUUID();
 await db.query(`INSERT INTO assistant_requests(owner_id,op,request_id,chat_id,digest,result,expires_at)
   VALUES($1,'consent',$2,$2,$3,$4,'infinity')`,[account,key,revision,JSON.stringify({allowed:enabled,scope:'account-ai'})]);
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
