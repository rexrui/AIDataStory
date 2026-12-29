import type {Activity} from './studio-protocol.js';
import {types} from './model.js';
import {appHeading,hiddenEntry,projectedPages} from './studio-material.js';
import type {Draft,Result,Source} from './studio-protocol.js';
import type {Conversation} from './studio-state.js';
import type {groupViews} from './studio-search.js';

// These are public, bounded summaries of operations and verified fields.
// Never interpolate a filename, model fragment, title, quote or error text.
export function pageList(sources:Source[],offset=0){
 return sources.flatMap((s,i)=>s.pages.length?
  ['材料 '+(i+offset+1)+' 第 '+s.pages.slice(0,5).map(p=>p.page).join('、')+' 页'+(s.pages.length>5?'等 '+s.pages.length+' 页':'')]:[]).join('，');
}
function basis(sources:Source[],draft:Draft){
 const facts:string[]=[];
 for(const [i,s] of sources.entries()){
  const refs=draft.evidence.filter(e=>e.source===s.id);
  if(!refs.length)continue;
  const cover=s.pages.find(p=>p.text.split('\n').some(line=>appHeading.test(line.trim())));
  const origin=refs.find(e=>e.field==='title');
  const pages=[...new Set(refs.filter(e=>e.field==='body').map(e=>e.page))];
  const parts:string[]=[];
  if(cover&&draft.type==='ai_app')parts.push('第 '+cover.page+' 页标明 AI App');
  if(origin)parts.push('名称取自第 '+origin.page+' 页');
  const purpose=refs.find(e=>e.field==='summary');
  if(purpose)parts.push('用途依据第 '+purpose.page+' 页');
  if(pages.length)parts.push('正文依据第 '+pages.slice(0,5).join('、')+' 页'+(pages.length>5?'等':''));
  if(parts.length)facts.push('材料 '+(i+1)+' '+parts.join('，')+'。');
 }
 return facts.join('');
}

function selectedPages(sources:Source[],refs:NonNullable<Result['answerPages']>){
 return pageList(sources.map((s,i)=>({...s,pages:s.pages.filter(p=>
  refs.some(a=>a.source==='S'+(i+1)&&a.page===p.page))})));
}
function changes(previous:Draft|undefined,draft:Draft){
 if(!previous||previous.type!==draft.type)return '';
 const changed=Object.keys(draft.values).filter(key=>{
  const field=key as keyof Draft['values'];
  return previous.values[field]!==draft.values[field];
 });
 if(changed.length!==1)return '';
 if(changed[0]==='title')return '按照本轮要求只修改名称，保留其他字段。';
 if(changed[0]==='summary')return '只调整用途，保留其他字段。';
 if(changed[0]==='body')return '按照本轮要求只修改正文，保留其他字段。';
 return '';
}
export function resultWork(sources:Source[],result:Result,draft:Draft|undefined,restricted:boolean,sent:boolean,previous?:Draft){
 const limit=restricted?'已按限制仅在站内处理。':!sent?'已在站内处理。':
  result.local?'授权模型未提供完整可用的结果，已转为站内处理。':'已使用授权模型。';
 const pages=result.answerPages?selectedPages(sources,result.answerPages):pageList(sources);
 const read=pages?(result.partial?'回答仅使用首批片段，涉及':result.answerPages?'已向模型提供':'可读范围为')+pages+'。':'';
 const missing=sources.some(s=>!s.pages.length)?'有材料没有可读内容，可补充文字。':'';
 if(draft){
  const hidden=result.plan.action!=='update'&&draft.type==='ai_app'&&!draft.values.url&&sources.flatMap((s,i)=>
   projectedPages(s).filter(p=>hiddenEntry.test(p.text)).map(p=>'材料 '+(i+1)+' 第 '+p.page+' 页'))[0];
  return limit+read+basis(sources,draft)+changes(previous,draft)+missing+'已整理一张 '+types[draft.type]+' 预览，尚未保存。'+
   (hidden?hidden+'的入口已按脱敏规则隐藏，请在正式编辑页核对后补入。':'请在正式编辑页核对内容。');
 }
 if(result.plan.action==='answer'){
  if(!pages)return limit+missing+(result.local?'当前无法使用模型回答，可改为查找资产或补充材料。':'本轮采用问答模式，未生成资产预览。');
  const matching=result.check&&selectedPages(sources,result.check.refs);
  const detail=matching?'站内定位到'+matching+(result.check?.calculated?'，按同一算例复核了比例。':'的相关摘录。'):
   '站内未定位到直接依据，请补充相关原文。';
  return limit+read+missing+detail+'本轮仅回答问题，未新建预览。';
 }
 return limit+read+missing+'本轮没有生成新预览，请按提示核对后继续。';
}

export function interruption(stage:string,status:number,stopped:boolean){
 const at:Record<string,string>={read:'读取材料',search:'查找资产',plan:'整理要求',answer:'回答',draft:'整理预览',verify:'核对权限和版本'};
 const progress=at[stage]?'在'+at[stage]+'时中断。':'本轮未完成。';
 if(stopped)return progress+'已停止，未提交本轮结果。可重新发送。';
 if(status===502)return progress+'未收到完整答复，未提交本轮结果。请手动重试。';
 if([401,403,409].includes(status))return progress+'请重新核对授权或版本后再试。';
 if([400,413,422].includes(status))return progress+'请核对要求和材料后重新发送。';
 return progress+(status===408?'处理超时。':'')+'未提交本轮结果，可手动重试。';
}

export type Turn={activity?:Activity;id:string;user:string;assistant:string;elapsedMs:number;workSummary:string;groupId?:string};
type Groups=Awaited<ReturnType<typeof groupViews>>;

// Restore navigation, not another copy of the inputs, results, or proposal.
// The authoritative cards are projected separately by view and groupViews.
function snippet(c:Conversation,raw:string,fallback:string){
 if(!raw||raw.length>1600||raw.split('\n').length>8)return fallback;
 const text=c.mask.clean(raw);
 if(/【[^】]+】|(?:file:|\/(?:Users|home|private|tmp|var|root)\/)|[a-z]:[\\/]|[<>]/i.test(text)||
    c.displayed?.match(text).size||c.sources.some(s=>(s.kind==='file'||s.kind==='image'||s.kind==='asset')&&text.includes(s.name)))return fallback;
 return text===raw.normalize('NFKC')?raw:text;
}
export function rememberTurn(before:Conversation,c:Conversation,body:Record<string,unknown>,data:Record<string,unknown>,elapsedMs:number){
 const turns=c.turns??[];
 const previous=body.regenerate===true?turns.find(t=>t.id===(before.aside?turns.at(-1)?.id:before.lastTurnId)):undefined;
 const id=previous?.id??c.run!.id;
 const groupId=typeof data.groupId==='string'?data.groupId:undefined;
 const workSummary=String(data.workSummary);
 const message=String(data.message??'');
 const input=String(body.text??'');
 const compact=input.length>1600||input.split('\n').length>8?'长问题（仅保留轮次）':'本轮请求';
 const user=previous?.user??snippet(c,input,compact);
 // Only the local fixed-response branch may mark a greeting. Never infer
 // independence from a user's wording or an answer resembling a greeting.
 const independent=data.fixedGreeting===true||c.talk?.assistant===message&&c.talk.user===user;
 const record='工作记录（仅保留摘要） · '+workSummary;
 const assistant=data.listing||!independent&&(c.sources.length||c.target||c.draft)?record:snippet(c,message,record);
 const turn={activity:c.run?.activity,id,user,assistant,groupId,workSummary,elapsedMs};
 c.turns=previous?turns.map(t=>t===previous?turn:t):turns.concat(turn);
 if(c.proposal&&c.proposal!==before.proposal)c.draftTurnId=id;
 if(!c.aside&&c.last&&(c.last!==before.last||data.localResult!==undefined&&!data.review))c.lastTurnId=id;
 return id;
}

export function restoredTurns(c:Conversation,groups:Groups){
 const available=new Map(groups.map(g=>[g.groupId,g.matches.every(m=>!('unavailable' in m))]));
 return (c.turns??[]).map(t=>{
  if(t.groupId&&!available.get(t.groupId))return {id:t.id,groupId:t.groupId,user:'原查询',assistant:'原结果已变更，请核对可用项或重新查找。',elapsedMs:t.elapsedMs};
  const proposalId=!c.paused&&t.id===c.draftTurnId?c.proposal:undefined;
  const {activity,...visible}=t;
  return {...visible,user:snippet(c,t.user,'本轮请求'),assistant:snippet(c,t.assistant,t.workSummary),proposalId};
 });
}
