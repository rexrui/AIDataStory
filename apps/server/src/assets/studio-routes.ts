import {rememberTurn,restoredTurns,interruption} from './studio-work.js';
import {randomUUID} from 'node:crypto';
import {PassThrough} from 'node:stream';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import {refusesRemote} from '../../../web/material-policy.mjs';
import type {Db} from '../db.js';
import {digest,equalHex,sessionToken} from '../identity/security.js';
import {active,preference} from './chat-consent.js';
import {field,Invalid,record,Redactions} from './extract-review.js';
import {StudioError} from './studio-protocol.js';
import {requestedType} from './studio-intent.js';
import {StudioTransfers,transferKeys,turnLimit} from './studio-transfer.js';
import {studioTurn} from './studio-turn.js';
import {DisplayedTitles,groupViews} from './studio-search.js';
import {recheckSources,searchReferences} from './studio-sources.js';
import {findTargets,readSavedTarget,readTarget} from './studio-storage.js';
import {confirm,conflictView,denied,editDraft,fromTarget,idOf,replaceDraft,restoreSaved,stale,view,type Conversation,type Run} from './studio-state.js';

type Context=(r:FastifyRequest)=>Promise<{actor?:{id:string};token:string;csrf:string}>;
const allowed={
 part:[...transferKeys,'index','data'],complete:transferKeys,abandon:['requestId'],
 open:[],close:[],state:['restore','seq','proposalId','requestId','remote','revision','transfer'],targets:['query','type'],references:['query'],local:[],stop:['requestId'],
 turn:['seq','requestId','groupId','text','inputs','remote','revision','imageAllowed','local','regenerate','type','target','create','removeSource'],
 edit:['seq','proposalId','values','revert'],parent:['seq','proposalId'],
 save:['seq','proposalId','requestId','confirmed','acceptDuplicate'],undo:['seq','proposalId','requestId','confirmed','acceptDuplicate']
};
function failure(error:unknown){
 if(error instanceof StudioError)return {status:error.status,error:error.message,duplicate:!!error.confirmation};
 if(error instanceof Invalid)return {status:400,error:error.message||'材料或字段无效。'};
 if(error instanceof Error&&['AbortError','TimeoutError'].includes(error.name))return {status:408,error:'生成已停止，保留上一版。'};
 return {status:503,error:'处理暂未完成，请稍后重试。'};
}
// A grant can disappear between selection and the final view. Remove
// dependent excerpts, suggestions and comparisons as one unit in that case.
function checkedListing(data:Record<string,unknown>,groups:Awaited<ReturnType<typeof groupViews>>){
 if(!data.groupId||!Array.isArray(data.matches))return;
 const current=groups.find(g=>g.groupId===data.groupId);
 if(!current)throw stale();
 const displayed=data.matches;
 const matches=displayed.map(m=>current.matches[m.n-1]);
 if(matches.some(m=>!m))throw stale();
 if(matches.some((m,i)=>m.unavailable&&!displayed[i].unavailable)){
  data.matches=matches;
  data.suggestions=[];
  data.message='所选来源已变更或不可用，请重新查找。';
 }
}
const expiry=()=>Date.now()+30*60_000;
// Never evict a live chat's cancellation to admit a replay. IDs are released
// with the chat on close/expiry. Saving uses its own durable receipt path.
const maxTurnIds=2048;
type TurnReceipt={
 id:string;seq:number;local:boolean;consent?:string;groupId?:string;
 targets:{id:string;version:number}[];
 references:{kind:'asset';assetId:string;version:number}[];
 result?:Record<string,unknown>;
};
export function studioRoutes(app:FastifyInstance,db:Db,context:Context){
 // One in-memory receipt per live conversation. Never keep a request body,
 // upload, raw stream or a second copy of the historical result groups.
 const receipts=new WeakMap<Conversation,TurnReceipt>();
 const grants=new WeakMap<Run,{remote:boolean;revision?:string}>();
 const transfers=new StudioTransfers();
 app.addHook('onResponse',async(req,reply)=>{
  if(req.method!=='POST')return;
  const route=req.routeOptions.url;
  if(route==='/logout'&&reply.statusCode===303)transfers.logout(digest(sessionToken(req.headers.cookie)));
  if(route==='/workspace/chats/consent'&&reply.statusCode===200){
   const account=record(req.body).account;
   if(typeof account==='string')transfers.revoke(account);
  }
 });
 const sessions=new Map<string,Conversation>(),rates=new Map<string,number[]>();
 const writes=new Map<Conversation,{signature:string;result:Promise<ReturnType<typeof view>&{receipt:{assetId:string;version:number}}>}>();
 let running=0,draining=false;
 const expire=()=>{
  transfers.expire();
  for(const [id,c] of sessions)if(c.expires<=Date.now()&&!c.busy){c.run?.controller.abort();sessions.delete(id);}
  for(const [key,items] of rates)if((items.at(-1)??0)<Date.now()-60000)rates.delete(key);
 };
 const timer=setInterval(expire,15000).unref();
 // onClose runs only after the HTTP streams finish. Cancel generation
 // before waiting for sockets, but keep sessions and pending commits alive.
 app.addHook('preClose',async()=>{
  draining=true;
  clearInterval(timer);transfers.clear();
  for(const c of sessions.values())c.run?.controller.abort();
 });
 app.addHook('onClose',async()=>{
  // A client may have disconnected during COMMIT.
  await Promise.allSettled([...writes.values()].map(w=>w.result));
  sessions.clear();
 });
 function rate(key:string,max:number){
  const now=Date.now(),items=(rates.get(key)??[]).filter(t=>t>now-60000);
  if(items.length>=max)throw new StudioError(429,'请求较多，请稍后再试。');
  rates.set(key,[...items,now]);
 }
 // Bound concurrent HTTP readers independently of the staged byte budget.
 let readers=0;
 for(const op of Object.keys(allowed) as (keyof typeof allowed)[]){
  const segmented=op==='part'||op==='complete';
  app.post('/workspace/assistant/studio/'+op,{
   bodyLimit:op==='turn'?turnLimit:256*1024,
   onRequest:async(_req,reply)=>{
    if(!segmented)return;
    if(readers>=16)return reply.code(429).send({error:'传输繁忙，请稍后再试。'});
    readers++;
    reply.raw.once('close',()=>{readers--;});
   }
  },async(req,reply)=>{
   reply.header('Cache-Control','private, no-store, no-transform');
   try{
    if(draining)throw new StudioError(503,'服务正在关闭。');
    const {actor,token,csrf}=await context(req);
    let b=record(req.body);
    if(!actor&&token)transfers.logout(digest(token));
    if(!actor||!token||!equalHex(field(b.csrf),csrf))throw denied();
    const owner=actor.id,session=digest(token);
    const keys=op==='local'?['chatId','csrf']:['protocol','account','csrf','chatId',...allowed[op]];
    if(op!=='local'&&(b.account!==owner||b.protocol!==3))throw denied();
    if(Object.keys(b).some(k=>!keys.includes(k)))throw new Invalid('不支持的字段。');
    if(op==='state'&&Object.hasOwn(b,'transfer')&&(b.transfer!==1||!Object.hasOwn(b,'requestId')))
     throw new Invalid('不支持的传输查询。');
    expire();
    if(op==='open'){
     rate('open:'+owner,24);
     if(sessions.size>=120)throw new StudioError(429,'会话较多，请稍后重试。');
     const c:Conversation={id:randomUUID(),seq:0,turnIds:new Set(),owner,session,expires:expiry(),sources:[],local:false,mask:new Redactions(),history:[]};
     sessions.set(c.id,c);
     return {...view(c),groups:[]};
    }
    if(op==='targets'||op==='references'){
     rate('search:'+owner,100);
     const query=field(b.query,240);
     return {items:op==='targets'?await findTargets(db,owner,query,requestedType('',b.type)):await searchReferences(db,owner,query)};
    }
    const c=sessions.get(idOf(b.chatId));
    if(!c||c.owner!==owner||c.session!==session)throw stale();
    c.expires=expiry();
    const checkPermission=async(remote:unknown,revision:unknown)=>{
     if(!remote&&revision===undefined)return;
     const policy=await preference(db,owner);
     if(policy.revision!==revision||remote&&(c.local||policy.state!=='allowed'))throw denied();
    };
    if(segmented){
     if(c.busy||c.run||c.projectionLimited||draining)throw stale();
     if(c.turnIds.size>=maxTurnIds)throw new StudioError(429,'请新建对话。');
     rate('transfer:'+owner,900);
     const received=await transfers.receive(c,b,op==='complete',allowed.turn,async initial=>{
      if(initial)rate('transfer-start:'+owner,30);
      if(op==='complete'){
       if(running>=4)throw new StudioError(429,'正在处理其他材料，请稍后重试。');
       rate('assembly:'+owner,45);
      }
      if(initial||op==='complete'){
       await recheckSources(db,owner,c.sources);
       if(c.target)await readTarget(db,owner,c.target.id,c.target.version);
      }
      await checkPermission(b.remote,b.revision);
     });
     if(received.ack)return received.ack;
     // Claim the same run slot as a direct turn. No await between checking
     // this lease, consuming it and installing the original request id.
     if(transfers.current(c)!==received.batch||sessions.get(c.id)!==c||c.busy||c.run)throw stale();
     b=received.body;
    }
    const turning=op==='turn'||op==='complete';
    // Accept a restriction even on a stale ancestor. It narrows the whole
    // lineage before any quota, version, parse or model step can fail.
    if(op==='local'||turning&&(b.local===true||typeof b.text==='string'&&refusesRemote(b.text)||
      Array.isArray(b.inputs)&&refusesRemote([b.text,...b.inputs.map(v=>v?.text)].filter(v=>typeof v==='string').join('\n')))){
     c.local=true;c.run?.controller.abort();
     if(op==='local'){transfers.expire();return {local:true};}
    }
    if(op==='abandon'||op==='stop'){
     const id=idOf(b.requestId);
     // Fence a late first packet too. No await here: either this invalidates
     // the pending lease or complete has already reserved the turn below.
     if(transfers.current(c)?.id===id)transfers.drop(c);
     else if(c.turnIds.size<maxTurnIds)c.turnIds.add(id);
     // Leaving an upload is not a stop. Acceptance may be unknown to the
     // browser, so keep any live run and its receipt intact and undisclosed.
     if(op==='abandon')return {released:true};
     if(receipts.get(c)?.id===id)receipts.delete(c);
     if(c.run?.id===id){c.run.controller.abort();c.run=undefined;}
     return {stopped:true,seq:c.seq};
    }
    const writing=op==='save'||op==='undo';
    const signature=writing?digest(JSON.stringify([op,...allowed[op].map(k=>[Object.hasOwn(b,k),b[k]])])):'';
    // Each response gets a fresh projection. In particular never replay
    // card metadata from an earlier or concurrent save receipt.
    const authorize=async(tx:Db,state:Conversation)=>{
     if(!await active(tx,owner,req.headers.cookie)||sessions.get(c.id)!==c)throw denied();
     await recheckSources(tx,owner,state.sources);
    };
    // A paused conversation exposes only a freshly authorized workspace link.
    // Never add document contents or sources to the unrelated turn.
    const parked=(s:Conversation)=>s.paused&&s.proposal&&s.draft&&!s.pending&&s.draftTurnId?
     {parkedPreview:{chatId:s.id,seq:s.seq,proposalId:s.proposal,turnId:s.draftTurnId,
      saved:!!s.saved,paused:true,sources:[],target:s.target&&{id:s.target.id,version:s.target.version},
      draft:{type:s.draft.type,values:{title:s.draft.values.title}}}}:{};
    const refresh=async(tx:Db,state:Conversation)=>{
     await authorize(tx,state);
     if(state.target)await readTarget(tx,owner,state.target.id,state.target.version);
     return groupViews(tx,owner,state.groups);
    };
    if(c.busy){
     const same=writes.get(c);
     if(!same||same.signature!==signature)throw stale();
     const result=await same.result;
     // A waiter may outlive the login, a source grant or the working version.
     const groups=await db.serialized!('capture:'+owner,async tx=>{
      const groups=await refresh(tx,c);
      await readTarget(tx,owner,result.receipt.assetId,result.receipt.version);
      return groups;
     });
     return {...result,groups};
    }
    if(op==='close'){c.run?.controller.abort();transfers.drop(c);sessions.delete(c.id);return {closed:true};}
    if(c.projectionLimited&&op!=='state')throw new StudioError(409,'请打开正式工作版继续编辑，或新建对话。');
    // Do not reserve c.busy while reading an upload's progress: the final
    // packet may arrive concurrently. Never turn a partial ACK into 'unseen'.
    if(op==='state'&&b.transfer===1&&b.seq===c.seq&&!Object.hasOwn(b,'restore')&&!Object.hasOwn(b,'proposalId')){
     const id=idOf(b.requestId);
     const batch=transfers.current(c);
     if(batch?.id===id||c.run?.id===id){
      // Legacy clients treat any completed:false as permission to retry.
      // A progress response requires both explicit capability and grant.
      const grant=batch??(c.run&&grants.get(c.run));
      if(!grant||grant.remote!==b.remote||grant.revision!==b.revision)throw stale();
      try{
       await checkPermission(b.remote,b.revision);
       await recheckSources(db,owner,c.sources);
       if(c.target)await readTarget(db,owner,c.target.id,c.target.version);
      }catch(error){
       if(batch&&transfers.current(c)===batch&&error instanceof StudioError)transfers.drop(c);
       throw error;
      }
      transfers.expire();
      if(sessions.get(c.id)!==c)throw stale();
      if(batch&&transfers.current(c)===batch)return {completed:false,uploading:true,next:batch.next};
      if(c.run?.id===id&&c.seq===b.seq)return {completed:false,running:true};
     }
    }
    if(c.run)throw stale();
    if(turning){
     // Authentication may have yielded across preClose.
     if(draining)throw new StudioError(503,'服务正在关闭。');
     if(b.seq!==c.seq)throw stale();
     const id=idOf(b.requestId);
     if(c.turnIds.has(id))throw new StudioError(409,'本次请求已接收或已停止，请重新发起。');
     if(c.turnIds.size>=maxTurnIds)throw new StudioError(429,'当前对话的请求已达上限，请新建对话。');
     if(running>=4)throw new StudioError(429,'正在处理其他材料，请稍后重试。');
     if(op==='turn'&&transfers.current(c))throw stale();
     rate('turn:'+owner,30);
     if(op==='complete')transfers.drop(c,false);
     // Reserve synchronously, before the first asynchronous read or dispatch.
     c.turnIds.add(id);
     receipts.delete(c);
     const seq=c.seq;
     const run:Run={id,controller:new AbortController()};
     if(typeof b.remote==='boolean'&&(b.revision===undefined||typeof b.revision==='string'&&b.revision.length<=64))
      grants.set(run,{remote:b.remote,revision:b.revision});
     c.run=run;running++;
     const started=performance.now();
     const elapsed=()=>Math.round(performance.now()-started);
     let stage='';
     const stream=new PassThrough();
     const writeEvent=(data:object)=>{
      if(!stream.destroyed&&!stream.writableEnded)stream.write(JSON.stringify(data)+'\n');
     };
     const live=()=>c.run===run&&!run.controller.signal.aborted;
     const emit=(data:object)=>{
      if(!live())return;
      if('stage' in data)stage=String(data.stage);
      if('event' in data&&(data.event==='phase'||data.event==='start'))writeEvent({...data,requestId:id,elapsedMs:elapsed()});
      else writeEvent(data);
     };
     const stop=()=>{if(c.run===run)run.controller.abort();};
     reply.raw.once('close',stop);
     const heartbeat=setInterval(()=>emit({event:'ping'}),10000).unref();
     emit({event:'start',requestId:run.id,seq:c.seq});
     // Stage the turn until its references have been rechecked. A stop
     // during that final read must not advance the conversation.
     const next={...c,parent:c.parent&&{...c.parent},origin:c.origin&&{...c.origin}};
     void studioTurn({db,conversation:next,run,body:b,cookie:req.headers.cookie,emit})
      .then(async data=>{
       run.controller.signal.throwIfAborted();
       const groups=next.groups?.length||next.paused&&next.proposal?await db.serialized!('capture:'+owner,tx=>refresh(tx,next)):[];
       run.controller.signal.throwIfAborted();
       if(!live()||sessions.get(c.id)!==c)throw stale();
       checkedListing(data,groups);
       if(next.search?.groupId&&next.search!==c.search)(next.displayed??=new DisplayedTitles()).remember(next.search);
       const result:Record<string,unknown>={...data};
       if(result.listing){
        const matches=Array.isArray(result.matches)?result.matches:[];
        const count=matches.filter(m=>!m.unavailable).length;
        result.workSummary=result.failed?'未完成查询，条件已保留，请重试。':
         !Array.isArray(result.matches)?'缺少可核对的原组或选项，请先查找资产。':
         matches.some(m=>m.unavailable)?'已按原编号复核，部分结果已不可用，请重新查找。':
         '按'+(next.search?.scope??'当前')+'范围和'+(next.lookupRetry?.mode==='follow'?'原组编号':'查询条件')+'核对，返回 '+count+' 项可见结果。'+
          (count?'可按原编号继续追问。':'请调整查找条件。');
       }
       const elapsedMs=elapsed();
       const turnId=rememberTurn(c,next,b,result,elapsedMs);
       delete result.fixedGreeting;
       Object.assign(c,next,{expires:c.expires});
       const done={event:'done',...result,...parked(next),turnId,elapsedMs,requestId:id};
       const targets=Array.isArray(result.targets)?result.targets.map(({id,version})=>({id,version})):[];
       receipts.set(c,{id,seq,local:c.local,consent:run.consent,targets,references:[],result:done,
        groupId:typeof result.groupId==='string'?result.groupId:undefined});
       emit({...done,groups});
      })
      .catch(error=>{
       const detail=failure(run.controller.signal.reason??error);
       // A socket closing is not a user stop. Only a known, interrupted
       // attempt can be offered for manual retry, after a fresh grant check.
       if(c.run===run&&c.seq===seq&&[408,502,503].includes(detail.status)){
        const references=Array.isArray(b.inputs)?b.inputs.flatMap(item=>
         typeof item?.assetId==='string'&&Number.isSafeInteger(item.version)?
          [{kind:'asset' as const,assetId:item.assetId,version:item.version}]:[]):[];
        const target=record(b.target);
        const targets=typeof target.id==='string'&&typeof target.version==='number'?[{id:target.id,version:target.version}]:[];
        receipts.set(c,{id,seq,local:c.local,consent:run.consent,targets,references,
         groupId:typeof b.groupId==='string'?b.groupId:undefined});
       }
       writeEvent({event:'error',...detail,requestId:id,elapsedMs:elapsed(),
        workSummary:interruption(stage,detail.status,run.controller.signal.aborted)});
      })
      .finally(()=>{
       if(c.run===run)c.run=undefined;
       running--;clearInterval(heartbeat);reply.raw.removeListener('close',stop);stream.end();
      });
     return reply.header('X-Accel-Buffering','no').type('application/x-ndjson; charset=utf-8').send(stream);
    }
    c.busy=true;
    try{
     if(writing){
      const write=async()=>{
       const result=await db.serialized!('capture:'+owner,async tx=>{
        await authorize(tx,c);
        return confirm(tx,c,b,op==='undo');
       });
       if(result.saved){
        c.saved=true;c.undo=c.target;c.target=result.saved;c.previous=undefined;c.confirmation=undefined;
        c.seq++;c.proposal=randomUUID();
        if(op==='undo')c.draft=fromTarget(c.target);
       }
       return {...view(c),receipt:result.receipt};
      };
      const result=write();
      writes.set(c,{signature,result});
      const saved=await result;
      const groups=c.groups?.length?await db.serialized!('capture:'+owner,tx=>refresh(tx,c)):[];
      return {...saved,groups};
     }
     // A lost terminal frame must not cause a second model dispatch or a
     // restore (which would rotate the proposal and advance the sequence).
     if(op==='state'&&(Object.hasOwn(b,'requestId')||Object.hasOwn(b,'remote')||Object.hasOwn(b,'revision'))){
      const id=idOf(b.requestId),last=receipts.get(c),local=c.local;
      const receipt=last?.id===id?last:undefined;
      if(c.projectionLimited||Object.hasOwn(b,'restore')||Object.hasOwn(b,'proposalId')||
         b.remote!==undefined&&typeof b.remote!=='boolean'||b.revision!==undefined&&typeof b.revision!=='string')throw stale();
      // An unknown ID is meaningful only at the current sequence. Reuse
      // that ID on manual retry so a delayed original cannot run twice.
      const unseen=()=>!transfers.current(c)&&!c.turnIds.has(id)&&c.turnIds.size<maxTurnIds&&c.seq===b.seq;
      if(receipt?b.seq!==receipt.seq||c.seq!==(receipt.result?.seq??receipt.seq)||local!==receipt.local:!unseen())throw stale();
      const groups=await db.serialized!('capture:'+owner,async tx=>{
       const current=await refresh(tx,c);
       if(receipt?.consent!==undefined||!receipt&&b.remote===true){
        const permission=await preference(tx,owner);
        if(local||permission.state!=='allowed'||permission.revision!==(receipt?.consent??b.revision))throw denied();
       }
       if(!receipt)return current;
       await recheckSources(tx,owner,receipt.references);
       for(const target of receipt.targets)await readTarget(tx,owner,target.id,target.version);
       if(receipt.groupId){
        const group=current.find(g=>g.groupId===receipt.groupId);
        if(!group||group.matches.some(m=>m.unavailable))throw stale();
       }
       return current;
      });
      // Restriction, close and stop can race the final database read.
      if(sessions.get(c.id)!==c||receipts.get(c)!==last||c.local!==local||!receipt&&!unseen())throw stale();
      if(!receipt)return {completed:false,notReceived:true};
      return receipt.result?{completed:true,result:{...receipt.result,groups}}:{completed:false};
     }
     // A generic 409 is not authority to reveal a working version. Require
     // the exact live editor proposal and independently recheck every grant.
     if(op==='state'&&(Object.hasOwn(b,'seq')||Object.hasOwn(b,'proposalId'))){
      const target=c.target;
      if(Object.hasOwn(b,'restore')||c.saved||c.paused||c.pending||!c.proposal||!c.draft||
         b.seq!==c.seq||b.proposalId!==c.proposal||!target||target.type!==c.draft.type)throw stale();
      return await db.serialized!('capture:'+owner,async tx=>{
       await authorize(tx,c);
       const latest=await readSavedTarget(tx,owner,target,true);
       if(latest.status!==target.status)throw stale();
       if(latest.version===target.version)return {...view(c),groups:await groupViews(tx,owner,c.groups)};
       // A concurrent editor may have held the document lock during the first check.
       await recheckSources(tx,owner,c.sources);
       return conflictView(c,latest);
      });
     }
     const restore=op==='state'&&b.restore===true;
     const savedTarget=restore&&c.saved&&c.draft&&!c.pending&&c.target;
     const {groups,latest}=await db.serialized!('capture:'+owner,async tx=>{
      if(!savedTarget)return {groups:await refresh(tx,c),latest:undefined};
      await authorize(tx,c);
      const latest=await readSavedTarget(tx,owner,savedTarget);
      return {groups:await groupViews(tx,owner,c.groups),latest};
     });
     if(restore){
      if(sessions.get(c.id)!==c)throw stale();
      if(latest&&latest.version!==c.target?.version)restoreSaved(c,latest);
      c.seq++;c.confirmation=undefined;
      if(c.proposal)c.proposal=randomUUID();
     }
     if(op==='edit')return {...editDraft(c,b),groups};
     if(op==='parent'){
      if(!c.origin||b.seq!==c.seq||b.proposalId!==c.proposal)throw stale();
      if(c.origin.target)await readTarget(db,owner,c.origin.target.id,c.origin.target.version);
      replaceDraft(c,c.origin.draft);c.target=c.origin.target;c.undo=c.origin.undo;
      c.origin=undefined;c.parent=undefined;c.previous=undefined;
     }
     return {...view(c),...parked(c),groups,...(restore?{turns:restoredTurns(c,groups)}:{})};
    }catch(error){
     if(error instanceof StudioError&&error.confirmation)c.confirmation=error.confirmation;
     throw error;
    }finally{writes.delete(c);c.busy=false;}
   }catch(error){
    const result=failure(error);
    return reply.code(result.status).send(result);
   }
  });
 }
 return sessions;
}
