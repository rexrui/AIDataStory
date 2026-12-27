import type { Db } from '../db.js';
import { identityStore } from './store.js';

// Re-read the session after acquiring the shared account change lock.
export async function withIdentity<T>(db:Db,token:string,id:string,work:(tx:Db,role:string)=>Promise<T>){
  if(!db.serialized)throw new Error('Identity changes require a transaction');
  return db.serialized('identity:active-admins',async tx=>{
    const actor=await identityStore(tx).actor(token);
    if(!actor || actor.id!==id)return undefined;
    return work(tx,actor.role);
  });
}

export async function revokeAssistant(tx:Db,id:string){
  // Queued work and preview tickets must not survive a change of consent epoch.
  await tx.query("UPDATE relationship_jobs SET state='cancelled',lease_until=NULL WHERE owner_id=$1 AND state IN ('queued','running')",[id]);
  await tx.query("DELETE FROM relationship_previews WHERE owner_id=$1",[id]);
  await tx.query("DELETE FROM assistant_requests WHERE owner_id=$1 AND op='consent'",[id]);
  await tx.query(`UPDATE document_drafts SET content=content-'grant',seq=DEFAULT
    WHERE owner_id=$1 AND kind='capture_chat' AND base_version=-1 AND content ? 'grant'`,[id]);
}
