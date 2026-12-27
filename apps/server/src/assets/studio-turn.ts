import type {Db} from '../db.js';
import {active,dispatch,preference} from './chat-consent.js';
import {arkEndpoint} from './assist.js';
import {field,Invalid,record,Redactions} from './extract-review.js';
import {requestedType,existingRequest} from './studio-intent.js';
import {readSources,recheckSources,searchReferences} from './studio-sources.js';
import {findTargets,readTarget} from './studio-storage.js';
import {planTurn} from './studio-planner.js';
import {checkedDraft,cleanDraft,denied,fromTarget,idOf,replaceDraft,stale,view,type Conversation,type Run} from './studio-state.js';
import {learnDraft,StudioError,type Input,type Remote,type Source,type Draft} from './studio-protocol.js';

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
type Options={db:Db;cookie?:string;conversation:Conversation;run:Run;body:Record<string,unknown>;emit:(event:object)=>void};
export async function studioTurn({db,cookie,conversation:c,run,body:b,emit}:Options){
 const {owner}=c;
 const signal=AbortSignal.any([run.controller.signal,AbortSignal.timeout(145000)]);
 const current=()=>{
  signal.throwIfAborted();
  if(c.run!==run||c.expires<=Date.now())throw stale();
 };
 const submitted=b.inputs===undefined?[]:b.inputs;
 if(!Array.isArray(submitted)||submitted.length>5||submitted.some(x=>!x||typeof x!=='object'))throw new Invalid('请一次选择最多五份材料。');
 let inputs=submitted;
 const retry=b.regenerate===true;
 if(retry&&(!c.last||inputs.length))throw stale();
 const instruction=retry?c.last!:field(b.text,40000);
 const replace=inputs.length>0&&/(?:换用|改用|只用|仅用|换成|替换为)(?:这(?:次|份|个|张)?|刚|新|上传的|附上的|选择的|当前|本轮)*(?:附件|文件|文档|材料|PDF|图片)(?:为准)?/i.test(instruction.replace(/\s/g,''));
 const text=(!replace&&c.pending?.text)||instruction;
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
 const type=requestedType(command,b.type)??(replace?c.draft?.type:c.pending?.type);
 if(transcription&&type&&!retry)inputs=[{text:transcription[1]}];
 const split=!replace&&!!c.draft&&type==='skill'&&/拆|单独|另存/.test(text);
 const chosen=b.target===undefined?undefined:record(b.target);
 const separate=split||b.create===true||!!(c.target&&type&&type!==c.target.type);
 let target=separate?undefined:c.target;
 if(chosen){
  if(!Number.isSafeInteger(chosen.version))throw stale();
  target=await readTarget(db,owner,idOf(chosen.id),Number(chosen.version));
  if(type&&target.type!==type)throw new Invalid('目标类型不同，请重新选择。');
 }
 const locating=!target&&!separate&&(!!c.pending&&!replace||existingRequest(command));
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
 if(privateReference)c.local=true;
 const revision=field(b.revision);
 const key=process.env.ARK_API_KEY?.trim();
 const remoteAllowed=!!key&&!locating&&!c.local&&!privateReference&&b.remote===true;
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
 const remote:Remote={signal,imageAllowed:b.imageAllowed===true&&!declineImage,
  delta:async chunk=>{
   await verify();current();
   emit({event:'delta',text:mask.clean(chunk)});
  }};
 if(remoteAllowed)remote.send=async body=>{
  await verify();
  const input=record(body).input;
  if(Array.isArray(input)&&Array.isArray(record(input[0]).content)&&
    (!remote.imageAllowed||!inputs.some(x=>typeof x.filename==='string'&&/\.png$/i.test(x.filename))))throw denied();
  if(++calls>24)throw new StudioError(429,'本轮请求较多，请缩小范围。');
  const response=await dispatch(db,owner,cookie,revision,()=>{
   current();if(c.local)throw denied();
   sent=true;
   return fetch(arkEndpoint,{method:'POST',redirect:'error',signal:AbortSignal.any([signal,AbortSignal.timeout(45000)]),
    headers:{Authorization:'Bearer '+key,'Content-Type':'application/json'},body:JSON.stringify(body)});
  });
  current();
  if(response.status===403)throw denied();
  return response;
 };
 // Retry uses the previous turn's extracted text, never the image pixels.
 const inherited=retry?c.lastAdded:!reset?c.pending?.addedSourceIds:undefined;
 const addedSourceIds=(inherited??[]).filter(id=>sources.some(s=>s.id===id));
 if(inputs.length){
  emit({event:'phase',message:'正在读取材料…'});
  const added=await readSources(db,owner,inputs as Input[],mask,remote,sources);
  if(transcription&&type&&added[0]?.kind==='text')added[0].name='用户输入';
  addedSourceIds.push(...added.map(s=>s.id));
  sources=sources.concat(added);
 }
 if(sources.reduce((total,s)=>total+s.pages.reduce((n,p)=>n+p.text.length,0),0)>240000||
    sources.reduce((total,s)=>total+s.pages.length,0)>500)throw new Invalid('合计超过 500 页或 24 万字，请分开处理。');
 sources=scrub(sources,mask);
 const clean=mask.clean(text.replace(/去掉客户名称|去掉客户名|移除客户名称/g,'匿名化'));
 const previous=sameDraft?cleanDraft(c.draft,mask):undefined;
 const history=!sameDraft?[]:c.history.map(h=>({user:mask.clean(h.user),assistant:mask.clean(h.assistant)}));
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
  const items=await findTargets(db,owner,query.slice(0,240),type);
  await verify();current();
  c.pending={text:clean,type,addedSourceIds};c.sources=sources;c.mask=mask;c.seq++;c.proposal=undefined;
  return {...view(c),targets:items,imageNotice:!!imageNotice,message:prefixNotice+(items.length?'请选择要更新的工作版。':'没有找到可编辑的工作版。请换个名称，或选择新建。')};
 };
 if(locating)return locate(text.match(/[《「“"]([^》」”"]+)[》」”"]/)?.[1]??'');
 emit({event:'phase',message:remoteAllowed?'正在整理…':'正在站内整理…'});
 // A request to inspect only missing images has no observations to plan from.
 const imageOnly=missing.length>0&&missing.length===added.length&&
  (!clean||(/图|照片|识别|OCR/i.test(clean)&&!/[：:\n]|整理|生成|修改|提炼|创建|补充|追加|改为|更新/.test(clean)));
 const result=imageOnly?{plan:{action:'clarify' as const},message:'',local:true,suggestions:[],draft:undefined}:await planTurn({text:transcription&&type?mask.clean(command):clean,sources,addedSourceIds,previous,target:requestTarget,type:type??target?.type,history,
  action:target?'update':separate?'create':undefined},remote);
 await verify();current();
 if(result.plan.action==='update'&&!target&&!separate)return locate(result.plan.query??'');
 const matches=result.plan.action==='search'?await searchReferences(db,owner,field(result.plan.query,240)):undefined;
 const draft=result.draft&&checkedDraft(result.draft,sources,mask);
 if(draft&&((type&&type!==draft.type)||(target&&target.type!==draft.type)))throw new Invalid('资产类型不一致，请核对目标。');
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
 }
 await verify();current();
 // Model context is redacted and Unicode-normalized. An append must not
 // rewrite an existing paragraph. Restore it only in the owner's local view.
 const prefix=previous?.values.body??requestTarget?.values.body;
 const original=previous?.values.body!==undefined?c.draft?.values.body:target?.content.body;
 if(!anonymous&&draft?.values.body&&prefix&&original&&
    (draft.values.body===prefix||draft.values.body.startsWith(prefix+'\n'))){
  draft.values.body=original+draft.values.body.slice(prefix.length);
 }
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
 c.sources=sources;c.mask=mask;c.last=clean;c.lastAdded=addedSourceIds;c.pending=undefined;
 const message=(imageOnly?imageNotice:prefixNotice)+mask.clean(result.message);
 c.history=[...history,{user:clean,assistant:message}].slice(-12);
 if(draft){
  c.target=target;
  replaceDraft(c,draft);
  if(anonymous&&!wasAnonymous||split||separate||chosen||c.previous?.type!==draft.type)c.previous=undefined;
 }else{
  if(chosen){
   c.target=target;c.draft=undefined;c.proposal=undefined;c.previous=undefined;c.confirmation=undefined;
  }
  c.seq++;
 }
 return {...view(c),message,imageNotice:!!imageNotice,matches,localResult:result.local,suggestions:result.suggestions.map(s=>mask.clean(s)).slice(0,3)};
}
