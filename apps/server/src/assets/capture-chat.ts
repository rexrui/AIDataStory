import {guardName} from './default-address.js';
import {active,choose,dispatch,preference} from './chat-consent.js';
import {guestChat} from './chat-guest.js';
import {allowDialogue,allowDialogueReply,routingVersion,decide,working,type Target,type Decision} from './chat-intent.js';
import {draftFor} from './documents.js';
import {checkSubmission} from './assist.js';
import {lookup,visible,resultReply,hydrate,resolve,type Row,type Trail,type Ref} from './chat-search.js';
import {createHash,randomUUID} from 'node:crypto';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Db} from '../db.js';
import type {Profile} from '../identity/store.js';
import {equalHex} from '../identity/security.js';
import {uuid,type AssetType,isType,contentFrom,validate,contentKeys} from './model.js';
import {assetStore,type Asset} from './store.js';
import {inspect,ReviewUnavailable} from './duplicates.js';
import {planTags,parseTagSelections,TagPolicyError} from '../tags/store.js';
import {readTopics} from '../discovery/store.js';

type Card={action?:'create'|'update';target?:Target;type:AssetType;version:number;fields:Record<string,string>;changed:string[]};
type Turn=Trail&{dialogueText?:boolean;routingVersion?:number;askType?:boolean;model?:boolean;epoch?:string;text:string;reply:string;base:number;parent:number;card?:Card;patch?:Card;at:string;
 proposalId?:string;expires?:number;cancelled?:boolean;saved?:string};
type Chat={id:string;seq:string;turns:Turn[];protocol?:number};
export type ChatContext={send:(start:()=>Promise<Response>)=>Promise<Response>;compose?:AssetType;dialogue?:boolean;current?:Card;history:{text:string;reply:string}[]};
type Suggest=(actor:string,text:string,context:ChatContext)=>Promise<{
 status?:number;reply?:string;type?:AssetType;suggestions?:Record<string,string>
}>;
type Body=Record<string,unknown>;
const valid=(v:unknown):v is string=>typeof v==='string'&&uuid.test(v);
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const scope="owner_id=$1 AND kind='capture_chat' AND base_version=-1";
const failure=(p:FastifyReply,status:number,code:string,extra={})=>p.code(status).send({error:{code},...extra});
class Reject extends Error{
 constructor(public status:number,public code:string,public data:Body={}){super(code);}
}
const ensure=(ok:unknown,status=400,code='INVALID_ARGUMENT')=>{if(!ok)throw new Reject(status,code);};
export async function readChat(db:Db,owner:string,id:string){
 if(!valid(id))return;
 const chat=(await db.query<Chat>(`SELECT doc_id AS id,seq::text,content->'turns' AS turns,content->'protocol' AS protocol
   FROM document_drafts WHERE `+' '+scope+' AND doc_id=$2',[owner,id])).rows[0];
 // Older servers accept only card as a create proposal. Store patches under a
 // separate key so rolling back cannot reinterpret a patch as a new draft.
 for(const turn of chat?.turns??[])if(turn.patch){
   turn.card=turn.patch;
   delete turn.patch;
 }
 return chat;
}
export function chatCard(chat:Chat|undefined,version:number){
 return chat?.turns.find(t=>!t.source&&!t.card?.target&&t.card?.version===version)?.card;
}
function local(text:string,current?:Card):Awaited<ReturnType<Suggest>>{
 const note=text.trim(), prior=current?.fields;
 if(/^(确认|保存|好|确定|发布|提交|取消)[。！! ]*$/.test(note))return {reply:'仅文字不会保存。请使用预览下方的确认或取消按钮。'};
 const type:AssetType=/\bskill\b|技能/i.test(note)?'skill':/\bagent\b|智能体/i.test(note)?'agent':
 /ai[_ ]?app|AI应用/i.test(note)?'ai_app':/\btool\b|工具/i.test(note)?'tool':/prompt|提示词/i.test(note)?'prompt':current?.type||'prompt';
 const url=note.match(/https?:\/\/[^\s，。]+/i)?.[0];
 const value=note.replace(/^(?:帮我)?(?:记一下|记录|记下|记成|保存为|新建)?\s*(?:skill|prompt|agent|tool|ai[_ ]?app|技能|提示词|智能体|工具|AI应用)?\s*[，,：: ]*/i,'').trim();
 if(!value||note===url)return {reply:'想用它做什么？请补充一句用途。链接只作来源，不会自动访问。'};
 const fields:Record<string,string>=prior&&type===current?.type?{...prior}:{};
 const change=note.match(/^(?:请|帮我)?(?:把|将)?(标题|名称|用途|摘要|正文|标签|目标|边界|受众|步骤)(?:改成|改为|调整为|是|为|[:：])\s*(.+)$/s);
 const keys:Record<string,string>={标题:'title',名称:'title',用途:'summary',摘要:'summary',正文:'body',标签:'tags',目标:'goal',边界:'bounds',受众:'audience',步骤:type==='agent'?'workflow':'body'};
 if(change&&prior&&contentKeys(type).some(k=>k===keys[change[1]]))fields[keys[change[1]]]=change[2].trim();
 else{
  fields.title ||= value.split(/[\n。！？]/)[0].slice(0,46)||'新记录';
  fields.summary ||= value.slice(0,150);
  fields.body=fields.body?fields.body+'\n'+value:value;
 }
 if(url)fields.source=url;
 return {type,suggestions:fields,reply:prior?'已更新预览，原版本仍可查看。':'已整理为草稿预览。可以继续说“标题改为…”或“标签改为…”。'};
}
export function safeForModel(text:string){
 return !/(?:https?:|www\.|github\.com|[\w-]+\.[a-z]{2,}\b|[\w.+-]+@[\w.-]+|私密|机密|私有|密码|密钥|口令|凭据|password|secret|api[_ -]?key|access[_ -]?key|AKIA[0-9A-Z]{16}|github_pat_|gh[pousr]_|token|bearer|sk-|ads_|ghp_|BEGIN .*KEY)/i.test(text);
}
const consentHash=(id:string,text:string,revision:string)=>hash(JSON.stringify(['ark-v4',revision,id,text]));
export async function consume(db:Db,owner:string,id:string,text:string,permit:unknown,revision:string){
 if(!valid(permit)||!safeForModel(text))return false;
 return !!(await db.query(`DELETE FROM assistant_requests WHERE owner_id=$1 AND op='consent' AND request_id=$2
 AND digest=$3 AND expires_at>now() RETURNING request_id`,[owner,permit,consentHash(id,text,revision)])).rows.length;
}
async function persist(db:Db,owner:string,c:Chat){
 const turns=c.turns.map(t=>t.card?.target?{...t,card:undefined,patch:t.card}:t);
 const content=JSON.stringify({title:c.turns[0]?.text.replace(/\s+/g,' ').slice(0,80)||'新对话',turns,protocol:c.protocol});
 ensure(Buffer.byteLength(content)<=2*1024*1024,413,'LIMIT_EXCEEDED');
 const fresh=c.seq==='0';
 if(fresh){
   const count=await db.query<{n:number}>('SELECT count(*)::int AS n FROM document_drafts WHERE '+scope,[owner]);
   ensure(count.rows[0].n<100,422,'CHAT_LIMIT');
 }
 const params=[owner,c.id,content];
 const result=await db.query<{seq:string}>(fresh
   ? `INSERT INTO document_drafts(owner_id,doc_id,base_version,kind,content,visibility)
      VALUES($1,$2,-1,'capture_chat',$3,'private') ON CONFLICT DO NOTHING RETURNING seq::text`
   : `UPDATE document_drafts SET seq=DEFAULT,content=$3,updated_at=now() WHERE `+scope+' AND doc_id=$2 AND seq=$4 RETURNING seq::text',
   fresh?params:[...params,c.seq]);
 ensure(result.rows.length,409,'STALE_SEQ');
 c.seq=result.rows[0].seq;
}
async function checkedSource(db:Db,owner:string,source:Ref,lock=false){
 const {status,row}=await resolve(db,owner,source,lock);
 if(!row)throw new Reject(status,status===409?'SOURCE_CHANGED':'SOURCE_UNAVAILABLE');
 return row;
}
const isNote=(s:string)=>{
 const words=s.normalize('NFKC').replace(/[\p{P}\s]/gu,'');
 return /[\p{L}\p{N}]/u.test(words)&&
   !/^(?:请|帮我|麻烦|好[的啊吧]?|确认|确定|另存|保存|取消|提交|是|行|可以|ok|同意|继续|发布|为|到|我的|草稿|吧|一下)+$/iu.test(words);
};
// A stored card carries only the author's input. Reconstruct any quoted
// fields from the exact authorized revision, never from the conversation.
function project(card:Card,row:Row):Card{
 const f=card.fields;
 const fields={...f,title:f.title||('摘记 · '+row.title).slice(0,120),summary:f.summary||row.summary||'',
   body:row.mine?[row.body||row.summary||row.title,f.body].filter(Boolean).join('\n'):
      (f.body||'')+'\n\n引用摘要：'+(row.summary||row.title)};
 return {...card,fields};
}
async function page(db:Db,owner:string,c:Chat,before?:string){
 const cursor=(i:number)=>hash([owner,c.id,c.seq,i].join(':'));
 const end=before?c.turns.findIndex((_,i)=>cursor(i)===before):c.turns.length;
 ensure(end>0||!before&&!c.turns.length);
 const start=Math.max(end-20,0);
 const turns:(Turn&{results?:unknown;more?:boolean;derived?:boolean})[]=[];
 const view=c.turns.slice(start,end);
 const get=await hydrate(db,owner,view);
 const targets=view.flatMap(t=>t.card?.target?[t.card.target.id]:[]);
 const current=new Map<string,Asset>();
 if(targets.length){
  const result=await db.query<Asset>(`SELECT a.id,a.version,a.working_revision_id,a.working_status,r.content
   FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id AND r.asset_id=a.id
   JOIN users u ON u.id=a.owner_id WHERE a.owner_id=$1 AND a.id=ANY($2::uuid[])
   AND a.hidden_at IS NULL AND a.deleted_at IS NULL AND u.disabled_at IS NULL`,[owner,targets]);
  for(const asset of result.rows)current.set(asset.id,asset);
 }
 for(const original of view){
   const {search,source,needsNote,epoch,askType,dialogueText,routingVersion,...t}=original;
   if(t.card?.target){
     const {id,revision,version}=t.card.target;
     const a=current.get(id);
     if(!a||!t.saved&&(a.version!==version||a.working_revision_id!==revision)){
       delete t.card;
       if(!t.saved){t.cancelled=true;t.reply='资产已更新或不可用，请重新核对。';}
     }else{
       const before=t.saved?undefined:Object.fromEntries(t.card.changed.map(k=>[k,a.content[k as 'title'|'summary'|'body']]));
       t.card=Object.assign({},t.card,{before,target:{id,revision,version,title:a.content.title,status:a.working_status}});
     }
   }
   const results=search?visible(get,search):undefined;
   if(search)t.reply=resultReply(get,search,t.reply);
   if(source&&!get(source)){
     turns.push({text:t.text,at:t.at,base:0,parent:-1,reply:'来源已变更或不可用，请重新查询。'});
     continue;
   }
   if(source&&t.card)t.card=project(t.card,get(source)!);
   turns.push({...t,results,derived:!!source,more:search&&!search.focus&&search.shown<search.items.length});
 }
 const saved=turns.flatMap(t=>t.saved?[t.saved]:[]);
 if(saved.length){
   const found=await db.query<{id:string}>('SELECT id FROM assets WHERE owner_id=$1 AND id=ANY($2::uuid[]) AND deleted_at IS NULL AND hidden_at IS NULL',[owner,saved]);
   const ids=new Set(found.rows.map(a=>a.id));
   for(const t of turns)if(t.saved&&!ids.has(t.saved)){delete t.saved;t.cancelled=true;}
 }
 return {id:c.id,seq:c.seq,protocol:c.protocol,modelEnabled:(await preference(db,owner)).state==='allowed',turns,before:start?cursor(start):undefined};
}
type Receipt={digest:string;chat_id:string;result:{asset_id?:string;retryable?:boolean;deleted?:boolean}|null};
async function receipt(db:Db,owner:string,op:string,key:unknown){
 return (await db.query<Receipt>(`SELECT chat_id,digest,result FROM assistant_requests WHERE owner_id=$1 AND op=$2 AND request_id=$3 AND expires_at>now()`,[owner,op,key])).rows[0];
}
async function replay(db:Db,owner:string,r:Receipt){
 if(r.result?.deleted)throw new Reject(404,'REQUEST_UNAVAILABLE');
 if(!r.result)return {status:'pending'};
 if(r.result.retryable)return {status:'retryable'};
 const chat=await readChat(db,owner,r.chat_id);
 if(!chat)throw new Reject(404,'REQUEST_UNAVAILABLE');
 const asset_id=r.result.asset_id;
 if(asset_id)ensure((await db.query('SELECT id FROM assets WHERE owner_id=$1 AND id=$2 AND deleted_at IS NULL AND hidden_at IS NULL',[owner,asset_id])).rows.length,404,'REQUEST_UNAVAILABLE');
 return {...await page(db,owner,chat),status:'succeeded',replayed:true,asset_id};
}

export function captureChat(app:FastifyInstance,db:Db,ctx:(r:FastifyRequest)=>Promise<{actor?:Profile|null,csrf:string}>,suggest:Suggest){
 guestChat(app,db);
 const root='/workspace/chats';
 app.get(root+'/consent',async(r,p)=>{
   p.header('Cache-Control','private, no-store');
   const {actor}=await ctx(r);
   if(!actor)return failure(p,403,'FORBIDDEN');
   return preference(db,actor.id);
 });
 app.get(root,async(r,p)=>{
   const {actor}=await ctx(r);
   if(!actor)return p.code(403).send();
   return (await db.query(`SELECT doc_id AS id,seq::text,content->>'title' AS title,updated_at AS updated,$2::boolean AS "modelEnabled"
     FROM document_drafts WHERE `+scope+' ORDER BY updated_at DESC LIMIT 100',[actor.id,(await preference(db,actor.id)).state==='allowed'])).rows;
 });
 app.get(root+'/:id',async(r,p)=>{
   const {actor}=await ctx(r);
   if(!actor)return p.code(403).send();
   const c=await readChat(db,actor.id,(r.params as {id:string}).id);
   if(!c)return p.code(404).send();
   const q=r.query as Record<string,string>;
   if(q.protocol===undefined)return c.protocol===2?{id:c.id,seq:c.seq,turns:[],upgrade:true}:c;
   if(q.protocol!=='2')return failure(p,400,'INVALID_ARGUMENT');
   try{return await page(db,actor.id,c,q.before);}catch{return failure(p,400,'INVALID_ARGUMENT');}
 });
 app.get(root+'/requests/:key',async(r,p)=>{
   const {actor}=await ctx(r);
   if(!actor)return p.code(403).send();
   const q=r.query as Record<string,string>,key=(r.params as {key:string}).key;
   if(q.protocol!=='2'||!['turn','save-draft'].includes(q.op)||!valid(key))return failure(p,400,'INVALID_ARGUMENT');
   const row=await receipt(db,actor.id,q.op,key);
   if(!row)return failure(p,404,'REQUEST_UNAVAILABLE');
   try{return await replay(db,actor.id,row);}catch{return failure(p,404,'REQUEST_UNAVAILABLE');}
 });
 const common=['csrf','id','seq','protocol'];
 const allowed:Record<string,string[]>={
   consent:['enabled','scope','revision','account'],'delete':[],permit:['text','revision','account'],turn:['account','revision','text','base','requestId','permit','action'],
   'save-draft':['requestId','proposalId','confirmed','confirmation'],cancel:['proposalId']
 };
 for(const op of Object.keys(allowed))app.post(root+'/'+op,{bodyLimit:24576},async(r,p)=>{
  const {actor,csrf}=await ctx(r),b=r.body as Body;
  if(!actor||typeof b?.csrf!=='string'||!equalHex(b.csrf,csrf))return failure(p,403,'FORBIDDEN');
  const owner=actor.id,modern=b.protocol===2;
  const dialogue=op==='turn'&&modern&&b.action==='chat';
  const fresh=b.id===undefined&&(op==='turn'||op==='permit');
  const id=fresh?randomUUID():String(b.id);
  const text=typeof b.text==='string'?b.text:'';
  const keyed=modern&&(op==='turn'||op==='save-draft');
  const digest=hash(JSON.stringify(Object.keys(b).sort().filter(k=>!['csrf','permit'].includes(k)).map(k=>[k,b[k]])));

  const tx=<T>(run:(conn:Db)=>Promise<T>)=>{
    const verified=async(conn:Db)=>{
      // Acquire the account lock before the session, receipts and asset rows,
      // in the same order as account suspension. No lock spans model I/O.
      ensure(await active(conn,owner,r.headers.cookie),403,'FORBIDDEN');
      return run(conn);
    };
    return db.serialized?db.serialized('capture:'+owner,verified):verified(db);
  };
  let reserved=false;
  const acquire=async(conn:Db)=>{
    if(!keyed)return;
    const prev=await receipt(conn,owner,op,b.requestId);
    if(prev){
      ensure(prev.digest===digest,409,'REQUEST_MISMATCH');
      if(!prev.result){p.header('Retry-After','2');throw new Reject(409,'REQUEST_IN_FLIGHT');}
      if(!prev.result.retryable)return replay(conn,owner,prev);
      await conn.query('DELETE FROM assistant_requests WHERE owner_id=$1 AND op=$2 AND request_id=$3',[owner,op,b.requestId]);
    }
    await conn.query(`INSERT INTO assistant_requests(owner_id,op,request_id,chat_id,digest,expires_at)
     VALUES($1,$2,$3,$4,$5,now()+interval '24 hours')`,[owner,op,b.requestId,id,digest]);
  };
  const check=async(conn:Db)=>{
    const c:Chat|undefined=fresh?{id,seq:'0',turns:[]}:await readChat(conn,owner,id);
    if(!c)throw new Reject(404,'SOURCE_UNAVAILABLE');
    ensure(modern||c.protocol!==2,409,'UPGRADE_REQUIRED');
    if(op==='save-draft'&&c.turns.some(t=>t.proposalId===b.proposalId&&t.saved))throw new Reject(409,'PROPOSAL_CONSUMED');
    ensure(fresh?b.seq===undefined:c.seq===b.seq,409,'STALE_SEQ');
    if(modern)c.protocol=2;
    return c;
  };
  try{
   const keys=modern?allowed[op]:op==='turn'?['text','base']:[];
   ensure(modern||b.protocol===undefined&&['turn','delete'].includes(op));
   ensure(Object.keys(b).every(k=>[...common,...keys].includes(k)));
   if(keyed)ensure(valid(b.requestId));
   if(op==='turn'||op==='permit')ensure(text.trim()&&text.length<=4000);
   if(op==='turn')ensure(!b.action||b.action==='message'||dialogue&&b.permit===undefined);
   if(op==='consent'){
     ensure((b.scope==='account-ai'||b.scope==='account'&&b.enabled===false)&&typeof b.enabled==='boolean'&&b.id===undefined&&b.seq===undefined);
     ensure(b.account===owner,403,'FORBIDDEN');
     return await tx(async conn=>{
       ensure((await preference(conn,owner)).revision===b.revision,409,'STALE_CONSENT');
       return choose(conn,owner,b.enabled===true);
     });
   }
   const authorize=(policy:Awaited<ReturnType<typeof preference>>)=>{
     ensure(policy.state!=='denied',403,'CONSENT_DENIED');
     ensure(policy.state==='allowed',403,'CONSENT_REQUIRED');
     ensure(b.account===owner&&policy.revision===b.revision,409,'STALE_CONSENT');
     return policy.revision;
   };
   if(op==='permit'||b.permit!==undefined){
    ensure(safeForModel(text),403,'FORBIDDEN');
    if(op==='permit'){
     return await tx(async conn=>{
     const chat=await check(conn);
     const revision=authorize(await preference(conn,owner));
     ensure(!await decide(conn,owner,text,chat.turns.at(-1)),403,'FORBIDDEN');
     const permit=randomUUID();
     await conn.query(`INSERT INTO assistant_requests(owner_id,op,request_id,chat_id,digest,expires_at)
     VALUES($1,'consent',$2,$3,$4,now()+interval '2 minutes')`,[owner,permit,id,consentHash(fresh?'':id,text,revision)]);
     return {permit};
     });
    }
   }
   let model:Awaited<ReturnType<Suggest>>|undefined;
   let decision:Decision|undefined,grant:string|undefined;
   const history:ChatContext['history']=[];
   if(dialogue||b.permit!==undefined){
    const previous=await tx(async conn=>{
      const replayed=await acquire(conn);
      if(replayed)return replayed;
      const c=await check(conn);
      const policy=await preference(conn,owner);
      if(dialogue){
        ensure(c.turns.length<100,413,'LIMIT_EXCEEDED');
        const index=b.base===undefined?c.turns.length-1:c.turns.findIndex(t=>t.card?.version===b.base);
        ensure(b.base===undefined||index>=0);
        let budget=8000-text.length;
        for(let i=index;i>=0&&history.length<6;i=c.turns[i].parent){
          const t=c.turns[i];
          if(t.routingVersion!==routingVersion||!t.dialogueText||t.card||!t.model||policy.state!=='allowed'||t.epoch!==policy.revision)continue;
          if(!allowDialogue(t.text)||!allowDialogueReply(t.reply)||!safeForModel(t.text)||!safeForModel(t.reply))continue;
          budget-=t.text.length+t.reply.length;
          if(budget<0)break;
          history.unshift({text:t.text,reply:t.reply});
        }
        decision=await decide(conn,owner,text,c.turns[index],history.at(-1)?.reply);
        if(decision?.blocked)ensure(safeForModel(text),403,'FORBIDDEN');
        if(decision&&!decision.compose)return;
        ensure(safeForModel(text),403,'FORBIDDEN');
        grant=authorize(policy);
        return;
      }
      ensure(!c.turns.at(-1)?.source&&!c.turns.some(t=>t.source&&t.card&&t.card.version===b.base),403,'FORBIDDEN');
      ensure(c.turns.length<100,413,'LIMIT_EXCEEDED');
      grant=authorize(policy);
      ensure(await consume(conn,owner,fresh?'':id,text,b.permit,grant),403,'FORBIDDEN');
    });
    if(previous)return previous;
    reserved=true;
    if(!decision||decision.compose){
      model=await suggest(owner,text,{send:start=>dispatch(db,owner,r.headers.cookie,grant!,start),history,dialogue,compose:decision?.compose});
      if(model.status)throw new Reject(model.status,model.status===429?'RATE_LIMITED':model.status===502?'MODEL_ERROR':'ASSIST_UNAVAILABLE');
    }
   }
   const result=await tx(async conn=>{
    await conn.query('DELETE FROM assistant_requests WHERE expires_at<=now()');
    if(!reserved){
      const replayed=await acquire(conn);
      if(replayed)return replayed;
    }
    const c=await check(conn);
    if(grant)ensure((await preference(conn,owner)).revision===grant,409,'STALE_CONSENT');
    if(op==='delete'){
      const removed=await conn.query('DELETE FROM document_drafts WHERE '+scope+' AND doc_id=$2 AND seq=$3 RETURNING doc_id',[owner,id,c.seq]);
      ensure(removed.rows.length,409,'STALE_SEQ');
      await conn.query(`UPDATE assistant_requests SET result='{"deleted":true}' WHERE owner_id=$1 AND chat_id=$2 AND op<>'consent'`,[owner,id]);
      return {ok:true};
    }
    let asset_id:string|undefined;
    if(op==='turn'){
      ensure(c.turns.length<100,413,'LIMIT_EXCEEDED');
      const index=b.base===undefined?c.turns.length-1:c.turns.findIndex(t=>t.card?.version===b.base);
      ensure(b.base===undefined||index>=0);
      const origin=c.turns[index];
      if(!dialogue&&origin?.source&&model)throw new Reject(403,'FORBIDDEN');
      const found=dialogue?decision:modern&&!model&&b.base===undefined&&(!origin?.needsNote||/^(取消来源|放弃来源|取消选择|找|看公开库)/.test(text.trim()))
        ?await lookup(conn,owner,text,origin?.search):undefined;
      const resume=!dialogue&&!found&&!model&&origin?.source&&(origin.needsNote||!/^(新建|记成|记一下)/.test(text));
      const source=found?.source??(resume?origin.source:undefined);
      const row=source?await checkedSource(conn,owner,source):undefined;
      const current=dialogue||origin?.card?.target||found||origin?.search&&!resume||origin?.source&&!source?undefined:origin?.card??chatCard(c,origin?.base??0);
      let response:Awaited<ReturnType<Suggest>>=decision?.preview?{type:decision.preview.type,suggestions:decision.preview.fields,reply:decision.reply}:model??found??local(text,current);
      if(row&&found?.source&&!row.mine&&!(dialogue&&origin?.needsNote&&origin.source?.id===row.id&&!/另存/.test(text))){
        found.needsNote=true;
        response={reply:'仅引用公开标题和摘要。请补充你的摘记，再确认另存。'};
      }else if(row&&!current){
        const extra=local(text);
        const note=extra.suggestions?.body||'';
        ensure(row.mine||isNote(note),422,'NOTE_REQUIRED');
        response={type:row.mine?row.type:extra.type||'prompt',reply:'核对后另存为独立草稿，原资产不变。不复制附件和标签。',suggestions:{
          body:row.mine?found?.addition||'':note
        }};
      }
      const turn:Turn={routingVersion:dialogue&&grant&&!decision?routingVersion:undefined,dialogueText:dialogue&&grant&&!decision?true:undefined,askType:decision?.askType,model:dialogue&&grant?true:undefined,epoch:dialogue?grant:undefined,search:found?.search??(resume?origin.search:undefined),source,needsNote:found?.needsNote,text,reply:response.reply||'已整理为资产预览。',at:new Date().toISOString(),parent:index,base:current?.version??0};
      if(response.type&&response.suggestions){
        const fields={...(current?.type===response.type?current.fields:{}),...response.suggestions};
        if(dialogue&&!source&&!decision?.preview?.target){
          const clean=contentFrom(response.type,fields);
          for(const k of contentKeys(response.type))if(k in fields)fields[k]=clean[k];
        }
        if(!dialogue&&!source&&!fields.source&&origin&&!current&&/^https?:\/\/\S+$/.test(origin.text))fields.source=origin.text;
        const type=response.type;
        const topics=(await readTopics(conn)).map(t=>[t.id,t.name] as const);
        if(row&&current){
          if(!current.fields.title&&!/(标题|名称)/.test(text))delete fields.title;
          if(!current.fields.summary&&!/(摘要|用途)/.test(text))delete fields.summary;
        }
        const preview=row?project({type,fields,version:0,changed:[]},row).fields:fields;
        ensure(!validate(type,contentFrom(type,preview),false,topics),422,'INVALID_CARD');
        turn.card={type,action:dialogue?decision?.preview?.target?'update':'create':undefined,target:decision?.preview?.target,version:(c.turns.findLast(t=>t.card)?.card?.version??0)+1,fields,
          changed:Object.keys(fields).filter(k=>fields[k]!==current?.fields[k])};
        if(modern){turn.proposalId=randomUUID();turn.expires=Date.now()+600000;}
      }
      if(turn.card||!/^(确认|保存|好|确定|发布|提交)[。！! ]*$/.test(text.trim())){
        for(const prior of c.turns)if(prior.proposalId&&!prior.saved)prior.cancelled=true;
      }
      c.turns.push(turn);
    }else{
      ensure(valid(b.proposalId));
      const proposal=c.turns.find(t=>t.proposalId===b.proposalId);
      if(!proposal?.card||proposal.cancelled||proposal.saved||!proposal.expires||Date.now()>=proposal.expires)throw new Reject(410,'PREVIEW_EXPIRED');
      if(op==='cancel')proposal.cancelled=true;
      else{
        ensure(b.confirmed===true&&(!b.confirmation||typeof b.confirmation==='string'));
        if(proposal.card.target){
          const {id:target,revision,version}=proposal.card.target;
          const a=await working(conn,owner,target,true);
          if(!a)throw new Reject(404,'SOURCE_UNAVAILABLE');
          ensure(a.version===version&&a.working_revision_id===revision&&a.type===proposal.card.type&&!await draftFor(conn,owner,target),409,'SOURCE_CHANGED');
          const fields=proposal.card.fields;
          ensure(Object.keys(fields).length&&Object.keys(fields).every(k=>['title','summary','body'].includes(k)),422,'INVALID_CARD');
          ensure(!fields.body||!a.content.bodyHtml&&!a.content.refs?.length&&!fields.body.includes('[['),422,'INVALID_CARD');
          const content={...a.content,...fields};
          const topics=(await readTopics(conn)).map(t=>[t.id,t.name] as const);
          ensure(!validate(a.type,content,a.working_status==='private',topics)&&!await checkSubmission(conn,content,false,a.content),422,'INVALID_CARD');
          await guardName(conn,owner,target,a.type,content.title);
          const review=await inspect(conn,owner,target,a.type,content,'assistant',version,String(b.confirmation||''),true,owner,proposal.proposalId);
          if(review.confirmation)throw new Reject(409,'DUPLICATE_REVIEW',review);
          const plan=await planTags(conn,owner,parseTagSelections(content.tags),revision);
          ensure(await assetStore(conn).update(owner,target,version,content,a.working_status,false,false,false,plan.bindings,true),409,'SOURCE_CHANGED');
          proposal.saved=asset_id=target;
        }else{
          const origin=proposal.source?await checkedSource(conn,owner,proposal.source,true):undefined;
          if(origin&&!origin.mine)ensure(isNote(proposal.card.fields.body||''),422,'NOTE_REQUIRED');
          const {type,fields}=origin?project(proposal.card,origin):proposal.card;
          const content=contentFrom(type,fields);
          const topics=(await readTopics(conn)).map(t=>[t.id,t.name] as const);
          ensure(!validate(type,content,false,topics)&&!await checkSubmission(conn,content,false),422,'INVALID_CARD');
          asset_id=randomUUID();
          await guardName(conn,owner,asset_id,type,content.title);
          const review=await inspect(conn,owner,'',type,content,'assistant',0,String(b.confirmation||''),true,owner,proposal.proposalId);
          if(review.confirmation)throw new Reject(409,'DUPLICATE_REVIEW',review);
          const plan=await planTags(conn,owner,parseTagSelections(content.tags));
          content.tags=plan.labels.join(', ');
          await assetStore(conn).create(owner,type,content,'draft',false,asset_id,plan.bindings,!!origin||proposal.card.action==='create');
          proposal.saved=asset_id;
        }
      }
    }
    await persist(conn,owner,c);
    if(keyed)await conn.query('UPDATE assistant_requests SET result=$4 WHERE owner_id=$1 AND op=$2 AND request_id=$3',[owner,op,b.requestId,JSON.stringify({asset_id})]);
    return {...await page(conn,owner,c),asset_id,replayed:false};
   });
   if('asset_id' in result&&result.asset_id&&!result.replayed)p.code(201);
   return result;
  }catch(e){
   if(reserved)await db.query(`UPDATE assistant_requests SET result='{"retryable":true}' WHERE owner_id=$1 AND request_id=$2 AND op='turn' AND result IS NULL`,[owner,b.requestId]);
   if(e instanceof Reject)return failure(p,e.status,e.code,e.data);
   if(e instanceof TagPolicyError)return failure(p,422,e.code);
   if(e instanceof ReviewUnavailable)return failure(p,503,'ASSIST_UNAVAILABLE');
   throw e;
  }
 });
}
