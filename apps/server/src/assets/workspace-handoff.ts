import {randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import {digest,equalHex,sessionToken} from '../identity/security.js';
import {active} from './chat-consent.js';
import {recheckSources} from './studio-sources.js';
import {draftFor} from './documents.js';
import {working} from './chat-intent.js';
import {readTarget} from './studio-storage.js';
import {savedProjection,stale,type Conversation} from './studio-state.js';
import type {Snapshot} from './studio-protocol.js';
import {uuid} from './model.js';

type Context=(r:FastifyRequest)=>Promise<{actor?:{id:string};csrf:string}>;
type Ticket={entry:string;key:string;docId:string;seq:number;proposal:string;target?:Snapshot};

// One active hand-off per live proposal. No second cache of draft text.
export function workspaceHandoff(app:FastifyInstance,db:Db,context:Context,sessions:Map<string,Conversation>){
 const tickets=new WeakMap<Conversation,Ticket>();
 function live(c:Conversation,req:FastifyRequest,owner:string,seq:unknown,proposal:string){
  return sessions.get(c.id)===c&&c.owner===owner&&c.session===digest(sessionToken(req.headers.cookie))&&
   c.seq===seq&&!!proposal&&c.proposal===proposal&&c.expires>Date.now()&&!c.run&&!c.pending&&!!c.draft;
 }
 async function verify(tx:Db,c:Conversation,req:FastifyRequest,owner:string,allowConflict=false){
  if(!await active(tx,owner,req.headers.cookie))throw stale();
  await recheckSources(tx,owner,c.sources);
  if(c.target&&allowConflict){
   const latest=await working(tx,owner,c.target.id);
   if(!latest)throw stale();
   // A concurrent recovery draft blocks this write, not access to the
   // submitter's own text. Never project the other tab's draft here.
   return latest.version!==c.target.version||!!await draftFor(tx,owner,c.target.id);
  }
  if(c.target)await readTarget(tx,owner,c.target.id,c.target.version);
 }
 app.post('/workspace/assistant/editor',{bodyLimit:4096},async(req,reply)=>{
  reply.header('Cache-Control','private, no-store');
  const {actor,csrf}=await context(req);
  const b=req.body as Record<string,string>;
  if(!actor||actor.id!==b?.account||typeof b.csrf!=='string'||!equalHex(b.csrf,csrf))return reply.code(403).send();
  const c=sessions.get(b.chatId);
  const valid=()=>c&&!c.busy&&live(c,req,actor.id,b.seq,b.proposalId);
  if(!c||!valid())return reply.code(409).send();
  try{await db.serialized!('capture:'+actor.id,tx=>verify(tx,c,req,actor.id));}
  catch{return reply.code(409).send();}
  if(!valid())return reply.code(409).send();
  if(c.saved&&c.target)return {path:'/workspace/'+c.target.id};
  const t:Ticket={entry:randomUUID(),key:randomUUID(),docId:c.target?.id??randomUUID(),target:c.target,seq:c.seq,proposal:c.proposal!};
  tickets.set(c,t);
  return {path:(c.target?'/workspace/'+c.target.id+'?':'/workspace/new?type='+c.draft!.type+'&')+'handoff='+t.entry};
 });
 return async(req:FastifyRequest,owner:string,key:unknown,id?:string)=>{
  if(typeof key!=='string'||!uuid.test(key))return;
  for(const c of sessions.values()){
   const t=tickets.get(c);
   const opening=req.method==='GET';
   if(!t||(opening?t.entry:t.key)!==key)continue;
   const valid=()=>tickets.get(c)===t&&live(c,req,owner,t.seq,t.proposal)&&!c.saved&&t.target===c.target&&id===c.target?.id;
   if(!valid()||c.busy)return;
   let conflict:boolean|undefined;
   try{conflict=await db.serialized!('capture:'+owner,tx=>verify(tx,c,req,owner,!opening));}
   catch{return;}
   if(!valid()||c.busy)return;
   return {key:t.key,conflict,
    consume(){
     if(t.entry!==key)return;
     t.entry=randomUUID();
     return t.entry;
    },
    docId:t.docId,version:t.target?.version,draft:c.draft!,valid,
    async commit(run:(save:(tx:Db)=>Promise<boolean>)=>Promise<boolean>,save:(tx:Db)=>Promise<boolean>){
     if(!valid()||c.busy)return false;
     c.busy=true;
     let projection:ReturnType<typeof savedProjection>|undefined;
     const proposal=randomUUID();
     try{
      const ok=await run(async tx=>{
       if(!valid())return false;
       if(await verify(tx,c,req,owner,true))return false;
       if(!await save(tx))return false;
       const saved=await readTarget(tx,owner,t.docId,(t.target?.version??0)+1);
       projection=savedProjection(c,saved);
       if(!valid())throw stale();
       return true;
      });
      if(!ok||!projection)return false;
      tickets.delete(c);
      Object.assign(c,projection);
      c.paused=false;c.saved=true;c.seq++;c.proposal=proposal;
      c.previous=c.undo=c.confirmation=c.origin=c.last=c.lastAdded=undefined;
      return true;
     }finally{c.busy=false;}
    }
   };
  }
 };
}
