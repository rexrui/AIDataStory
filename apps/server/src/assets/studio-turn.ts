import {refersToMaterial} from './studio-material.js';
import {pageList,resultWork} from './studio-work.js';
import {modelReply,queryKey,usageReply} from './studio-activity.js';
import {types} from './model.js';
import {dialogIntent,inlineCommand,freshAttachment,explicitCreation,topicCommand} from '../../../web/studio-dialog.mjs';
import {lookupStudio,mentionedGroup} from './studio-search.js';
import type {Db} from '../db.js';
import {active,dispatch,preference} from './chat-consent.js';
import {arkEndpoint,arkModel} from './assist.js';
import {field,Invalid,record,Redactions} from './extract-review.js';
import {fieldEdit,inlineRecord,purposeEdit,intake,restyle,requestedType,existingRequest,materialQuestion,materialTopic,refusesReading} from './studio-intent.js';
import {readSources,recheckSources} from './studio-sources.js';
import {findTargets,readTarget} from './studio-storage.js';
import {planTurn} from './studio-planner.js';
import {checkedDraft,cleanDraft,denied,fromTarget,idOf,protectBody,replaceDraft,stale,view,type Conversation,type Run} from './studio-state.js';
import {learnDraft,StudioError,type Input,type Activity,type Remote,type Source,type Draft} from './studio-protocol.js';

function scrub(sources:Source[],mask:Redactions){
 return sources.map(s=>({...s,name:mask.clean(s.name),pages:s.pages.map(p=>({...p,text:mask.clean(p.text)}))}));
}
function anonymize(c:Conversation,mask:Redactions){
 const name=c.draft?.values.title??'';
 const original=c.sources.flatMap(s=>s.pages.slice(0,1).map(p=>p.text.split('\n')[0]));
 for(const title of [name,...original]){
  for(const part of title.split(/[|｜]/)){
   const brand=part.trim().match(/^([\p{Script=Han}]{2,12}?)(?:会员|运营|管理|智能|工作|数据|助手|平台|系统|应用|科技|集团|零售)|^([a-zA-Z]{3,})\s+/u);
   if(brand)mask.learn('客户：'+(brand[1]||brand[2]));
  }
 }
}
const phases={
 search:'正在查找可见资产…',read:'正在读取材料…',plan:'正在整理要求…',
 draft:'正在整理预览…',answer:'正在准备回答…',verify:'正在核对权限和版本…'
};
type Options={db:Db;cookie?:string;conversation:Conversation;run:Run;body:Record<string,unknown>;emit:(event:object)=>void};
export async function studioTurn({db,cookie,conversation:c,run,body:b,emit}:Options){
 const {owner}=c;
 const activity:Activity={calls:[],request:run.id};
 run.activity=activity;
 const signal=AbortSignal.any([run.controller.signal,AbortSignal.timeout(145000)]);
 const current=()=>{
  signal.throwIfAborted();
  if(c.run!==run||c.expires<=Date.now())throw stale();
 };
 const facts={
  read:'已收到本轮材料，开始核对格式和读取范围。',search:'已识别站内查找要求，仅查询可见资产。',
  plan:'已核对本轮权限，正在区分提问、创建和修改。',draft:'已确定资产类型，正在整理字段与依据。',
  answer:'已识别提问，本轮不执行保存。',verify:'已取得候选结果，正在复核可见范围与版本。'
 };
 const phase=(stage:keyof typeof phases,summary=facts[stage])=>{
  current();emit({event:'phase',stage,message:phases[stage],summary});
 };
 const submitted=b.inputs===undefined?[]:b.inputs;
 if(!Array.isArray(submitted)||submitted.length>5||submitted.some(x=>!x||typeof x!=='object'))throw new Invalid('请一次选择最多五份材料。');
 let inputs=submitted;
 const retry=b.regenerate===true;
 if(retry&&(!(c.aside||c.last)||inputs.length))throw stale();
 const instruction=retry?(c.aside||c.last!):field(b.text,40000);
 if((inputs.length||c.sources.length)&&refusesReading(instruction))
  throw new Invalid('按要求未读取材料。请移除附件，或新建对话单独提问。');
 const change=!inputs.length?fieldEdit(instruction):undefined;
 if(!change&&!inputs.length&&/(?:修改|更改|改)\s*(?:名称|标题|名字|用途|摘要|简介)\s*(?:为|成)/.test(instruction)&&
    (c.draft||c.target||c.pending||b.target||/更新/.test(instruction)))
  throw new Invalid('修改要求不明确，原稿已保留。请确认目标及要修改的字段。');
 const incoming=inputs.length>0&&freshAttachment(instruction);
 const occupied=c.pending||c.target||c.proposal||c.draft||c.sources.length||b.target;
 if(incoming&&occupied)throw new Invalid(explicitCreation(instruction)?
  '当前对话已有材料或预览。请新建对话录入这份新资产，原稿已保留。':
  '要新建资产，还是修改原稿？请另开对话新建，或明确说“追加到当前预览”。本轮没有合并材料。');
 const purposeOnly=(inputs.length>0||retry&&!!c.lastAdded?.length)&&purposeEdit(instruction);
 if(purposeOnly){
  if(!c.target||c.pending||c.paused||b.target!==undefined||b.type!==undefined||b.groupId!==undefined||b.create||b.removeSource!==undefined)
   throw new Invalid('请先单独打开要更新的本人工作版，核对目标后再发送材料。');
  if(c.draft?.manual?.includes('summary'))throw new Invalid('用途已手动编辑，已保留原稿。请先核对用途。');
 }
 // A fresh capture must not inherit a selected working version or use
 // the previous sources. Reject before planning, returning no old content.
 if(!retry&&occupied&&inlineCommand(instruction))
  throw new Invalid('当前对话已有材料、预览或编辑目标。请新建对话录入这条内容，原对话已保留。');
 // Local interludes never become planner history or consume the draft.
 const plain=!inputs.length&&!b.target&&!b.type&&!b.create&&!b.removeSource;
 const inline=plain&&!b.groupId&&!c.pending&&!c.target&&!c.sources.length&&
  (!c.draft||retry&&!c.aside&&!c.saved&&!c.draft.manual?.length)?inlineRecord(instruction):undefined;
 const materialFollow=!b.groupId&&!b.type&&!c.paused&&(inputs.length||c.sources.length)&&refersToMaterial(instruction);
 const implicit=materialFollow&&plain&&!(retry&&c.lastAdded?.length);
 const rest=instruction.replace(/^(?:你好呀?|您好|嗨)[，,！!。\s]*/,'');
 const intakeRequest=intake(instruction)&&!b.groupId&&!b.target;
 const direct=incoming||inline||materialFollow?undefined:intakeRequest&&(inputs.length||c.sources.length||!c.search)?undefined:rest!==instruction&&dialogIntent(rest)==='search'?'search':dialogIntent(instruction)??
  (/第\s*[一二两三四五六七八九十]{2,3}\s*[个条项份款]/.test(instruction)?'follow':undefined);
 const hits=c.displayed?.match(instruction)??new Set<string>();
 const named=hits.size>0;
 const previousLookup=retry?c.lookupRetry:undefined;
 if(retry&&b.groupId!==undefined&&b.groupId!==previousLookup?.groupId)throw stale();
 const groupId=previousLookup?.groupId??(b.groupId===undefined?undefined:idOf(b.groupId));
 const groups=c.groups??[];
 const pinned=groups.find(g=>g.groupId===groupId);
 if(groupId&&!pinned)throw stale();
 if(groupId&&!plain)throw new Invalid('请单独选择查询结果。');
 const numbered=/第\s*(?:\d+|[一二两三四五六七八九十])|前[两二2]/.test(instruction);
 const mentioned=!pinned&&!materialFollow&&plain&&(direct==='follow'||named||numbered)&&direct!=='search'?
  mentionedGroup(groups,instruction,hits):undefined;
 const prior=pinned??mentioned??c.search??(named?c.displayed?.last:undefined);
 const reference=!!pinned||mentioned!==undefined||named||!!c.search&&/(?:刚才|刚刚|上面|先前|刚|之前)(?:所)?(?:选|提到|说|展示|列出|推荐|查到|找到|搜到)/.test(instruction);
 const intent=previousLookup?.mode??(pinned&&direct!=='more'&&direct!=='filter'?'follow':direct)??(reference||c.search?.focus&&/^(?:只|把|将|帮我|请|修改|编辑|改短|精简|更新|用途|摘要|简介|标题)/.test(instruction)&&/编辑|修改|改为|改成|精简|改短|缩短/.test(instruction)?'follow':undefined);
 const follow=intent==='follow'&&(reference||(!!c.search||!c.draft&&!c.sources.length)&&!/拆|第.+功能|第.+页/.test(instruction));
 const mode=incoming||purposeOnly||inline||materialFollow||(intent==='follow'&&!follow)||(intent==='source'&&(c.sources.length||c.draft)&&!c.search)?undefined:intent;
 if(inputs.length&&mode&&['search','filter','more','follow'].includes(mode)&&!/材料|文件|附件|文中|图片|图中|文档|这份|PDF|整理成|提炼|沉淀/i.test(instruction)){
  throw new Invalid('请先单独查找资产，或说明如何处理附件。附件仍在输入区。');
 }
 const aside=plain&&mode;
 let selected:{id:string;version:number}|undefined;
 async function guard(){
  if(!await active(db,owner,cookie))throw denied();
  current();
 }
 function interrupt(message:string,extra:object={},lookup?:Conversation['lookupRetry']){
  c.lookupRetry=lookup;
  c.seq++;
  c.paused=!!(c.proposal||c.pending||c.target);
  c.aside=instruction;
  const workSummary=aside==='hello'?'已在站内回应问候，没有查询资产或读取附件。':
   aside==='identity'?'已介绍助手能力和保存条件，未访问资产内容。':
   aside==='pause'?'已保留当前会话，本轮未保存或删除内容。':
   intakeRequest?'已检查当前输入，尚缺材料或明确的更新目标。':
   '本轮未写入资产，请按提示继续。';
  return {...view(c),message,interlude:true,localResult:true,workSummary,...extra};
 }
 const local=plain&&!groupId?dialogIntent(instruction):undefined;
 if(local==='ack'||local==='model'||local==='usage'){
  await guard();
  const turns=c.turns??[];
  // Only committed turns have evidence. Leave a gap for an interrupted
  // request, rather than attributing the preceding successful turn to it.
  const previousId=Array.from(c.turnIds).at(-2);
  const prior=retry?turns.slice(0,-1):previousId&&previousId!==turns.at(-1)?.activity?.request?
   [...turns,{}]:turns;
  const message=local==='ack'?'好的。':local==='model'?modelReply():usageReply(instruction,prior);
  const workSummary=local==='ack'?'已收到回应，未更改当前任务。':local==='model'?
   '已按工作台当前配置说明模型使用范围，本轮未请求模型。':'已在站内核对会话调用记录，本轮未请求模型。';
  if(local==='ack'){
   // An acknowledgement keeps the proposal in place, so its projection
   // needs the same source and working-version checks as resume.
   await recheckSources(db,owner,c.sources);
   if(c.target)await readTarget(db,owner,c.target.id,c.target.version);
   await guard();
   c.aside=instruction;c.lookupRetry=undefined;c.seq++;
   return {...view(c),message,interlude:true,localResult:true,fixedGreeting:true,workSummary};
  }
  return interrupt(message,{fixedGreeting:true,workSummary});
 }
 const requested=local==='topic'?topicCommand(instruction):undefined;
 const detail=plain&&!groupId&&c.topic&&!requested?instruction.trim().match(/^(?:(?:请|做成|整理成|类型是|选|就是)\s*)*(AI\s*App|App|AI\s*应用|应用|Prompt|提示词|Skill|技能|工具|Tool|Agent|智能体)\s*(?:资产)?(?:[，,；; ]+\s*((?:用于|用来|用途[是为:：]|主要用于|主要给)[^?？]+))?[。!！]*$/i):undefined;
 if(requested||detail){
  if(occupied&&(!retry||c.target||c.sources.length||c.saved||c.draft?.manual?.length))
   throw new Invalid('当前对话已有材料、预览或编辑目标。请另开新对话创建，原稿已保留。');
  await guard();
  const mask=new Redactions(c.mask);
  mask.learn(instruction);
  const name=mask.clean(requested?.name??c.topic!.name);
  const purpose=mask.clean(requested?.purpose??detail?.[2]??(!requested?c.topic?.purpose:'')??'');
  const kind=requested?.kind??detail?.[1];
  const type=kind==='应用'?'ai_app':requestedType(kind??'');
  c.mask=mask;
  if(!type){
   c.topic={name,purpose};
   return interrupt('已记下主题“'+name+'”。想创建 AI App、Prompt、Skill、Tool 还是 Agent？'+(purpose?'用途已记下。':'也可以一起说明用途。'),
    {suggestions:Object.values(types),workSummary:'已在站内识别创建请求和主题，等待选择资产类型，尚未保存。'});
  }
  const draft=checkedDraft({type,values:{title:name,...(purpose?{summary:purpose,body:purpose}:{})},evidence:[]},[],mask);
  c.last='创建关于'+name+'的'+types[type]+'资产'+(purpose?'，'+purpose:'');
  c.topic=undefined;c.history=[];c.lastAdded=[];c.search=undefined;c.aside=undefined;c.lookupRetry=undefined;
  c.paused=false;c.talk=undefined;c.talkContext=undefined;
  replaceDraft(c,draft);
  return {...view(c),message:'已根据主题整理为 '+types[type]+' 未保存预览。'+(purpose?'请核对名称和用途。':'请在预览中补充用途和正文。'),
   workSummary:'仅根据已提供的主题、类型和用途在站内整理，未查询或保存资产。',localResult:true,suggestions:[]};
 }
 const protectProposal=()=>interrupt('当前预览仍在。请返回原稿继续编辑，或另开对话选择要更新的工作版。本轮未保存。');
 if(aside==='follow'&&mentioned===null){
  await guard();
  return interrupt('请指定原查询组和编号，或重新查找资产。');
 }
 if(!purposeOnly&&c.proposal&&(change?.target&&!retry||existingRequest(instruction)||b.target&&!c.pending)){
  await guard();
  if(inputs.length)throw new Invalid('请先处理当前预览，再带附件选择其他工作版。');
  return protectProposal();
 }
 if(plain&&c.proposal&&c.draft&&!prior&&intent==='follow'&&/怎么用|如何使用|用法|使用方法/.test(instruction)){
  await guard();await recheckSources(db,owner,c.sources);
  if(c.target)await readTarget(db,owner,c.target.id,c.target.version);
  current();
  const body=c.draft.values.body??c.target?.content.body;
  return interrupt(body?.trim()?'当前预览中的使用说明：\n'+c.mask.clean(body).slice(0,600):
   '当前预览没有说明具体用法。你指的是这份预览，还是已有工作版？');
 }
 if(inline){
  await guard();
  phase('plan','已识别明确类型与随附正文，本轮仅在站内整理。');
  const mask=new Redactions(c.mask);
  mask.learn(inline.body);
  const clean=mask.clean(inline.body).replace(/(?:file:\/\/|[A-Za-z]:[\\/]|\/(?:Users|home|private|tmp|var|etc|root)\/)[^\s,;。]+/gi,'【路径】');
  const first=clean.split(/[。!?,;:\n]/)[0].replace(/^(?:请|麻烦)(?:你)?/,'').trim();
  const title=first.length>=2&&!first.includes('【')?Array.from(first).slice(0,40).join(''):'';
  phase('draft','已按指定类型保留正文，正在核对预览字段。');
  const draft=checkedDraft({type:inline.type,values:{title,summary:Array.from(clean).slice(0,180).join(''),body:clean},evidence:[]},[],mask);
  // Restore punctuation only if sanitizing the entire body changed nothing else.
  if(draft.values.body===inline.body.normalize('NFKC'))draft.values.body=inline.body;
  const message=title?'已整理为未保存的预览。名称根据正文首句建议，请核对。':'已整理为未保存的预览，请补充名称。';
  phase('verify');await guard();
  c.topic=undefined;c.mask=mask;c.last=instruction.slice(0,instruction.length-inline.body.length)+draft.values.body;
  c.history=[];c.lastAdded=[];c.search=undefined;c.aside=undefined;c.lookupRetry=undefined;c.paused=false;c.talk=undefined;c.talkContext=undefined;
  replaceDraft(c,draft);
  return {...view(c),message,workSummary:'已在站内按指定类型整理输入正文。'+message,localResult:true,suggestions:[]};
 }
 if(plain&&intakeRequest&&!c.sources.length&&!c.draft&&!c.search&&!c.pending){
  await guard();
  return interrupt('请上传或粘贴要维护的材料，或说明要更新的已有资产。');
 }
 const review=plain&&/^(?:帮我|请)?(?:确认)?(?:保存|保存吧|存为草稿|保存草稿)[。！! ]*$/.test(instruction.trim());
 if(review&&c.paused){
  await guard();return interrupt('尚未保存，请先返回原稿核对差异。');
 }
 if(aside==='pause'||aside==='source'){
  await guard();
  return interrupt(aside==='pause'?'已暂停，本轮没有保存或删除内容。':'请先用 @ 选择一项资产，或粘贴、上传要介绍的材料。');
 }
 if(review&&!c.proposal){
  await guard();return interrupt('当前没有可确认的预览，本轮未保存。');
 }
 if(aside==='resume'||review){
  await guard();
  await recheckSources(db,owner,c.sources);
  if(c.target)await readTarget(db,owner,c.target.id,c.target.version);
  current();
  c.seq++;c.paused=false;c.aside=undefined;c.search=undefined;c.lookupRetry=undefined;
  if(review)return {...view(c),workSummary:'已核对当前预览，等待确认，尚未保存。',review:true,localResult:true,message:'请核对保存目标和差异，确认后才会保存工作版。'};
  return {...view(c),workSummary:c.proposal?'已复核原稿和可用来源，返回当前预览。':'已检查会话，没有可恢复的预览。',review:!!c.proposal,message:c.proposal?'已返回原稿，请核对后再保存。':'当前没有可恢复的预览。'};
 }
 if(aside==='hello'||aside==='identity'){
  await guard();
  return interrupt(aside==='identity'?'我是 AIDataStory 助手，可以帮你查资产、解答问题，也能把材料整理成草稿。保存前会请你确认。':
   /谢/.test(instruction)?'不客气！':'你好，有什么想了解的？',{fixedGreeting:true});
 }
 if(aside){
  phase('search',aside==='follow'?'正在按原查询组和编号检查可见性。':
   aside==='filter'?'正在用原查询词和新范围重新查找。':facts.search);
  const baseline=previousLookup&&prior?{...prior,focus:previousLookup.focus}:prior;
  const result=await lookupStudio(db,owner,instruction,aside,baseline,hits);
  phase('verify',result.matches?.length?facts.verify:'本轮未取得候选项，正在复核登录状态。');
  await guard();
  const {search,edit,copy,message,...extra}=result;
  if(search)activity.lookup=queryKey(search.q);
  if(search?.groupId){
   search.order=groups.find(g=>g.groupId===search.groupId)?.order??(groups.at(-1)?.order??0)+1;
   const updated=groups.map(g=>g.groupId===search.groupId?search:g);
   if(!updated.includes(search))updated.push(search);
   c.groups=updated.slice(-12);
  }
  c.search=search;c.talk=undefined;c.talkContext=undefined;
  // Repeat the resolved selection, not the latest list or the next page.
  // A failed follow-up still belongs to the group that the caller selected.
  const source=search?.groupId??(search?.failed&&aside!=='search'?prior?.groupId:undefined);
  const again=source?{groupId:source,mode:search?.failed||aside==='follow'?aside:'list',focus:baseline?.focus}:undefined;
  if(copy&&!c.proposal&&!c.pending&&!c.sources.length){
   inputs=[{assetId:copy.id,version:copy.version}];
   b={...b,type:copy.type,create:true};
  }else{
   if(!edit)return interrupt(message,{...extra,groupId:search?.groupId,listing:true,scope:search?.scope,filterType:search?.type},again);
   if(c.proposal||c.pending||c.sources.length)return interrupt('当前还有材料或预览，请先返回原稿处理，或新建对话再编辑。');
   selected={id:edit.id,version:edit.version!};
  }
 }
 const talk=retry?c.talkContext:c.talk;
 const continuing=!!talk&&plain&&restyle(instruction);
 const attachedQuestion=!b.type&&(inputs.length>0||c.sources.length>0)&&materialQuestion(instruction);
 const directQuestion=/^(?:请问|如何|怎么|怎样|什么是|为什么|解释|请解释|能否|哪个|哪两|what |how |why )|(?:怎么写|如何写|[?？])[。！! ]*$/.test(instruction.trim());
 const question=!!materialFollow||directQuestion||attachedQuestion;
 const topic=plain&&attachedQuestion&&materialTopic(instruction);
 // A retry of an independent aside must never acquire the previous attachments.
 // Implicit topic matches can help local retrieval, but cannot expand a model request.
 const related=retry?!c.aside&&!!c.lastAdded?.length:(c.local||b.remote!==true)&&topic&&topic.length>=2&&!c.paused&&
  c.sources.some(s=>s.pages.some(p=>p.text.normalize('NFKC').toLowerCase().replace(/\s/g,'').includes(topic)));
 const independent=plain&&!materialFollow&&(continuing||question&&!related&&!/这[个份张项]|上面|刚才|文中|附件|材料|里面|预览|原文|第.+页|文档|图中|它|当前|文件|正文/i.test(instruction));
 if(c.paused&&!independent){
  await guard();return interrupt('原稿仍在，请先返回原稿核对。');
 }
 const replace=inputs.length>0&&/(?:换用|改用|只用|仅用|换成|替换为)(?:这(?:次|份|个|张)?|刚|新|上传的|附上的|选择的|当前|本轮)*(?:附件|文件|文档|材料|PDF|图片)(?:为准)?/i.test(instruction.replace(/\s/g,''));
 // A literal from an earlier turn belongs only to its displayed candidates.
 // A new named request replaces that selection instead of inheriting its patch.
 const choices=c.pending?.choices;
 if(choices&&!independent&&(!change?.target||b.target!==undefined)){
  const pick=record(b.target??{});
  if(inputs.length||b.type||b.create||b.removeSource||instruction!=='更新所选工作版'||
     !choices.some(item=>item.id===pick.id&&item.version===pick.version))throw stale();
 }
 const text=(!independent&&!replace&&!change?.target&&c.pending?.text)||instruction;
 if(!text&&!inputs.length&&!c.sources.length)throw new Invalid('请输入要求或添加材料。');
 const mask=new Redactions(c.mask);
 mask.learn(text);
 const wasAnonymous=c.anonymous;
 const anonymous=c.anonymous||/匿名|去掉客户|客户名.*(?:拿掉|去掉|删除)|隐去名称|移除客户/.test(text);
 if(anonymous)anonymize(c,mask);
 // A labelled transcription is user text. Only the trailing instruction
 // selects the type, and a retry reuses the existing text source.
 const transcription=!inputs.length&&!c.pending&&c.sources.some(s=>s.kind==='image'&&!s.pages.length)?
  text.match(/^(?:图中(?:的)?文字|图中数据|图片文字|手填文字)\s*[:：]\s*([\s\S]+?[。！？；;\n])\s*((?:请|帮我|据此|根据以上|用这些|把这些|整理|生成|创建|提炼)[^。！？\n]*[。！？]?)$/):null;
 const command=transcription?.[2]??text;
 const edit=command===instruction?change:!inputs.length?fieldEdit(command):undefined;
 const type=purposeOnly?c.target!.type:edit?requestedType('',b.type)??c.target?.type??c.draft?.type:
  requestedType(command,b.type)??(replace?c.draft?.type:c.pending?.type);
 if(transcription&&type&&!retry)inputs=[{text:transcription[1]}];
 const split=!replace&&!!c.draft&&type==='skill'&&/拆|单独|另存/.test(text);
 const chosen=b.target===undefined?selected:record(b.target);
 const separate=split||b.create===true||!!(c.target&&type&&type!==c.target.type);
 let target=separate?undefined:c.target;
 if(chosen){
  if(!Number.isSafeInteger(chosen.version))throw stale();
  target=await readTarget(db,owner,idOf(chosen.id),Number(chosen.version));
  if(type&&target.type!==type)throw new Invalid('目标类型不同，请重新选择。');
 }
 if(edit?.target&&target&&target.title!==edit.target)throw stale();
 const locating=!target&&!separate&&(!!edit?.target||!!c.pending&&!replace||existingRequest(command));
 const drop=b.removeSource===undefined?undefined:idOf(b.removeSource);
 if(drop&&!c.sources.some(s=>s.id===drop))throw stale();
 const reset=replace||!!drop;
 let sources=replace?[]:c.sources.filter(s=>s.id!==drop);
 if(sources.length+inputs.length>5)throw new Invalid('本次对话最多同时引用五份材料。');
 // Learn from raw, authorized fields before cleaning a label can destroy
 // its relationship to the following value. Also cover partial edits on an
 // existing target, where label and value may come from different versions.
 const sameDraft=!reset&&(!chosen||chosen.id===c.target?.id);
 const base=target&&fromTarget(target);
 if(base)learnDraft(mask,base.type,base.values);
 if(sameDraft&&c.draft){
  learnDraft(mask,c.draft.type,c.draft.values);
  if(base?.type===c.draft.type)learnDraft(mask,base.type,{...base.values,...c.draft.values});
 }
 const privateReference=sources.some(s=>s.kind==='asset')||inputs.some(x=>'assetId' in x);
 // A reference may also survive in an earlier proposal or undo record.
 if(privateReference||reference&&!plain)c.local=true;
 const revision=field(b.revision);
 const key=process.env.ARK_API_KEY?.trim();
 const remoteAllowed=!edit&&!implicit&&!reference&&!selected&&!mode&&!!key&&!locating&&!c.local&&!privateReference&&b.remote===true;
 if(remoteAllowed)run.consent=revision;
 let sent=false;
 const check=async(conn:Db)=>{
  current();
  if(!await active(conn,owner,cookie))throw denied();
  if(sent||remoteAllowed){
   const policy=await preference(conn,owner);
   if(c.local||policy.state!=='allowed'||policy.revision!==revision)throw denied();
  }
  await recheckSources(conn,owner,sources);
  if(target)await readTarget(conn,owner,target.id,target.version);
  current();
 };
 const verify=()=>db.serialized!('capture:'+owner,check);
 await verify();
 let calls=0;
 const declineImage=/(?:别|不要|禁止|无需|勿|停止|取消|拒绝|不能|不可)(?:再|继续|自动)?识别/.test(instruction.replace(/\s/g,''));
 const remote:Remote={calls:activity.calls,signal,phase,imageAllowed:b.imageAllowed===true&&!declineImage,
  delta:async chunk=>{
   await verify();current();
   emit({event:'delta',text:mask.clean(chunk)});
  }};
 if(remoteAllowed)remote.send=async (body,stage)=>{
  await verify();
  const input=record(body).input;
  if(Array.isArray(input)&&Array.isArray(record(input[0]).content)&&
    (!remote.imageAllowed||!inputs.some(x=>typeof x.filename==='string'&&/\.png$/i.test(x.filename))))throw denied();
  if(++calls>24)throw new StudioError(429,'本轮请求较多，请缩小范围。');
  const response=await dispatch(db,owner,cookie,revision,()=>{
   current();if(c.local)throw denied();
   sent=true;
   activity.calls.push({stage,standard:record(body).model===arkModel});
   return fetch(arkEndpoint,{method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(45000)]),
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(body)});
  });
  current();
  if(response.status===403)throw denied();
  return response;
 };
 if(independent){
  const reply=await planTurn({text:mask.clean(instruction),sources:[],history:continuing?[talk]:[],action:'answer'},remote);
  await verify();current();
  c.search=undefined;c.talkContext=continuing?talk:undefined;c.talk={user:mask.clean(instruction),assistant:mask.clean(reply.message)};
  return interrupt(mask.clean(reply.message),{workSummary:reply.local?(sent?'授权模型未返回完整答复。':'当前仅能在站内处理。')+'可改为查找资产或补充可读材料。':
   continuing?'已将上一轮问答作为改写上下文，授权模型未使用附件或预览。':'已识别为独立提问，仅将本轮问题交给授权模型，未带入预览或附件。',localResult:reply.local,suggestions:reply.suggestions});
 }
 // Retry uses the previous turn's extracted text, never the image pixels.
 const inherited=retry?c.lastAdded:!reset?c.pending?.addedSourceIds:undefined;
 const addedSourceIds=(inherited??[]).filter(id=>sources.some(s=>s.id===id));
 if(inputs.length){
  phase('read');
  const added=await readSources(db,owner,inputs as Input[],mask,remote,sources);
  current();
  const readable=added.filter(s=>s.pages.length).length,unreadable=added.length-readable;
  if(added.length)emit({event:'phase',stage:'read',readable,unreadable,
   summary:(readable?'已读取'+pageList(added,sources.length)+'。':'')+
    (unreadable?unreadable+' 份材料无可用文字，请补充内容。':''),
   message:readable+' 份材料可读'+(unreadable?'，'+unreadable+' 份未读取':'')+'。'});
  if(transcription&&type&&added[0]?.kind==='text')added[0].name='用户输入';
  addedSourceIds.push(...added.map(s=>s.id));
  sources=sources.concat(added);
 }
 if(sources.reduce((total,s)=>total+s.pages.reduce((n,p)=>n+p.text.length,0),0)>240000||
    sources.reduce((total,s)=>total+s.pages.length,0)>500)throw new Invalid('合计超过 500 页或 24 万字，请分开处理。');
 sources=scrub(sources,mask);
 const clean=mask.clean(text.replace(/去掉客户名称|去掉客户名|移除客户名称/g,'匿名化'));
 const previous=sameDraft?cleanDraft(c.draft,mask):undefined;
 const history=incoming||!sameDraft?[]:c.history.map(h=>({user:mask.clean(h.user),assistant:mask.clean(h.assistant)}));
 const requestTarget=target&&cleanDraft(fromTarget(target),mask);
 const added=sources.filter(s=>addedSourceIds.includes(s.id));
 const missing=added.filter(s=>s.kind==='image'&&!s.pages.length);
 const withheld=missing.some(s=>s.withheld);
 const restricted=c.local||declineImage||b.remote!==true;
 const imageNotice=withheld?(restricted?'图片未发送。可以直接输入图中文字。':
  '本次未授权识图，图片未发送。可以直接输入图中文字，或在发送时勾选本次图片识别。'):
  missing.length?'未能可靠识别图片，请补充文字或数据。':'';
 const prefixNotice=withheld?'图片未发送，本次未读取图片。仅使用可读内容。':imageNotice;
 const locate=async(query:string)=>{
  if(c.proposal){await verify();return protectProposal();}
  phase('search');
  const found=await findTargets(db,owner,edit?.target??query.slice(0,240),type);
  const items=edit?.target?found.filter(item=>item.title===edit.target):found;
  await verify();current();
  c.pending={text:clean,type,addedSourceIds,choices:edit?.target?items.map(({id,version})=>({id,version})):undefined};
  c.sources=sources;c.mask=mask;c.seq++;c.proposal=undefined;
  const message=items.length?'请选择要更新的工作版。':edit?.target?
   '没有找到同名且可编辑的工作版。请核对名称并重新说明修改要求。':'没有找到可编辑的工作版。请换个名称，或选择新建。';
  return {...view(c),workSummary:'已按可编辑范围查找，找到 '+items.length+' 项候选。请核对目标。',targets:items,imageNotice:!!imageNotice,message:prefixNotice+message};
 };
 if(locating&&!question)return locate(text.match(/[《「“"]([^》」”"]+)[》」”"]/)?.[1]??'');
 // A request to inspect only missing images has no observations to plan from.
 const imageOnly=missing.length>0&&missing.length===added.length&&
  (!clean||(/图|照片|识别|OCR/i.test(clean)&&!/[：:\n]|整理|生成|修改|提炼|创建|补充|追加|改为|更新/.test(clean)));
 // Keep the direct answer path for explicit questions and typed contexts.
 // Otherwise let the planner resolve the material question after authorization.
 const questionAction=implicit||directQuestion||type||target?'answer':undefined;
 if(purposeOnly&&(!added.length||missing.length))throw new Invalid('缺少可核对的新材料。请核对并补充用途，原稿已保留。');
 const result=imageOnly?{plan:{action:'clarify' as const},message:'',local:true,suggestions:[],draft:undefined}:await planTurn({
  text:transcription&&type?mask.clean(command):clean,sources:purposeOnly?added:sources,addedSourceIds,
  previous,target:requestTarget,type:type??target?.type,history,purposeOnly,
  action:question&&!existingRequest(command)?questionAction:target?'update':separate?'create':undefined},remote);
 if(result.draft)phase('verify');
 await verify();current();
 if(result.plan.action==='update'&&!target&&!separate)return locate(result.plan.query??'');
 if(result.plan.action==='search'){
  if(inputs.length){c.sources=sources;c.mask=mask;}
  return interrupt('请告诉我想找的资产关键词。');
 }
 const draft=result.draft&&checkedDraft(result.draft,sources,mask);
 if(draft&&((type&&type!==draft.type)||(target&&target.type!==draft.type)))throw new Invalid('资产类型不一致，请核对目标。');
 if(purposeOnly&&(!draft?.values.summary||!draft.evidence.some(e=>e.field==='summary'&&addedSourceIds.includes(e.source))))
  throw new Invalid('材料中未找到明确且一致的用途，已保留原稿。请核对用途或补充说明。');
 if(draft&&previous?.type===draft.type&&!drop&&!split&&!separate){
  // An attachment is not authority to replace a manual field. The owner
  // can still edit it directly or request the change in a follow-up.
  const protectManual=addedSourceIds.length>0&&!anonymous;
  draft.manual=previous.manual?.filter(k=>protectManual||!Object.hasOwn(draft.values,k)||
   draft.values[k as keyof Draft['values']]===previous.values[k as keyof Draft['values']]);
  for(const key of draft.manual??[]){
   const k=key as keyof Draft['values'];
   if(!anonymous&&c.draft?.values[k]!==undefined)draft.values[k]=c.draft.values[k];
   draft.evidence=draft.evidence.filter(e=>e.field!==k);
  }
  // A delta may omit unchanged fields. Keep their checked references
  // only when the current projection still contains the quote.
  const cited=new Set(draft.evidence.map(e=>e.field));
  draft.evidence.push(...previous.evidence.filter(e=>!cited.has(e.field)&&!draft.manual?.includes(e.field)&&
   (!Object.hasOwn(draft.values,e.field)||draft.values[e.field]===previous.values[e.field])&&
   sources.some(s=>s.id===e.source&&s.pages.some(p=>p.page===e.page&&p.text.includes(e.quote)))
  ).slice(0,60-draft.evidence.length));
  draft.values={...previous.values,...draft.values};
  // Keep punctuation, whitespace, hand edits and protected values byte-for-byte.
  if(purposeOnly)draft.values={...c.draft!.values,summary:draft.values.summary};
  else if(edit&&!anonymous)draft.values={...c.draft!.values,[edit.field]:draft.values[edit.field]};
 }
 await verify();current();
 c.aside=undefined;c.lookupRetry=undefined;c.paused=false;c.search=undefined;c.talk=undefined;c.talkContext=undefined;
 if(selected)c.local=true;
 // Model context is redacted and Unicode-normalized. An append must not
 // rewrite an existing paragraph. Restore it only in the owner's local view.
 const prefix=previous?.values.body??requestTarget?.values.body;
 const original=previous?.values.body!==undefined?c.draft?.values.body:target?.content.body;
 if(!anonymous&&draft?.values.body&&prefix&&original&&
    (draft.values.body===prefix||draft.values.body.startsWith(prefix+'\n'))){
  draft.values.body=original+draft.values.body.slice(prefix.length);
 }
 if(draft&&previous?.type===draft.type&&previous.values.url&&draft.values.url===previous.values.url&&!anonymous&&c.draft?.values.url)
  draft.values.url=c.draft.values.url;
 if(split&&c.draft){
  c.parent={title:mask.clean(c.draft.values.title||'原稿'),assetId:c.target?.id};
  c.origin={draft:cleanDraft(c.draft,mask)!,target:c.target,undo:c.undo};
 }
 if(anonymous){
  if(!wasAnonymous)c.previous=undefined;
  c.anonymous=true;
  if(c.parent)c.parent.title=mask.clean(c.parent.title);
  if(c.origin)c.origin.draft=cleanDraft(c.origin.draft,mask)!;
 }
 if(reset){c.draft=undefined;c.previous=undefined;c.origin=undefined;c.parent=undefined;c.proposal=undefined;}
 if(target?.id!==c.target?.id)c.undo=undefined;
 c.topic=undefined;c.sources=sources;c.mask=mask;c.last=clean;c.lastAdded=addedSourceIds;c.pending=undefined;
 const verification=!result.local&&result.check;
 const supplement=verification?'\n站内核对\n'+(verification.refs.length?verification.text:
  '本次回答使用的材料片段中没有定位到直接依据，请对照原文。'):'';
 const message=(imageOnly?imageNotice:prefixNotice)+mask.clean(result.message+supplement);
 c.history=[...history,{user:clean,assistant:message}].slice(-12);
 if(draft){
  protectBody(target,draft.values.body);
  c.target=target;
  replaceDraft(c,draft);
  if(anonymous&&!wasAnonymous||split||separate||chosen||c.previous?.type!==draft.type)c.previous=undefined;
 }else{
  if(chosen){
   c.target=target;c.draft=undefined;c.proposal=undefined;c.previous=undefined;c.confirmation=undefined;
  }
  c.seq++;
 }
 return {...view(c),workSummary:resultWork(sources,result,draft,c.local,sent,previous),review:!!selected&&!!draft,message,imageNotice:!!imageNotice,localResult:result.local,suggestions:result.suggestions.map(s=>mask.clean(s)).slice(0,3)};
}
