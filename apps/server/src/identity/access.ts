import type { Db } from '../db.js';
import { identityStore } from './store.js';

// All paths that can remove an active administrator use the same transaction
// lock. Re-read the session *after* acquiring it, on that connection.
export async function withIdentity<T>(db:Db,token:string,id:string,work:(tx:Db,role:string)=>Promise<T>){
  if(!db.serialized)throw new Error('Identity changes require a transaction');
  return db.serialized('identity:active-admins',async tx=>{
    const actor=await identityStore(tx).actor(token);
    if(!actor || actor.id!==id)return undefined;
    return work(tx,actor.role);
  });
}

export async function anotherAdmin(tx:Db,id:string){
  return !!(await tx.query("SELECT 1 FROM users WHERE role='admin' AND disabled_at IS NULL AND id<>$1 LIMIT 1",[id])).rows.length;
}

export async function revokeAssistant(tx:Db,id:string){
  await tx.query("DELETE FROM assistant_requests WHERE owner_id=$1 AND op='consent'",[id]);
  await tx.query(`UPDATE document_drafts SET content=content-'grant',seq=DEFAULT
    WHERE owner_id=$1 AND kind='capture_chat' AND base_version=-1 AND content ? 'grant'`,[id]);
}
