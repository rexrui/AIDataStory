import type {Turn} from './studio-work.js';
import type {Results,DisplayedTitles} from './studio-search.js';
import {randomUUID} from 'node:crypto';
import {digest} from '../identity/security.js';
import type {Db} from '../db.js';
import {Redactions,Invalid,field,record} from './extract-review.js';
import {contentFrom,contentKeys,fields,isType,uuid,type AssetType} from './model.js';
import {learnDraft,StudioError,type Activity,type Draft,type Source,type Snapshot,type Target,type Values} from './studio-protocol.js';
import {readTarget,saveDraft} from './studio-storage.js';

export type Run={id:string;controller:AbortController;activity?:Activity;consent?:string};
export type Conversation={
 id:string;owner:string;session:string;expires:number;seq:number;turnIds:Set<string>;
 topic?:{name:string;purpose?:string};turns?:Turn[];draftTurnId?:string;lastTurnId?:string;
 local:boolean;sources:Source[];history:{user:string;assistant:string}[];mask:Redactions;
 groups?:Results[];lookupRetry?:{groupId:string;mode:string;focus?:number};
 talk?:{user:string;assistant:string};talkContext?:{user:string;assistant:string};search?:Results;displayed?:DisplayedTitles;paused?:boolean;aside?:string;
 projectionLimited?:boolean;
 run?:Run;busy?:boolean;saved?:boolean;draft?:Draft;proposal?:string;target?:Snapshot;
 previous?:Draft;undo?:Snapshot;confirmation?:string;last?:string;lastAdded?:string[];
 anonymous?:boolean;origin?:{draft:Draft;target?:Snapshot;undo?:Snapshot};parent?:{title:string;assetId?:string};
 pending?:{addedSourceIds:string[];text:string;type?:AssetType;choices?:Pick<Target,'id'|'version'>[]};
};
export const stale=()=>new StudioError(409,'会话或预览已变更，请刷新后重新核对。');
export const denied=()=>new StudioError(403,'授权或登录状态已变化，请重新核对。');
export function idOf(input:unknown){
 if(typeof input!=='string'||!uuid.test(input))throw new Invalid('标识无效。');
 return input;
}
export function valuesFor(type:AssetType,input:unknown){
 const data=record(input),values:Values={};
 for(const key of Object.keys(data)){
  const value=data[key];
  if(!contentKeys(type).some(k=>k===key)||typeof value!=='string')throw new Invalid('字段与资产类型不符。');
  const k=key as keyof Values;
  const trimmed=field(value,fields[k]);
  values[k]=k==='body'?value:trimmed;
 }
 return values;
}
export function fromTarget(target:Snapshot):Draft{
 const {type,content}=target;
 return {type,evidence:[],values:Object.fromEntries(contentKeys(type).map(k=>[k,content[k]??'']))};
}
export function project(target:Target){
 const {id,version,title,type}=target;
 return {id,version,title,type};
}
export function cleanDraft(draft:Draft|undefined,mask:Redactions):Draft|undefined{
 if(!draft)return;
 return {...draft,values:Object.fromEntries(Object.entries(draft.values).map(([k,v])=>[k,mask.clean(v)])),
  evidence:draft.evidence.map(e=>({...e,quote:mask.clean(e.quote)}))};
}
export function checkedDraft(draft:Draft,sources:Source[],mask:Redactions){
 if(!isType(draft.type))throw new Invalid('生成类型无效。');
 const values=valuesFor(draft.type,draft.values);
 const evidence=draft.evidence.filter(e=>contentKeys(draft.type).includes(e.field)&&values[e.field]?.trim()&&e.quote.trim().length>=2&&
  e.quote.length<=300&&sources.some(s=>s.id===e.source&&s.pages.some(p=>p.page===e.page&&p.text.includes(e.quote)))).slice(0,60);
 return cleanDraft({type:draft.type,values,evidence},mask)!;
}
export function view(c:Conversation){
 if(c.paused)return {chatId:c.id,seq:c.seq,local:c.local,paused:true,sources:[]};
 const display=(s:Snapshot)=>c.anonymous?cleanDraft(fromTarget(s),c.mask)!.values:fromTarget(s).values;
 return {chatId:c.id,seq:c.seq,...(c.topic?{awaitingTopic:true}:{}),proposalId:c.proposal,local:c.local,draft:c.draft,parent:c.parent,
  ...(c.pending?.choices?{fixedTargets:true}:{}),...(c.projectionLimited?{projectionLimited:true}:{}),
  saved:!!(c.saved&&c.target&&c.proposal&&c.draft),bodyLocked:!!c.target?.bodyLocked,
  target:c.target&&{...project(c.target),title:display(c.target).title},before:c.target?display(c.target):c.previous?.values,
  status:c.target?.status,files:c.target?.files??0,undoValues:!c.anonymous&&c.undo?display(c.undo):undefined,canUndo:!!c.undo&&!c.anonymous,canRevert:!!c.previous,selectTarget:!!c.pending,
  sources:c.sources.map(({id,name,kind,pages,warnings})=>({id,name,kind,count:pages.length,warnings}))};
}
// Project only editable text. Comparison must neither advance the proposal
// nor teach its redaction dictionary names from the other working version.
export function conflictView(c:Conversation,latest:Snapshot){
 const draft=fromTarget(latest);
 let {values}=draft;
 if(c.anonymous){
  const mask=new Redactions(c.mask);
  learnDraft(mask,draft.type,values);
  values=cleanDraft(draft,mask)!.values;
 }
 return {chatId:c.id,seq:c.seq,proposalId:c.proposal,versionConflict:{id:latest.id,version:latest.version,values}};
}
export function replaceDraft(c:Conversation,draft:Draft){
 c.saved=false;c.previous=c.draft;c.draft=draft;c.proposal=randomUUID();c.confirmation=undefined;c.seq++;
}
// Prepare the entire card before committing a formal save. A legitimate
// workspace document can exceed the assistant's redaction dictionary.
export function savedProjection(c:Conversation,latest:Snapshot){
 const mask=new Redactions(c.mask);
 const draft=fromTarget(latest);
 try{
  learnDraft(mask,draft.type,draft.values);
  const shown=c.anonymous?cleanDraft(draft,mask)!:draft;
  const prior=c.draft;
  if(prior?.type===shown.type){
   shown.evidence=prior.evidence.filter(e=>prior.values[e.field]===shown.values[e.field]);
  }
  return {target:latest,mask,draft:shown,projectionLimited:false};
 }catch(error){
  if(!(error instanceof Invalid))throw error;
  // No excerpts, original title, links or partial dictionary may survive.
  const title='工作版已保存 · 请在原页查看';
  const summary='内容超出安全处理范围，请打开正式工作版查看和编辑。';
  const target={...latest,title,content:contentFrom(latest.type,{title,summary})};
  return {target,mask:c.mask,draft:fromTarget(target),projectionLimited:true};
 }
}
export function restoreSaved(c:Conversation,latest:Snapshot){
 if(!c.saved||!c.draft||latest.id!==c.target?.id||latest.version<=c.target.version)throw stale();
 Object.assign(c,savedProjection(c,latest));
 // An older patch, undo, or generation must not replay over a formal edit.
 c.undo=undefined;c.previous=undefined;c.history=[];c.talk=undefined;
 c.origin=undefined;c.parent=undefined;c.last=undefined;c.lastAdded=undefined;
}
export function protectBody(target:Snapshot|undefined,body:string|undefined){
 if(target?.bodyLocked&&body!==undefined&&body!==target.content.body)
  throw new StudioError(422,'请在工作区编辑富文本或引用正文。');
}
export function editDraft(c:Conversation,data:Record<string,unknown>){
 if(c.paused||!c.draft||!c.proposal||data.proposalId!==c.proposal||data.seq!==c.seq)throw stale();
 if(data.revert===true){
  if(!c.previous||c.previous.type!==c.draft.type)throw stale();
  replaceDraft(c,c.previous);
 }else{
  const patch=valuesFor(c.draft.type,data.values);
  protectBody(c.target,patch.body);
  if(!Object.keys(patch).length)throw new Invalid('没有可修改的字段。');
  const previous=c.draft;
  const evidence=previous.evidence.filter(e=>!Object.hasOwn(patch,e.field)||patch[e.field]===previous.values[e.field]);
  const manual=[...new Set([...c.draft.manual??[],...Object.keys(patch).filter(k=>{
   const key=k as keyof Values;
   return patch[key]!== (previous.values[key]??c.target?.content[key]??'');
  })])];
  replaceDraft(c,{...c.draft,manual,values:{...c.draft.values,...patch},evidence});
 }
 return view(c);
}

// Bind the receipt to the login, request, version and explicit action. Never
// store source bodies in receipts. Expired proposals cannot be reconstructed.
export async function confirm(tx:Db,c:Conversation,b:Record<string,unknown>,undo:boolean){
 if(b.confirmed!==true)throw new Invalid('请先确认保存目标和差异。');
 const request=idOf(b.requestId),proposal=idOf(b.proposalId);
 if(Object.hasOwn(b,'acceptDuplicate')&&typeof b.acceptDuplicate!=='boolean')throw stale();
 const hash=digest(JSON.stringify(['studio-v3',c.id,c.session,request,proposal,b.seq,undo,b.acceptDuplicate]));
 const existing=(await tx.query<{digest:string;result:{assetId:string;version:number}}>(
  "SELECT digest,result FROM assistant_requests WHERE owner_id=$1 AND op='save-draft' AND request_id=$2 AND expires_at>now()",[c.owner,request])).rows[0];
 if(existing){
  if(existing.digest!==hash)throw stale();
  await readTarget(tx,c.owner,existing.result.assetId,existing.result.version);
  return {receipt:existing.result};
 }
 if(c.paused||c.pending||!c.draft||proposal!==c.proposal||b.seq!==c.seq)throw stale();
 if(undo&&(c.anonymous||!c.undo||!c.target||c.undo.id!==c.target.id))throw stale();
 const draft=undo?fromTarget(c.undo!):c.draft;
 const saved=await saveDraft(tx,c.owner,draft,c.target,b.acceptDuplicate===true?c.confirmation:undefined);
 const receipt={assetId:saved.id,version:saved.version};
 await tx.query(`INSERT INTO assistant_requests(owner_id,op,request_id,chat_id,digest,result,expires_at)
  VALUES($1,'save-draft',$2,$3,$4,$5,now()+interval '24 hours')`,[c.owner,request,c.id,hash,JSON.stringify(receipt)]);
 return {saved,receipt};
}
