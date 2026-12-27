import {preference} from '../assets/chat-consent.js';
import {businessAvailable} from '../db.js';
import {randomUUID} from 'node:crypto';
import type {Db} from '../db.js';
import type {Content} from '../assets/model.js';
import {proposals,type RelationshipAI} from './relationship-model.js';
import {fingerprint,material,projection,type Context} from './relationship-source.js';

// Serialize only short DB phases. A model request holds neither a connection
// nor an advisory lock; revocation is always possible while it is running.
export const exclusive=<T>(db:Db,fn:(tx:Db)=>Promise<T>)=>db.serialized?db.serialized('relationship-ai',fn):fn(db);
type Submission={revision:string;hash:string}&({automatic:true}|{automatic:false;resultHash:string});
export async function enqueue(db:Db,{owner,asset}:Context,scope:string,submission:Submission){
 const {revision,hash,automatic}=submission;
 await db.query(`INSERT INTO relationship_jobs AS j(owner_id,asset_id,scope,id,revision,fingerprint,automatic,state)
 VALUES($1,$2,$3,$4,$5,$6,$7,'queued') ON CONFLICT(owner_id,asset_id,scope) DO UPDATE SET
 id=excluded.id,revision=excluded.revision,fingerprint=excluded.fingerprint,automatic=excluded.automatic,
 state='queued',queued_at=now(),lease_until=NULL
 WHERE j.state IN ('cancelled','failed','skipped')
 OR (j.revision<>excluded.revision AND (excluded.automatic OR j.state<>'done'))
 OR (j.state='done' AND NOT excluded.automatic AND j.fingerprint<>$8)`,
 [owner,asset,scope,randomUUID(),revision,hash,automatic,automatic?null:submission.resultHash]);
}

export async function published(db:Db,ctx:Context,previous?:string|null){
 const {owner,asset}=ctx;
 await exclusive(db,async tx=>{
  const [row]=(await tx.query<{revision:string;content:Content;prior:Content|null;enabled:boolean}>(`
   SELECT r.id revision,r.content,p.content prior,s.enabled FROM assets a
   LEFT JOIN relationship_settings s ON s.owner_id=a.owner_id
   JOIN asset_revisions r ON r.id=a.published_revision_id AND r.asset_id=a.id
   LEFT JOIN asset_revisions p ON p.id=$3 AND p.asset_id=a.id
   WHERE a.owner_id=$1 AND a.id=$2 AND a.deleted_at IS NULL AND a.hidden_at IS NULL
   AND (s.enabled OR EXISTS (SELECT 1 FROM relationship_suggestions WHERE asset_id=a.id AND state='pending'))`,[owner,asset,previous??null])).rows;
  if(!row)return;
  const hash=material(row.content);
  if(row.prior&&material(row.prior)===hash){
   await tx.query(`UPDATE relationship_suggestions SET revision=$3 WHERE owner_id=$1 AND asset_id=$2 AND
    scope='public' AND state='pending' AND revision=$4`,[owner,asset,row.revision,previous]);
   await tx.query(`UPDATE relationship_jobs SET revision=$3 WHERE owner_id=$1 AND asset_id=$2 AND automatic AND state IN ('queued','running') AND fingerprint=$4`,
    [owner,asset,row.revision,hash]);
   return;
  }
  if(row.enabled&&await authorized(tx,owner))await enqueue(tx,ctx,'public',{revision:row.revision,hash,automatic:true});
 });
}

async function authorized(db:Db,owner:string){
 const user=await db.query('SELECT id FROM users WHERE id=$1 AND disabled_at IS NULL FOR SHARE',[owner]);
 return !!user.rows.length&&(await preference(db,owner)).state==='allowed';
}

type Job=Context&{id:string;scope:string;revision:string;automatic:boolean;fingerprint:string};
async function claim(db:Db){
 await db.query("UPDATE relationship_jobs SET state='failed',lease_until=NULL WHERE state='running' AND lease_until<=now()");
 return (await db.query<Job>(`UPDATE relationship_jobs SET state='running',lease_until=now()+interval '90 seconds'
  WHERE id=(SELECT id FROM relationship_jobs WHERE state='queued' ORDER BY queued_at,id LIMIT 1)
  AND NOT EXISTS (SELECT 1 FROM relationship_jobs WHERE state='running')
  RETURNING id,owner_id AS owner,asset_id AS asset,scope,revision,automatic,fingerprint`)).rows[0];
}
async function current(db:Db,job:Job){
 const view=await projection(db,job,job.scope);
 if(!view)return;
 if(job.automatic?view.materialHash!==job.fingerprint:view.revision!==job.revision||view.hash!==job.fingerprint)return;
 const check=await db.query(`SELECT j.id FROM relationship_jobs j LEFT JOIN relationship_settings s ON s.owner_id=j.owner_id
  WHERE j.id=$1 AND j.state='running' AND j.lease_until>clock_timestamp() AND (NOT automatic OR s.enabled)`,[job.id]);
 if(check.rows.length)return view;
}
const finish=(db:Db,job:Job,state:string)=>db.query(
 "UPDATE relationship_jobs SET state=$2,lease_until=NULL WHERE id=$1 AND state='running'",[job.id,state]);

async function request(options:RelationshipAI,input:Parameters<RelationshipAI['transport']>[0],shutdown?:AbortSignal){
 const controller=new AbortController();
 const signal=shutdown?AbortSignal.any([controller.signal,shutdown]):controller.signal;
 const timeout=setTimeout(()=>controller.abort(),Math.max(1,Math.min(options.timeoutMs??30000,75000)));
 signal.throwIfAborted();
 try{
  return proposals(await Promise.race([
   new Promise<never>((_,reject)=>signal.addEventListener('abort',()=>reject(Error()),{once:true})),
   options.transport(input,signal)
  ]));
 }finally{clearTimeout(timeout);}
}

export async function processRelationshipJob(db:Db,options:RelationshipAI,origins?:ReadonlySet<string>,shutdown?:AbortSignal){
 const job=await exclusive(db,claim);
 if(!job)return;
 job.origins=origins;
 try{
  // Dispatch while holding the same user lock as revocation. Commit before
  // awaiting the remote response so settings remain responsive.
  const started=await exclusive(db,async tx=>{
   const view=await authorized(tx,job.owner)?await current(tx,job):undefined;
   if(!view||!view.pairs.length){
    await finish(tx,job,view?'skipped':'cancelled');
    return;
   }
   const pending=request(options,view.input,shutdown);
   void pending.catch(()=>{});
   return {view,pending};
  });
  if(!started)return;
  const {view,pending}=started;
  const output=await pending;
  await exclusive(db,async tx=>{
   const fresh=await authorized(tx,job.owner)?await current(tx,job):undefined;
   if(!fresh||fresh.resultHash!==view.resultHash)return finish(tx,job,'cancelled');
   const seen=new Set<number>();
   for(const p of output){
    // Validate the exact quote that was sent, not a reformatted equivalent.
    const pair=view.pairs[p.candidate-1];
    if(!pair||pair.kind!==p.kind||pair.evidence!==p.evidence||seen.has(p.candidate))continue;
    const {target}=pair;
    await tx.query(`INSERT INTO relationship_suggestions AS s
     (id,owner_id,asset_id,target,scope,revision,target_revision,kind,fingerprint,state)
     VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending')
     ON CONFLICT(owner_id,asset_id,target,kind,fingerprint) DO UPDATE
     SET id=excluded.id,revision=excluded.revision,target_revision=excluded.target_revision,scope=excluded.scope
     WHERE s.state='pending' AND (s.revision<>excluded.revision OR s.target_revision<>excluded.target_revision)`,
    [randomUUID(),job.owner,job.asset,target.id,job.scope,fresh.revision,target.revision,p.kind,fingerprint(p.evidence)]);
    seen.add(p.candidate);
    if(seen.size===3)break;
   }
   await tx.query("UPDATE relationship_jobs SET fingerprint=$2,revision=$3 WHERE id=$1",[job.id,fresh.resultHash,fresh.revision]);
   return finish(tx,job,'done');
  });
 }catch{await finish(db,job,'failed');}
}

export function startWorker(db:Db,options:RelationshipAI,origins:ReadonlySet<string>){
 const shutdown=new AbortController();
 let active:Promise<unknown>|undefined;
 const timer=setInterval(()=>{
  if(active)return;
  active=businessAvailable(db).then(ok=>ok&&!shutdown.signal.aborted?processRelationshipJob(db,options,origins,shutdown.signal):undefined)
   .catch(()=>process.stderr.write('Relationship worker failed.\n')).finally(()=>{active=undefined;});
 },options.intervalMs??3000);
 timer.unref();
 return async()=>{clearInterval(timer);shutdown.abort();await active;};
}
