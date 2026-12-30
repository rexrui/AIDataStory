import {dialogIntent,inlineCommand,freshAttachment,explicitCreation} from './studio-dialog.mjs';
import {documentCard,fieldLabel} from './studio-document.mjs';
import {refusesRemote} from './material-policy.mjs';
import {materialIntent} from './chat-material.mjs';
const el=(tag,text='',cls='')=>Object.assign(document.createElement(tag),{textContent:text,className:cls});
const btn=(label,onclick,cls='')=>Object.assign(el('button',label,cls),{type:'button',onclick});
const uuid=()=>crypto.randomUUID();
const picture=f=>/\.(?:png|jpe?g|webp)$/i.test(f.name);
async function convert(file){
 let blob=file,filename=file.name;
 if(picture(file)){
  const image=await createImageBitmap(file);
  try{
   const canvas=document.createElement('canvas'),{width,height}=image;
   if(Math.max(width,height)>4096||width*height>4194304)throw Error('请先裁剪图片，单边不超过 4096，最多 419 万像素。');
   canvas.width=width;canvas.height=height;
   const ctx=canvas.getContext('2d');
   ctx.fillStyle='#fff';ctx.fillRect(0,0,width,height);ctx.drawImage(image,0,0);
   blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
   filename=filename.replace(/\.[^.]+$/,'.png');
  }finally{image.close();}
 }
 if(!blob||blob.size>20*1024*1024)throw Error('文件转换后超限，请缩小后重试。');
 const data=await new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(reader.result.split(',')[1]);
  reader.onerror=()=>reject(Error('读取失败，请重新选择文件。'));
  reader.readAsDataURL(blob);
 });
 return {filename,data};
}
// Hash the actual wire representation, including consent, sequence and target.
// Do not keep encoded files in application state or expand a whole file as arguments.
function encodePart(bytes){
 if(bytes.toBase64)return bytes.toBase64();
 let binary='';
 for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
 return btoa(binary);
}
export async function sendStudioTurn(payload,{post,signal,progress,resume,describe}){
 const wire=new TextEncoder().encode(JSON.stringify(payload));
 const timeout=ms=>AbortSignal.any([signal,AbortSignal.timeout(ms)]);
 const size=131072;
 if(wire.length>28*1024*1024)throw Object.assign(Error('请求超过 28 MiB，请拆分材料。'),{status:413});
 signal.throwIfAborted();
 if(wire.length<=196608&&!resume)return post('turn',payload,timeout(155000));
 const {protocol,csrf,account,chatId,seq,requestId,remote,revision}=payload;
 const digest=await crypto.subtle.digest('SHA-256',wire);
 const sha256=Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('');
 const manifest={protocol,csrf,account,chatId,seq,requestId,remote,revision,transfer:1,bytes:wire.length,sha256};
 const total=Math.ceil(wire.length/size);
 if(resume&&(sha256!==resume.sha256||!Number.isSafeInteger(resume.next)||resume.next<0||resume.next>total))
  throw Object.assign(Error('材料或授权已变化，请核对后重新发送。'),{status:400});
 describe({sha256,total});
 for(let index=resume?.next??0;index<total;index++){
  signal.throwIfAborted();
  progress('正在上传材料 · 已确认 '+index+'/'+total+' 片');
  const data=encodePart(wire.subarray(index*size,(index+1)*size));
  const ack=await post('part',{...manifest,index,data},timeout(30000));
  if(ack?.requestId!==requestId||ack.next!==index+1)
   throw Error('未收到匹配的分片确认，请先核对本轮结果。');
 }
 signal.throwIfAborted();
 progress('已上传 '+total+'/'+total+' 片，等待处理确认');
 return post('complete',manifest,timeout(155000));
}

// Only definite rejections permit a new submission without a receipt check.
export function checkTurnResponse(response){
 const {status}=response;
 if(response.ok)return response;
 const reason={
  413:'请求过大，未受理。请压缩或拆分材料后发送。',
  429:'请求过于频繁，请稍后重试。',
  408:'接收请求超时，请先核对本轮结果。',
  502:'服务暂时不可用，请先核对本轮结果。',
  504:'等待服务响应超时，请先核对本轮结果。'
 }[status];
 if(reason||status>=500)throw Object.assign(Error(reason||'服务响应异常，请先核对本轮结果。'),
  {status:status===413||status===429?status:undefined});
}
export async function readEvents(response,receive){
 if(!response.body)throw Error('未收到回复内容，请先核对本轮结果。');
 const decoder=new TextDecoder('utf-8',{fatal:true}),reader=response.body.getReader();
 let buffer='',result;
 try{
  for(;;){
   const {done,value}=await reader.read();
   try{buffer+=decoder.decode(value,{stream:!done});}
   catch{throw Error('回复编码异常，请先核对本轮结果。');}
   const lines=buffer.split('\n');buffer=done?'':lines.pop();
   for(const line of lines){
    if(!line.trim())continue;
    let data;
    try{data=JSON.parse(line);}catch{throw Error('回复中断，未能读完本轮内容。');}
    if(!data?.event||result)throw Error('回复格式异常，请重新核对。');
    if(data.event==='error')throw Object.assign(Error(data.error||'本轮处理未完成。'),{status:data.status,workSummary:data.workSummary});
    if(data.event==='done')result=data;
    else receive(data);
   }
   if(done)break;
  }
 }finally{reader.releaseLock();}
 if(!result)throw Error('回复中断，未收到本轮结果。');
 return result;
}

// Aborting can restore type=submit before the browser runs click activation.
// Cancel activation synchronously, including keyboard and touch-generated clicks.
export function stopActivation(stop){
 return event=>{event.preventDefault();stop();};
}

// A local-only instruction is not permission to ignore a separate reading veto.
function refusesReading(line){
 return /禁读|(?:不|别|勿|禁止|拒绝|停止|无需|严禁|不得|禁)[^,。;!?]{0,12}(?:读(?:取|入|附件|文件|材料|[。!?,;、]|$)|阅读|识别|看(?:附件|文件|材料)|解析|提取|使用(?:附件|文件|材料))/.test(line);
}
export function blocksSubmission(text){
 const line=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
 return /本机|本地|离线|不出端|当前设备|此设备|设备端|端侧|local(?:ly)?only|onlylocal|offline|ondevice|(?:don['’]?t|donot|never|stop|disable|block|cancel|prevent)upload/i.test(line)||
  /(?:不|别|勿|禁|拒绝|停止|无需|避免|取消)[^,。;!?]{0,12}(?:上传|提交)/.test(line);
}
// Only classify an independent no-save clause. Permission and transport
// still inspect the complete, unmodified request.
export function attachmentQuestion(text){
 const line=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
 if(refusesReading(line)||refusesRemote(text))return false;
 const question=line.replace(/(^|[,。;!?、])(?:请)?(?:先|暂时)?(?:别|不要|不必|无需|勿|不)保存(?:为草稿|草稿)?(?=[,。;!?、]|$)/g,'$1');
 return line!==question&&/怎么|如何|多少|什么|哪些|为何|为什么|哪一|几天|算式|口径|[?]/.test(question)&&
  !/不|禁|拒绝|取消|别|勿|无需|避免|停止|donot|保存|导入|提炼|生成|创建|整理|改名/i.test(question);
}
// Resolve the selected group on submission, not on each IME keystroke.
// In particular, clearing a prefill to retype its ordinal isn't a new turn.
export function followsSelection(text,ref){
 const line=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
 if(ref==='比较前两个')return line.includes(ref);
 if(!/第(?:\d+|[一二两三四五六七八九十]+)(?:个|条|项|份|款|$)/.test(line))return false;
 if(/第(?:\d+|[一二两三四五六七八九十]+)(?:个|条|项|份|款)?(?:环节|步骤|功能|段|页|文件|附件|材料|问题|指标|字段|条件|参数|任务|例子)/.test(line))return false;
 return dialogIntent(line)==='follow'&&!/最早|最近那组|上(?:一)?组|第一组|第[一二三四五六七八九十\d]+组/.test(line);
}
export function quickEntry(text){
 return !!inlineCommand(text);
}
export function localProposalType(text){
 const line=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
 if(refusesReading(line)||/(?:不|别|勿|禁止|拒绝|取消|停止|无需|严禁|不得)(?:要|能|再|继续|允许|用|去|帮我|把材料|对材料)*(?:处理|使用|整理|生成|转成|建卡|沉淀|提炼|改成)/.test(line))return null;
 const match=line.match(/(?:不对|转成|改成|沉淀|我要|生成|提炼|整理[成为]).*?(?:AI)?(App|Skill|提示词|智能体|工具)/i);
 if(match)return {app:'ai_app',skill:'skill',提示词:'prompt',工具:'tool',智能体:'agent'}[match[1].toLowerCase()];
}
export function workLabel({workSummary,elapsedMs},clock='服务用时'){
 const title=workSummary?'查看处理依据':'查看处理过程';
 return title+(Number.isFinite(elapsedMs)&&elapsedMs>=1000?' · '+clock+' '+Math.floor(elapsedMs/1000)+' 秒':'');
}
function instantGreeting(text,elapsedMs){
 return elapsedMs>=0&&elapsedMs<1000&&['hello','identity'].includes(dialogIntent(text));
}
// Treat model output as text. Only fixed elements are created; links and HTML
// never become active, and copying uses the original answer without controls.
function renderReply(target,source){
 const fragment=document.createDocumentFragment();
 let block,list;
 function inline(element,text){
  for(const part of text.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/gu)){
   if(part.startsWith('**')&&part.endsWith('**')&&part.length>4)element.append(el('strong',part.slice(2,-2)));
   else if(part.startsWith('`')&&part.endsWith('`')&&part.length>2)element.append(el('code',part.slice(1,-1)));
   else element.append(part);
  }
 }
 for(const line of source.split(/\r?\n/u)){
  if(line.startsWith('```')){
   if(block)block=null;
   else{block=el('pre');fragment.append(block);}
   list=null;continue;
  }
  if(block){block.append(line+'\n');continue;}
  const item=/^([-*]|\d+\.)\s+(.+)/u.exec(line);
  if(item){
   const kind=item[1].endsWith('.')?'ol':'ul';
   if(list?.localName!==kind){list=el(kind);fragment.append(list);}
   const row=el('li');inline(row,item[2]);list.append(row);continue;
  }
  list=null;
  const heading=/^#{1,4}\s+(.+)/u.exec(line);
  const row=el(heading?'h4':'div');inline(row,heading?.[1]??line);
  if(!line)row.append(el('br'));
  fragment.append(row);
 }
 target.replaceChildren(fragment);
}
export function mountStudio({dialog,entry,log,account,csrf,ready,notice,run,legacy,beforeNavigate}){
 const get=s=>dialog.querySelector(s),room=get('.chat-room'),picker=get('.material-picker');
 const send=get('[type=submit]'),bottom=get('.chat-bottom'),attach=get('.material-attach');
 const queue=el('div','','studio-queue'),menu=el('section','','studio-picker'),panel=el('aside','','studio-panel');
 const feed=el('div','','studio-feed'),actions=el('div','','studio-actions');
 bottom.insertBefore(queue,get('.material-file'));bottom.prepend(menu);room.append(panel);
 menu.hidden=panel.hidden=true;
 let batch=[],state,documentView,flight,locked=false,restricted=false,epoch=0,selected=false,search=0,scrolled=false;
 const hasFile=()=>batch.length>0;
 const active=()=>!!state||!!feed.childElementCount;
 const key=()=>({chatId:state.chatId,seq:state.seq,proposalId:state.proposalId});
 const submit=(op,body,signal)=>fetch('/workspace/assistant/studio/'+op,{method:'POST',redirect:'error',cache:'no-store',signal,
  headers:{'Content-Type':'application/json'},body:JSON.stringify(op==='local'?{csrf,chatId:body.chatId}:{csrf,protocol:3,account,...body})});
 async function post(op,data={},signal=AbortSignal.timeout(30000)){
  const response=await submit(op,data,signal);
  if(op==='part'||op==='complete'||op==='turn'){
   if(op==='part'&&response.status===413&&data.index===0)
    throw Object.assign(Error('服务未接收附件，文件已保留。请确认服务版本或缩小文件后重试。'),{status:413,firstRejected:true});
   if(response.status===404&&['part','complete'].includes(op)&&!response.headers.get('content-type')?.includes('json'))
    throw Object.assign(Error('服务暂不支持分片上传，请刷新后重试。'),{status:415,firstRejected:op==='part'&&data.index===0});
   if(checkTurnResponse(response)&&op!=='part')return response;
  }
  const v=await response.json().catch(()=>null);
  if(op==='part'&&response.status===404&&v?.statusCode===404)
   throw Object.assign(Error('服务暂不支持分片上传，请刷新后重试。'),{status:415,firstRejected:op==='part'&&data.index===0});
  if(op==='part'&&response.ok&&!v)throw Error('分片确认格式异常，请核对本轮结果。');
  if(!response.ok||!v)throw Object.assign(Error(typeof v?.error==='string'?v.error:'请求失败，请核对登录状态和文件大小。'),{duplicate:v?.duplicate,status:response.status});
  return v;
 }
 function show(){
  if(!feed.childElementCount)return;
  log.querySelector('.chat-empty')?.remove();
  if(feed.parentNode!==log)log.append(feed);
 }
 function say(text,cls='chat-response'){
  const box=el('div',text,cls);feed.append(box);show();return box;
 }
 function place(){
  const split=!!documentView&&!documentView.compact&&dialog.classList.contains('large')&&room.clientWidth>=800;
  room.classList.toggle('studio-split',split);panel.hidden=!split;
  if(documentView){
   const slot=split?panel:feed;
   if(documentView.card.parentNode!==slot)slot.append(documentView.card);
  }
 }
 new ResizeObserver(place).observe(room);
 // Do not let a replacement race the server's upload reservation.
 let pendingUpload,releasePending;
 function releaseUpload(){
  if(!pendingUpload)return;
  const {chatId,requestId,cancel,stop}=pendingUpload;
  pendingUpload=undefined;
  const task={release:async()=>{
   try{
    // A lost complete response can already have a committed result.
    // Only an explicit stop may interrupt a run or remove its receipt.
    const reply=await post(stop?'stop':'abandon',{chatId,requestId});
    if((stop?reply.stopped:reply.released)!==true)return false;
   }catch{
    return false;
   }
   if(releasePending===task)releasePending=undefined;
   return true;
  }};
  releasePending=task;task.done=task.release();
  cancel?.(task.done);
 }
 async function waitForRelease(){
  const task=releasePending;
  if(!task)return true;
  if(await (task.done??=task.release()))return true;
  task.done=undefined;
  notice('尚未确认原上传已释放。请核对服务版本和连接后重试。');
  return false;
 }
 async function prepareLeave(){
  if(recovery?.upload&&!releasePending)pendingUpload=recovery.upload;
  releaseUpload();
  return waitForRelease();
 }
 entry.addEventListener('input',()=>releaseUpload());
 function draw(){
  releaseUpload();
  queue.replaceChildren();menu.hidden=true;search++;
  for(const item of batch){
   const row=el('div','','studio-chip');
   const position=batch.indexOf(item);
   if(batch.length>1)row.append(el('small','材料 '+(position+1)));
   if(item.failed)row.append(el('small','无法读取'));
   else if(item.preview)row.append(item.preview);
   const name=el('span',item.name);
   name.title=item.name;
   row.append(name);
   if(position){
    const earlier=btn('↑',()=>{
     if(entry.readOnly)return;
     batch.splice(position,1);batch.splice(position-1,0,item);draw();notice(failedMaterial());
    });
    earlier.setAttribute('aria-label','前移 '+item.name);row.append(earlier);
   }
   if(item.file)row.append(el('small',Math.ceil(item.file.size/1024)+' KB'));
   const remove=btn('×',()=>{
    if(entry.readOnly)return;
    batch=batch.filter(x=>x!==item);release(item);draw();
    notice(failedMaterial()||'已移除，请核对输入后再发送。');
   });
   remove.setAttribute('aria-label','移除 '+item.name);row.append(remove);queue.append(row);
  }
  if(batch.some(i=>i.preview)){
   const label=el('label'),box=el('input');box.type='checkbox';box.checked=selected;
   box.disabled=batch.some(i=>i.preview&&!i.png);
   box.onchange=()=>{selected=box.checked;};
   label.append(box,'本次允许识别所选图片（已遮挡敏感文字）');queue.append(label);
  }
  entry.required=!batch.length;ready();
 }
 function failedMaterial(){
  const i=batch.findIndex(item=>item.failed);
  return i<0?'':'第 '+(i+1)+' 份材料无法读取，请移除或替换后重新发送。';
 }
 function release(item){item.preview?.removeAttribute('src');item.png=undefined;selected=false;}
 async function previewImage(item){
  try{
   // The same flattened PNG backs both the local preview and one authorized turn.
   const png=await convert(item.file);
   if(!batch.includes(item))return;
   item.preview.src='data:image/png;base64,'+png.data;
   await item.preview.decode();
   if(!batch.includes(item))return;
   item.png=png;
   const box=queue.querySelector('input[type=checkbox]');
   if(box)box.disabled=batch.some(i=>i.preview&&!i.png);
  }catch(error){
   if(!batch.includes(item))return;
   // A bad preview must not silently narrow the batch on the next send.
   item.failed=true;release(item);draw();
   notice(failedMaterial());
  }
 }
 function add(files){
  if(entry.readOnly)return;
  const items=[...new Set(files)];
  if(items.some(f=>!f.size||!(/\.(?:pdf|txt|md|pptx)$/i.test(f.name)||picture(f))))return notice('请选择非空 PDF、PPTX、TXT、Markdown、PNG、JPEG 或 WebP。');
  if(items.length+batch.length>5||[...items,...batch.map(i=>i.file)].reduce((sum,f)=>sum+(f?.size||0),0)>20*1024*1024)return notice('本次选择最多 5 份、合计 20 MiB。请减少数量或选择较小的文件。');
  for(const file of items){
   const item={name:file.name,file};
   batch.push(item);
   if(picture(file)){
    item.preview=el('img');item.preview.alt='图片预览';
    void previewImage(item);
   }
  }
  selected=false;notice('');draw();entry.focus();
 }
 picker.multiple=true;picker.accept='.pdf,.pptx,.txt,.md,.png,.jpg,.jpeg,.webp';
 picker.onchange=()=>{add(picker.files);picker.value='';};
 function receive(e){
  const data=e.clipboardData||e.dataTransfer;
  if(!data.files.length)return;
  e.preventDefault();add(data.files);
  const text=data.getData('text/plain');
  if(text&&!entry.readOnly&&!/^file:/i.test(text)&&!text.startsWith('/'))entry.setRangeText(text,entry.selectionStart,entry.selectionEnd,'end');
  ready();
 }
 dialog.addEventListener('drop',receive);entry.addEventListener('paste',receive);
 async function options(target,query=''){
  const n=++search;
  const items=(await post(target?'targets':'references',{query})).items;
  if(n!==search)return;
  menu.hidden=false;menu.replaceChildren(btn('关闭',()=>{menu.hidden=true;search++;}));
  if(!items.length)menu.append(el('span',target?'没有可编辑的工作版。':'找不到可见资产。'));
  for(const item of items)menu.append(candidate(item,target));
 }
 function candidate(item,target){
  const label=target?[item.title,item.type+' v'+item.version,item.summary,item.updated,'编号 '+item.id.slice(0,8)]:[item.title,item.type,'仅引用'];
  return btn(label.filter(Boolean).join(' · '),()=>{
   if(entry.readOnly)return;
   menu.hidden=true;
   if(target)return ask('更新所选工作版',{target:{id:item.id,version:item.version}});
   if(batch.length>=5)return notice('最多同时引用五份材料。');
   entry.value=entry.value.replace(/@[^@\n]{0,120}$/,'');
   batch.push({name:'@'+item.title,ref:{assetId:item.id,version:item.version}});
   draw();entry.focus();
  });
 }
 let debounce;
 entry.addEventListener('input',()=>{
  const match=entry.value.match(/@([^@\n]{0,120})$/);
  clearTimeout(debounce);menu.hidden=true;search++;
  if(match)debounce=setTimeout(()=>options(false,match[1]).catch(e=>notice(e.message)),200);
 });
 function dismissPicker(focus=true){
  clearTimeout(debounce);search++;
  if(menu.hidden)return false;
  menu.hidden=true;
  if(focus)attach.focus({preventScroll:true});
  return true;
 }
 attach.onclick=()=>{
  if(dismissPicker())return;
  menu.hidden=false;
  menu.replaceChildren(btn('添加文件或图片',()=>{menu.hidden=true;picker.click();}),btn('@ 引用资产',()=>options(false).catch(e=>notice(e.message))));
  if(!state?.fixedTargets)menu.append(btn('更新已有资产',()=>options(true).catch(e=>notice(e.message))));
 };
 let selection;
 const nav=get('.session-groups');
 function indexGroups(){
  nav.hidden=!groups.size;
  nav.replaceChildren(el('small','本次对话'));
  let n=0;
  for(const list of groups.values()){
   const label=list.querySelector('a')?.textContent||'来源不可用';
   nav.append(btn(++n+' · '+label,()=>{
    list.scrollIntoView({block:'start'});
    list.focus({preventScroll:true});
   }));
  }
 }
 const groups=new Map(),projections=new Set();
 let exitGroup;
 function intent(text){
  if(conflict)return {kind:'studio',skip:true};
  if((batch.length||quickEntry(text))&&blocksSubmission(text))return {kind:'studio',hold:true,noRead:true};
  if((batch.length||state?.sources?.length)&&refusesReading(text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'')))
   return {kind:'studio',hold:true,noRead:true,bind:!batch.length&&refusesRemote(text)};
  const prior=!!(state?.draft||state?.target||state?.selectTarget||state?.parkedPreview||state?.sources?.length||state?.proposalId||state?.paused);
  if(batch.length&&prior&&freshAttachment(text))
   return {kind:'studio',skip:true,separate:true,chooseScope:!explicitCreation(text)};
  if(!batch.length&&prior&&dialogIntent(text)==='topic')
   return {kind:'studio',skip:true,separate:true};
  if(!batch.length&&quickEntry(text)){
   const line=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
   if(refusesReading(line))return {kind:'studio',hold:true,noRead:true};
   const separate=prior;
   return {kind:'studio',skip:true,local:true,separate};
  }
  if(batch.length&&attachmentQuestion(text))return {kind:'studio',skip:restricted||state?.local||batch.some(i=>i.local||i.ref)};
  const file=batch[0]?.file,old=legacy.intent(text);
  const route=materialIntent(text,file,active()?'skill':null);
  if(route?.summaryEdit){
   if(!state?.target||state.paused||state.projectionLimited)return {kind:'studio',hold:true,noRead:true,needsTarget:true};
   if(route.kind==='file')return {kind:'studio',skip:restricted||state.local||batch.some(i=>i.local||i.ref)};
  }
  if(refusesRemote(text)&&!batch.length&&dialogIntent(text)==='search'&&!/本机|本地|离线|不上传|不提交|设备端/.test(text))return {kind:'studio',site:'search',skip:true,local:true};
  if(refusesRemote(text)||batch.length&&route?.kind==='hold')return {kind:'studio',hold:true,bind:!batch.length&&route.restrictActive};
  if(batch.length===1&&route?.kind==='markdown'&&!/(?:维护|创建|沉淀|整理[成为]).*(?:app|应用|智能体|工具|提示词|skill)/i.test(text))return {kind:'studio',markdown:true};
  if(!batch.length&&selection&&followsSelection(text,selection.ref))return {kind:'studio',site:'follow',skip:true,extra:{groupId:selection.groupId}};
  const site=!batch.length&&(dialogIntent(text)||state?.matches?.some(item=>
   item.title?.normalize('NFKC').split('|').some(name=>name.trim()&&text.normalize('NFKC').toLowerCase().includes(name.trim().toLowerCase())))&&'follow');
  if(site)return {kind:'studio',site,skip:true};
  if(!batch.length&&state?.awaitingTopic)return {kind:'studio',site:'topic',skip:true};
  if(!batch.length&&!active()&&['github','note','owned','save','cancel'].includes(old?.kind))return old;
  if(!batch.length&&active()&&/^(?:帮我|请)?(?:确认)?(?:保存|保存吧|存为草稿|保存草稿)[。！!]?$/.test(text.trim()))return {kind:'studio',save:true};
  if(!batch.length&&active()&&/^撤销/.test(text.trim()))return {kind:'studio',undo:true};
  return {kind:'studio',skip:restricted||state?.local||batch.some(i=>i.local||i.ref),paste:old?.kind==='text'?old.text:undefined};
 }
 const routeCurrent=()=>intent(entry.value);
 function ask(text,extra={}){
  if(entry.readOnly||locked)return;
  if(entry.value.trim()||batch.length)return notice('请先处理尚未发送的内容。');
  entry.value=text;ready();
  const route=state?.fixedTargets&&extra.target?{kind:'studio',site:'target',skip:true}:intent(text);
  run({...route,extra});
 }
 function results(next){
  if(next.paused)actions.append(btn('返回原稿',()=>ask('返回原稿'),'studio-resume'));
  if(next.failed){actions.append(btn('重试查询',()=>ask('重试查询',{regenerate:true})));return;}
  if(!next.matches)return;
  const filters=el('div','','studio-filters');
  for(const name of ['全部','我的','团队','公开','Skill','Prompt','Tool','Agent','AI App']){
   const key=name.toLowerCase().replace(' ','_');
   const active=next.scope===name||next.filterType===key;
   const label=active&&key===next.filterType?'所有类型':'只看'+name;
   const button=btn(name,()=>ask(label));
   button.setAttribute('aria-pressed',String(active));
   filters.append(button);
  }
  actions.append(filters);
  if(next.more)actions.append(btn('加载更多',()=>ask('展开更多')));
 }
 function paint(list,groupId,matches){
  const grid=el('div','','result-grid');
  list.replaceChildren(grid);
  for(const item of matches){
   const box=el('section','','chat-result');
   grid.append(box);
   if(item.unavailable){box.textContent=item.n+' · 来源已变更或不可用';continue;}
   const meta=el('div','','result-meta');
   meta.append(el('span',String(item.n).padStart(2,'0')),el('small',item.label+' · '+item.scope+' · '+item.reason));
   const link=Object.assign(el('a',item.title),{href:item.href.replace(/^\/workspace\//,'/assets/')});
   link.onclick=()=>{exitGroup=groupId;};
   const ref='第'+item.n+'个';
   box.append(meta,link,el('p',item.summary||'暂无摘要'));
   if(item.excerpt)box.append(el('div',item.excerpt,'studio-excerpt'));
   const controls=el('div','','result-controls');
   box.append(controls);
   controls.append(btn('追问',()=>{selection={groupId,ref};entry.setRangeText(ref,entry.selectionStart,entry.selectionEnd,'end');entry.focus();ready();},'result-follow'));
   if(item.editable&&!state.paused)controls.append(btn('编辑简介',()=>{selection={groupId,ref};entry.setRangeText('把'+ref+'的简介改成',entry.selectionStart,entry.selectionEnd,'end');entry.focus();ready();}));
  }
  list.tabIndex=-1;
  const bar=el('div','','group-actions');
  list.dataset.count=Math.min(matches.length,6);
  if(matches.length>2){
   const fold=btn('',()=>{
    list.classList.toggle('expanded');sync();
   });
   function sync(){
    const expanded=list.classList.contains('expanded');
    fold.textContent=expanded?'收起':'展开全部 '+matches.length+' 项';
    fold.setAttribute('aria-expanded',String(expanded));
   }
   fold.className='group-fold';sync();bar.append(fold);
  }
  if(matches.length>=2)bar.append(btn('比较前两项',()=>{
   if(entry.readOnly||entry.value.trim())return notice('请先处理尚未发送的内容。');
   entry.value='比较前两个';selection={groupId,ref:entry.value};entry.focus();ready();
  },'group-compare'));
  list.append(bar);
 }
 function reconcile(next,answer,bubble){
  const visible=new Map((next.groups||[]).map(g=>[g.groupId,g.matches]));
  // Derived replies share the lifetime of their original slots.
  for(const record of projections){
   const items=visible.get(record.id);
   if(items&&record.slots.every(n=>items.some(i=>i.n===n&&!i.unavailable)))continue;
   record.detail?.remove();
   record.answer.textContent='来源已变更，请重新查询。';
   if(record.bubble){
    record.bubble.turnCaption=record.bubble.attachments=undefined;
    record.bubble.textContent='历史查询';
   }
   record.progress?.remove();
   record.tools?.remove();
   projections.delete(record);
  }
  if(answer&&next.groupId&&next.matches?.length&&!groups.has(next.groupId)){
   const list=el('section','','studio-results');
   answer.after(list);
   groups.set(next.groupId,list);
  }
  for(const [id,list] of groups){
   const items=visible.get(id);
   if(!items){list.textContent='该组已失效，请重新查询。';groups.delete(id);continue;}
   paint(list,id,items);
  }
  indexGroups();
  if(answer&&next.matches?.length&&!next.groupId&&!next.groups)answer.textContent='结果暂时无法核对，请刷新后重新查询。';
  if(!answer||!next.groupId)return;
  const slots=(next.matches||[]).filter(item=>!item.unavailable).map(i=>i.n);
  const record={answer,bubble,id:next.groupId,slots,progress:answer.previousElementSibling?.matches('details')?answer.previousElementSibling:null,tools:answer.tools};
  projections.add(record);
  if(next.matches?.some(item=>item.excerpt)){
   const detail=record.detail=el('section','','studio-excerpts');
   for(const item of next.matches)if(item.excerpt)detail.append(el('strong',item.title),el('p',item.excerpt));
   answer.after(detail);
  }
 }
 // Never infer permission from a failed write or from a generic version error.
 let conflict,revision=0;
 function invalidate(snapshot,status){
  if(snapshot!==state)return;
  const patch={};
  if(status===409&&snapshot.target&&snapshot.proposalId&&!snapshot.saved){
   for(const k of snapshot.draft.manual||[])patch[k]=snapshot.draft.values[k]??'';
  }
  const ticket=key(),target=snapshot.target&&{id:snapshot.target.id,version:snapshot.target.version},type=snapshot.draft?.type;
  clear(true);
  if(!Object.keys(patch).length)return notice('登录、权限或版本已变化，请重新查询。');
  conflict={ticket,target,type,patch};
  window.addEventListener('beforeunload',warnLoss);
  return inspect();
 }
 async function inspect(copyVersion){
  const serial=++revision,{ticket,target,type,patch}=conflict;
  feed.replaceChildren();notice('正在核对工作版和来源权限…');
  try{
   const result=await post('state',ticket),live=result.versionConflict;
   if(serial!==revision)return;
   if(result.chatId!==ticket.chatId||result.seq!==ticket.seq||result.proposalId!==ticket.proposalId||
      !live?.values||live.id!==target.id||!(live.version>target.version))throw Error();
   const view=say('','studio-card studio-conflict');
   view.append(el('strong','工作版已更新 · 只读核对 v'+live.version),
    el('p','原确认已失效。修改仅在本页保留，请先复制，再打开最新工作版编辑。'));
   const text=[];
   for(const [k,value] of Object.entries(patch)){
    const label=fieldLabel(type,k)||k;
    text.push(label+'\n'+value);
    view.append(el('h4',label));
    const row=el('div','','conflict-row');
    for(const [name,v] of [['本页修改',value],['最新工作版',live.values[k]??'']]){
     const field=el('label',name);
     field.append(Object.assign(el('textarea'),{readOnly:true,value:v,rows:k==='body'?7:2}));
     row.append(field);
    }
    view.append(row);
   }
   view.append(Object.assign(el('a','打开最新工作版（新标签页）','studio-working'),{
    href:'/workspace/'+encodeURIComponent(live.id),target:'_blank',rel:'noopener noreferrer'
   }));
   view.append(btn('复制本页修改',()=>inspect(live.version)),btn('放弃修改并退出',()=>{
    if(confirm('退出后无法取回本页修改，确认放弃？')){clear(true);notice('已退出核对，请重新打开最新工作版。');}
   }));
   notice(copyVersion&&copyVersion!==live.version?'版本再次更新，请核对后重新复制。':'');
   if(copyVersion===live.version){
    try{
     await navigator.clipboard.writeText(text.join('\n\n'));
     if(serial===revision)notice('已复制本页修改，可退出核对。');
    }catch{if(serial===revision)notice('请选中本页修改，手动复制。');}
   }
  }catch(e){
   if(serial!==revision)return;
   if(e instanceof TypeError||e.name==='TimeoutError'||e.status>=500||e.status===429){
    notice('暂时无法核对，修改已隐藏。');say('').append(btn('重试核对',()=>inspect()));return;
   }
   clear(true);notice('登录、权限或版本已变化，请重新查询。');
  }
 }
 async function recheck(){
  if(conflict)return inspect();
  if(!state||flight||locked&&!editing||!groups.size&&!documentView&&!state.sources?.length&&!recovery)return;
  const snapshot=state;
  try{
   const updated=await post('state',{chatId:state.chatId});
   if(snapshot!==state||flight)return;
   if(recovery&&updated.seq===state.seq+1){
    feed.hidden=panel.inert=false;
    reconcile(updated);documentView?.card.remove();documentView=undefined;
    notice('请核对本轮结果。');return;
   }
   if(updated.seq!==state.seq||updated.proposalId!==state.proposalId||updated.parkedPreview?.proposalId!==state.parkedPreview?.proposalId)throw Error('版本已改变');
   if(feed.hidden)feed.hidden=false;panel.inert=false;
   if(documentView)documentView.card.hidden=false;
   reconcile(updated);
  }catch(error){
   if(snapshot!==state||flight)return;
   if(error.status===undefined&&error instanceof TypeError||error.status>=500||error.status===429){
    feed.hidden=panel.inert=true;
    if(documentView)documentView.card.hidden=true;
    nav.hidden=true;
    notice('连接中断，已隐藏未核对的内容。请重开助手核对。');
   }else{
    return invalidate(snapshot,error.status);
   }
  }
 }
 let proposalTurn,recovery;
 function format(answer,user){
  const source=answer.textContent;
  if(!source)return;
  renderReply(answer,source);
  const tools=answer.tools=el('div','','response-actions');
  const copy=btn('复制',async()=>{
   try{await navigator.clipboard.writeText(source);copy.textContent='已复制';}
   catch{notice('无法复制，请选中回复文字手动复制。');}
  });
  copy.setAttribute('aria-label','复制回复');
  tools.append(copy,btn('编辑再问',()=>{
   if(entry.readOnly||entry.value.trim()||batch.length)return notice('请先处理尚未发送的内容。');
   entry.value=user.turnCaption??user.querySelector('.turn-text')?.textContent??user.textContent;
   ready();entry.focus();
  }));
  answer.after(tools);
 }
 function display(next,scroll=true,anchor,bubble){
  if(next.parkedPreview)proposalTurn=next.parkedPreview.turnId;
  else if(next.proposalId&&next.proposalId!==(state?.proposalId??state?.parkedPreview?.proposalId)&&bubble)proposalTurn=bubble.dataset.turnId;
  state=next;
  reconcile(next,anchor,bubble);
  documentView?.card.remove();documentView=undefined;
  const preview=next.parkedPreview??next;
  if(preview.proposalId&&preview.draft)documentView=documentCard(preview,act,ask,notice,()=>openEditor(next));
  place();
  actions.replaceChildren();
  if(next.selectTarget){
   for(const item of next.targets||[])actions.append(candidate(item,true));
   if(next.fixedTargets){
    actions.append(el('span','如需更换目标，请重新输入工作版名称和要修改的内容。'));
   }else{
    const input=el('input');input.placeholder='按名称查找工作版';input.maxLength=120;
    actions.append(input,btn('查找',()=>options(true,input.value).catch(e=>notice(e.message))),btn('改为新建',()=>ask('新建一份',{create:true})));
   }
  }
  if(next.target&&!next.proposalId)actions.append(el('span','已定位「'+next.target.title+'」工作版 v'+next.target.version));
  if(next.parent&&!next.proposalId)actions.append(btn('返回原稿',()=>act('parent')));
  results(next);
  feed.querySelector('.retry-answer')?.remove();
  if(!next.projectionLimited&&!next.selectTarget&&!next.interlude)(anchor?.tools||actions).append(btn('重新生成',()=>ask('重新生成',{regenerate:true}),'retry-answer'));
  for(const s of next.suggestions||[]){
   const suggestion=btn(s,()=>{entry.setRangeText(s,entry.selectionStart,entry.selectionEnd,'end');entry.focus();ready();});
   suggestion.className='studio-suggestion';
   actions.append(suggestion);
  }
  if(!next.projectionLimited&&next.sources?.length){
   const details=el('details');details.append(el('summary','本轮材料 · '+next.sources.length));
   for(const s of next.sources){
    details.append(el('div',s.kind==='text'?s.name:s.name+' · '+s.count+' 页'),el('small',s.warnings.join(' ')),btn('移除并重新整理',()=>ask('按剩余材料重新整理',{removeSource:s.id,type:state.draft?.type,create:!state.target})));
   }
   actions.append(details);
  }
  feed.append(actions);
  if(documentView&&panel.hidden){
   const user=[...feed.querySelectorAll('.chat-user')].find(b=>b.dataset.turnId===proposalTurn);
   let ref=user?.nextElementSibling;
   if(preview.saved&&ref?.matches('details.studio-progress')){
    const title=ref.querySelector('summary'),record=ref.querySelector('.work-summary');
    if(title&&record){
     title.textContent=title.textContent.replace(/^查看处理依据/,'生成预览时的处理依据');
     record.textContent=record.textContent.replace(/，尚未保存。|,尚未保存。/,'，生成时尚未保存。')
      .replace('请在正式编辑页核对后补入。','当时提示在正式编辑页核对后补入。')
      .replace('请在正式编辑页核对内容。','当时提示在正式编辑页核对内容。');
    }
   }
   while(ref&&ref!==actions&&!ref.matches('.chat-user'))ref=ref.nextElementSibling;
   documentView.card.remove();
   if(user)documentView.card.dataset.originTurn=user.dataset.turnId;
   const tools=ref?.previousElementSibling;
   feed.insertBefore(documentView.card,tools?.matches('.response-actions')?tools:ref||actions);
  }
  if(next.review&&documentView)documentView.compare(false,true);
  if(scroll&&!scrolled)requestAnimationFrame(()=>{
   if(scrolled)return;
   if(anchor||documentView&&panel.hidden)log.scrollTop+=(anchor||documentView.card).getBoundingClientRect().top-log.getBoundingClientRect().top-12;
   else log.scrollTop=log.scrollHeight;
  });
 }
 let editing;
 async function openEditor(previous){
  if(locked||flight||editing||recovery||previous!==state)return;
  const life=editing=new AbortController();
  locked=true;
  notice('正在核对工作区…');
  try{
   const {openWorkspaceEditor}=await import('./studio-editor.mjs');
   if(life.signal.aborted||previous!==state)return;
   const preview=previous.parkedPreview??previous;
   await openWorkspaceEditor({state:preview,csrf,account,signal:life.signal,beforeNavigate:path=>{
    if(previous!==state||life.signal.aborted)throw Error('会话已变化。');
    beforeNavigate(path,preview);
   }});
  }catch(error){
   if(life.signal.aborted)return;
   if([403,404,409].includes(error.status))return invalidate(previous,error.status);
   notice(error instanceof TypeError?'工作区暂时不可用，请刷新后重试。':error.message);
   documentView?.card.querySelector('.studio-open')?.focus({preventScroll:true});
  }finally{
   editing=undefined;locked=false;
  }
 }
 function receipt(data){
  const link=el('a','打开工作版 v'+data.receipt.version+' ↗');
  link.href='/workspace/'+encodeURIComponent(data.receipt.assetId);link.className='studio-working';
  say('已保存。').append(link);
 }
 async function act(op,extra={},requestId=uuid()){
  if(locked||flight||recovery)return;
  const previous=state,write=['save','undo'].includes(op);
  locked=true;notice('');
  try{
   const data=await post(op,{...key(),...extra,...write?{requestId}:{}});
   if(state!==previous)return;
   if(data.receipt)receipt(data);
   display(data,false);
  }catch(e){
   if(state!==previous)return;
   if(e.duplicate&&!extra.acceptDuplicate&&confirm('发现相似资产，确认继续保存？')){
    locked=false;return await act(op,{...extra,acceptDuplicate:true});
   }
   if(e.status===409&&!e.duplicate&&previous.target)return invalidate(previous,e.status);
   notice(e.message);
   if(write&&e.name!=='Error')actions.prepend(btn('重试保存',()=>state===previous&&act(op,extra,requestId)));
  }finally{locked=false;}
 }
 function forgetSuggestions(){
  actions.querySelectorAll('.studio-suggestion').forEach(item=>item.remove());
 }
 async function restrict(){
  forgetSuggestions();
  restricted=true;
  try{await post('local',{chatId:state.chatId});}
  catch{notice('未能确认限制。当前页已暂停外发，请重试。');return false;}
  state.local=true;say('这组材料将仅在站内处理。');return true;
 }
 function resetImagePermission(){
  selected=false;
  const box=queue.querySelector('input[type=checkbox]');
  if(box)box.checked=false;
 }
 function stop(){
  if(!flight||flight.controller.signal.aborted)return;
  resetImagePermission();
  const {chatId,requestId,controller}=flight;
  controller.abort();if(chatId){pendingUpload={chatId,requestId,stop:true};releaseUpload();}
 }
 function warnLoss(e){e.preventDefault();e.returnValue='';}
 function clear(detach=false){
  releaseUpload();
  window.removeEventListener('beforeunload',warnLoss);
  revision++;conflict=undefined;editing?.abort();epoch++;stop();const chatId=state?.chatId;
  if(chatId&&!detach&&!recovery&&!releasePending)void post('close',{chatId}).catch(()=>{});
  recovery=proposalTurn=undefined;restricted=false;state=undefined;batch.forEach(release);batch=[];documentView?.card.remove();documentView=undefined;
  feed.hidden=panel.inert=false;groups.clear();indexGroups();projections.clear();exitGroup=undefined;selection=undefined;feed.replaceChildren();feed.remove();actions.replaceChildren();place();draw();
 }
 function watch(){if(flight)scrolled=true;}
 log.addEventListener('keydown',e=>{if(['PageUp','Home','ArrowUp'].includes(e.key))watch();});
 get('.chat-latest').addEventListener('click',()=>{scrolled=false;});
 log.addEventListener('wheel',watch);log.addEventListener('touchmove',watch);
 async function execute(intent,text,choice,valid){
  if(intent.check&&intent.check===recovery)return intent.check(valid);
  if(pendingUpload&&pendingUpload.requestId!==intent.undeliveredId)releaseUpload();
  if(releasePending&&(!await waitForRelease()||!valid()))return {keep:true};
  if(recovery){notice('请先核对上次中断的结果，避免重复提交。');return {keep:true};}
  if(conflict){notice('请先核对并取回本页修改。');return {keep:true};}
  if(!intent.hold&&failedMaterial()){notice(failedMaterial());return {keep:true};}
  if(!intent.hold&&batch.some(i=>i.preview&&!i.png)){notice('请等图片预览完成后再发送。');return {keep:true};}
  if(!intent.hold&&(locked)){notice('请先完成当前编辑。');return {keep:true};}
  let localCaption;
  if(intent.hold){
   resetImagePermission();
   if(intent.needsTarget){notice('未提交。请先选中要修改的工作版，再附上材料并说明只改用途。');return {keep:true};}
   if(intent.bind&&state){
    if(!await restrict())return {keep:true};
    const type=localProposalType(text);
    if(type===null){notice('已限制外发，未继续处理材料。');return {keep:true};}
    if(type){
     localCaption=text.length<=120&&!/[\r\n]/.test(text)?text:'仅在站内整理材料';
     text='转成 '+type;intent={extra:{type},skip:true};
    }else return;
   }else{
    for(const item of batch)item.local=true;
    notice(batch.some(i=>i.preview)&&refusesRemote(text)?'未提交。图片未发送。已保留输入。':'未提交。已保留输入。');
    if(!intent.noRead&&batch.length&&refusesRemote(text)&&!/本机|本地|离线|不上传|不提交|不出端|设备端/.test(text)){
     const pending=batch.slice();
     dialog.querySelector('.chat-status').append(btn('仅在站内继续',()=>{
      if(text!==entry.value||pending.length!==batch.length||pending.some((v,i)=>v!==batch[i]))return notice('输入已变化，请重新确认。');
      run({kind:'studio',skip:true,local:true});
     }));
    }
    return {keep:true};
   }
  }
  if(intent.separate){
   const pending=batch.slice();
   const unchanged=()=>pending.length===batch.length&&pending.every((item,i)=>item===batch[i]);
   const files=pending.filter(item=>item.file);
   const localOnly=restricted||state?.local||refusesRemote(text);
   // Move local files only. A new conversation must not inherit reference
   // handles, image consent or permission to send a previous batch.
   const move=()=>{
    add(files.map(item=>item.file));
    for(const [i,item] of files.entries())if(localOnly||item.local)batch[i].local=true;
    draw();
   };
   return {keep:true,separate:resumeId(),unchanged,move,files:files.length,
    references:files.length!==pending.length,chooseScope:intent.chooseScope};
  }
  if(batch.length+(state?.sources.length||0)>5&&/追加到当前预览/.test(text)){
   notice('当前对话已有 '+state.sources.length+' 份材料，追加后最多 5 份。请减少本次选择或新建对话。');return {keep:true};
  }
  if(intent.markdown){
   legacy.choose(batch[0].file,true);
   const result=await legacy.execute({kind:'markdown'},text,choice,valid);
   batch=[];draw();
   return result;
  }
  if(intent.save&&state?.paused){text='返回原稿';intent={kind:'studio',site:'resume',skip:true};}
  if(intent.save||intent.undo){
   if(!documentView){notice('没有可确认的预览。');return {keep:true};}
   if(intent.undo&&state.canRevert)return act('edit',{revert:true});
   if(intent.undo&&!state.canUndo){notice('没有可撤销的版本。');return {keep:true};}
   if(intent.undo)return documentView.compare(true,true);
   if(state.saved){notice('已保存，请打开正式工作版。');return;}
   return documentView.compare(false,true);
  }
  if(pendingUpload?.requestId===intent.undeliveredId)pendingUpload=undefined;
  intent.previousFailure?.remove();
  intent.previousProgress?.remove();
  const start=epoch;
  const current=()=>valid()&&epoch===start;
  const controller=new AbortController(),requestId=intent.undeliveredId??uuid();
  flight={controller,requestId};scrolled=false;
  log.dispatchEvent(new Event('turnstart'));
  feed.querySelectorAll('.studio-failure button,.retry-answer').forEach(button=>button.remove());
  const reuse=intent.retryBubble||(intent.extra?.regenerate?[...feed.querySelectorAll('.chat-user')].at(-1):null);
  const bubble=reuse||say([...batch.map(i=>i.name),localCaption??text].filter(Boolean).join('\n'),'chat-user');
  if(!reuse){
   bubble.dataset.turnId=requestId;
   bubble.turnCaption=intent.paste?'粘贴材料':localCaption??text;
   if(batch.length)bubble.attachments=batch.map(file=>file.name);
  }
  const answer=say('','chat-response studio-answer');
  const progress=el('details','','studio-progress'),summary=el('summary','正在准备…'),steps=el('ol');
  const timing=el('time'),label=el('span','思考中…');
  label.setAttribute('role','status');
  summary.replaceChildren(label,timing);
  const waiting=el('div','正在等待服务响应');
  progress.append(summary,waiting,steps);answer.before(progress);
  progress.hidden=false;
  let received='',finished=false,lastStage='';
  const began=performance.now();
  let submitted,transfer,completing=false;
  const tick=()=>{
   const seconds=Math.floor((performance.now()-began)/1000);
   timing.hidden=seconds<1;
   timing.textContent=seconds?seconds+' 秒':'';
  };
  tick();
  const slow=setInterval(tick,1000);
  function settleScroll(){
   const top=log.scrollTop,reading=scrolled;
   requestAnimationFrame(()=>{
    if(epoch!==start||flight||reading!==scrolled)return;
    log.scrollTop=reading?top:log.scrollHeight;
    latest.hidden=!reading;
   });
  }
  function finish(status){
   tick();label.textContent=status;waiting.remove();
   if(!steps.childElementCount)steps.append(el('li','本轮未收到服务端进度。'));
   progress.hidden=false;
  }
  const latest=get('.chat-latest');
  const follow=()=>{
   if(!scrolled)log.scrollTop=log.scrollHeight;
   else latest.hidden=false;
  };
  if(intent.site)answer.setAttribute('role','status');
  send.type='button';send.onclick=stopActivation(stop);send.disabled=false;send.textContent='■';send.setAttribute('aria-label','停止生成');
  log.scrollTop=log.scrollHeight;actions.inert=true;
  if(documentView)documentView.card.inert=true;
  try{
   if(!state){
    const opened=await post('open',{},controller.signal);
    if(!current()||controller.signal.aborted){void post('close',{chatId:opened.chatId}).catch(()=>{});return {keep:true};}
    state=opened;
   }
   const chatId=flight.chatId=state.chatId;
   if(restricted&&!state.local&&!await restrict())throw Error('请先核对授权。');
   controller.signal.throwIfAborted();
   if(batch.length){
    label.textContent='正在准备材料…';
    waiting.textContent='已选择 '+batch.length+' 份材料，正在本页准备。';
   }
   const inputs=[];
   for(const item of batch)inputs.push(item.preview?null:item.ref||await convert(item.file));
   controller.signal.throwIfAborted();
   if(!current())return {keep:true};
   const local=!!(intent.local||state.local||restricted||batch.some(i=>i.local||i.ref));
   const imageAllowed=!local&&choice?.state==='allowed'&&selected&&batch.some(i=>i.png);
   for(const [i,item] of batch.entries()){
    if(item.preview)inputs[i]=imageAllowed?item.png:{withheldImage:true};
   }
   if(intent.paste)inputs.push({text:intent.paste});
   resetImagePermission();
   waiting.textContent='请求已发起，等待服务响应。';
   label.textContent='思考中…';
   submitted={chatId,seq:state.seq,requestId,remote:!intent.site&&!local&&choice?.state==='allowed',revision:choice?.revision};
   const response=await sendStudioTurn({csrf,protocol:3,account,...submitted,text:intent.paste?'提炼 Skill':text,
    inputs,local,imageAllowed,...intent.extra},{
     post:(op,...args)=>{
      if(op==='complete')completing=true;
      return post(op,...args);
     },signal:controller.signal,resume:intent.resume,
     describe:info=>{transfer=info;},
     progress:line=>{waiting.remove();label.textContent=line;}
    });

   const next=await readEvents(response,event=>{
    if(!current()||controller.signal.aborted)return;
    if(event.event==='phase'&&event.message){
     waiting.remove();
     lastStage=({read:'读取材料',search:'查找资产',plan:'整理要求',draft:'整理预览',answer:'生成答复',verify:'核对结果'})[event.stage]||'';
     const reading=Number.isInteger(event.readable);
     const line=event.summary||(reading?'✓ '+event.message:event.message.replace(/^正在/,'开始'));
     if(steps.lastElementChild?.textContent!==line)steps.append(el('li',line));
     if(!received)label.textContent=event.message;
    }
    if(event.event==='delta'){
     received+=event.text;answer.append(document.createTextNode(event.text));
     waiting.remove();label.textContent='正在回复…';
    }
    follow();
   });
   controller.signal.throwIfAborted();
   if(!current())return {keep:true};
   if(received)settleScroll();
   finished=true;selection=undefined;latest.hidden=!scrolled;
   answer.textContent=next.matches?.length?next.message.replace('已显示 ','找到 '):next.message||received;
   if(next.turnId)bubble.dataset.turnId=next.turnId;
   const waited=performance.now()-began;
   if(next.workSummary){
    steps.replaceChildren(el('li',next.workSummary,'work-summary'));
    progress.hidden=false;
   }
   finish(workLabel({...next,elapsedMs:waited},'本次用时'));
   timing.remove();
   if(!progress.open&&!inputs.length&&instantGreeting(text,waited))progress.remove();
   if(next.local&&!state.local)answer.prepend('仅在站内处理。');
   format(answer,bubble);
   batch.forEach(release);batch=[];draw();display(next,!received,answer,bubble);
  }catch(error){
   if(current()){
    if((transfer||intent.resume)&&error.status&&!error.firstRejected&&!controller.signal.aborted){
     pendingUpload={chatId:submitted.chatId,requestId};releaseUpload();
    }
    if([401,403,404].includes(error.status)&&!controller.signal.aborted){
     clear(true);notice('登录或来源权限已变化，请重新核对。');return {keep:true};
    }
    if(intent.site&&!controller.signal.aborted){
     actions.replaceChildren();
     if(error.status===409||error.status===403)reconcile({});
    }
    if(received)settleScroll();
    const stopped=controller.signal.aborted;
    const reason=stopped?'已停止，本轮未替换预览。':error.name==='TimeoutError'?'等待超时，已保留输入。请核对后重试。':
     error instanceof TypeError?(submitted?'还不能确认本轮是否完成。请先核对，避免重复提交。':'尚未提交，请检查材料或连接后重试。'):error.message;
    steps.replaceChildren();
    if(lastStage)steps.append(el('li','最后阶段 · '+lastStage));
    if(error.workSummary&&error.workSummary!==reason)steps.append(el('li',error.workSummary,'work-summary'));
    const uploadRejected=batch.length>0&&[413,415].includes(error.status);
    finish(stopped?'已停止':uploadRejected?'上传未完成':error.status?'未完成':'回复中断');
    if(!received)answer.remove();
    else answer.append(el('p',label.textContent+' · 以上仅为部分回复'));
    const failure=say('','studio-failure');
    failure.setAttribute('role','status');
    failure.append(el('span',reason));
    const files=batch.slice(),original=entry.value;
    let undeliveredId,resume;
    const changed=()=>original!==entry.value||files.length!==batch.length||files.some((v,i)=>v!==batch[i]);
    const retry=btn(files.length?'重试上传':'重新生成',()=>{
     if(entry.readOnly||locked)return;
     if(changed())
      return notice('输入或材料已变化，请核对后点击发送。');
     run({...intent,undeliveredId,resume,retryBubble:bubble,previousFailure:failure,previousProgress:!received&&!lastStage?progress:null});
    });
    // A broken response may have committed. Only an explicit read can
    // reveal that result or enable a separate retry with a new request id.
    if(submitted&&!stopped&&!error.status){
     const snapshot=state;
     const check=async live=>{
      const canApply=()=>live()&&state===snapshot&&recovery===check&&epoch===start;
      try{
       const receipt=await post('state',{...submitted,transfer:1});
       if(!canApply())return {keep:true};
       if(receipt.completed===false){
        if(receipt.running){
         failure.firstChild.textContent='本轮仍在处理中，请稍后再次核对。';
         return {keep:true};
        }
        if(receipt.uploading){
         if(!transfer||!Number.isSafeInteger(receipt.next)||receipt.next<0||receipt.next>transfer.total)
          throw Error('无法核对上传进度');
         resume={...transfer,next:receipt.next};
         undeliveredId=requestId;
         retry.textContent=receipt.next===transfer.total?'继续提交':receipt.next?'继续上传':'重试上传';
        }
        recovery=undefined;
        if(receipt.notReceived)undeliveredId=requestId;
        const reason=resume?'已确认 '+resume.next+'/'+resume.total+' 片，尚未开始处理':receipt.notReceived?'服务未收到本轮请求':'本轮未提交';
        failure.replaceChildren(el('span',reason+'。'),retry);
        if(resume){
         pendingUpload={chatId:submitted.chatId,requestId,cancel:async done=>{
          failure.replaceChildren(el('span','正在释放原上传…'));
          if(!await done){failure.firstChild.textContent='未能确认释放原上传，请重试。';return;}
          failure.replaceChildren(el('span','原上传已取消，请核对新内容后发送。'));
         }};
         failure.append(btn('放弃上传',releaseUpload));
         if(changed())releaseUpload();
        }

        return {keep:true};
       }
       const result=receipt.result;
       if(receipt.completed!==true||result?.requestId!==requestId||result.chatId!==submitted.chatId||
          result.event!=='done'||result.seq!==submitted.seq+1)throw Object.assign(Error(),{status:409});
       recovery=undefined;
       const unchanged=original===entry.value&&files.length===batch.length&&files.every((v,i)=>v===batch[i]);
       if(unchanged){batch.forEach(release);batch=[];draw();}
       failure.remove();selection=undefined;
       if(!answer.isConnected)progress.after(answer);
       answer.textContent=result.message||'';
       if(result.turnId)bubble.dataset.turnId=result.turnId;
       steps.replaceChildren(el('li',result.workSummary||'已核对原请求并取回结果。','work-summary'));
       finish(workLabel(result));timing.remove();
       format(answer,bubble);display(result,false,answer,bubble);
       notice('已取回本轮结果，没有再次发送。');
       return {keep:!unchanged};
      }catch(err){
       if(!canApply())return {keep:true};
       if(err.status===400){
        failure.firstChild.textContent='暂时无法核对本轮，请确认服务版本并保留输入后刷新。';
       }else if([401,403,404,409,410].includes(err.status)){
        clear(true);notice('本轮已失效或权限已变化，请重新核对。');
       }else failure.firstChild.textContent='核对未完成，请稍后再次核对。';
       return {keep:true};
      }
     };
     // Only a confirmed switch abandons an unresolved batch. Editing the
     // composer, opening history or canceling the switch must keep it intact.
     if(transfer)check.upload={chatId:submitted.chatId,requestId};
     if(completing){
      check.receipt={...submitted,transfer:1};
      check.original=original;
     }
     recovery=check;
     failure.append(btn('核对本轮结果',()=>run({kind:'studio',skip:true,check}),'studio-recover'));
    }else failure.append(retry);
    follow();
   }
   return {keep:true};
  }finally{
   clearInterval(slow);
   if(!finished&&!current()){progress.remove();if(!reuse)bubble.remove();answer.remove();}
   flight=undefined;actions.inert=false;
   if(documentView)documentView.card.inert=false;
   send.type='submit';send.onclick=null;send.textContent='↑';send.setAttribute('aria-label','发送消息');
  }
 }
 // A lost first completion has no prior turn to reopen. Park only the
 // receipt coordinates, never a copy of the attachment or its response.
 const pendingReceipt=()=>recovery?.receipt;
 function resumeId(){return state?.seq||state?.paused||state?.proposalId||groups.size||pendingReceipt()?state.chatId:undefined;}
 async function restore(chatId,groupId,receipt){
  const start=epoch;
  try{
   if(receipt){
    const checked=await post('state',receipt).catch(error=>{
     if(error.status===409&&receipt.seq>0)return null; // Restore earlier turns independently.
     throw error;
    });
    if(epoch!==start||state||flight)return;
    if(checked?.running){notice('本轮仍在处理中，请稍后从历史重新核对。');return 'running';}
    if(checked?.completed===true){
     const result=checked.result;
     if(result?.event!=='done'||result.chatId!==chatId||result.requestId!==receipt.requestId||result.seq!==receipt.seq+1)
      throw Error('未收到匹配的回执');
    }else if(!receipt.seq){
     notice('没有可恢复的已完成结果。');return 'expired';
    }
   }
   const next=await post('state',{chatId,restore:true});
   if(epoch!==start||state||flight)return;
   const live=new Map((next.groups||[]).map(g=>[g.groupId,g]));
   for(const turn of next.turns||[]){
    const message=say(turn.user||'历史问题','chat-user');
    message.dataset.turnId=turn.id;
    if(turn.proposalId&&turn.proposalId===next.proposalId)proposalTurn=turn.id;
    const greeting=instantGreeting(turn.user,turn.elapsedMs)&&!turn.groupId&&!turn.proposalId;
    const summaryOnly=!!turn.workSummary&&[turn.workSummary,'工作记录（仅保留摘要） · '+turn.workSummary]
     .some(label=>label.normalize('NFKC')===turn.assistant?.normalize('NFKC'));
    if(turn.workSummary&&!greeting){
     const progress=say('','studio-progress');
     const detail=el('details','','studio-progress');
     detail.append(el('summary',workLabel(turn)+(summaryOnly?'（仅保留摘要）':'')),el('div',turn.workSummary,'work-summary'));
     progress.replaceWith(detail);
    }
    const answer=say(summaryOnly?(greeting?turn.workSummary:''):turn.assistant||'','chat-response studio-answer');
    format(answer,message);
    const group=live.get(turn.groupId);
    if(group){
     if(!groups.has(turn.groupId)){
      const list=el('section','','studio-results');groups.set(turn.groupId,list);answer.after(list);
     }
     projections.add({answer,tools:answer.tools,bubble:message,id:turn.groupId,slots:group.matches.filter(m=>!m.unavailable).map(m=>m.n),progress:answer.previousElementSibling?.matches('details')?answer.previousElementSibling:null});
    }
   }
   for(const group of live.values()){
    if(groups.has(group.groupId))continue;
    const list=el('section','','studio-results');
    groups.set(group.groupId,list);say('已重新核对结果').after(list);
   }
   if(groupId&&live.has(groupId))selection={groupId,ref:'第'};
   if(!next.paused&&!next.proposalId&&!groups.size&&!next.turns?.length){notice('之前的结果已失效，请重新查询。');return;}
   if(next.paused||next.proposalId)
    notice(next.saved&&next.target?'工作版已保存，可打开继续编辑。':next.paused?'已保留预览，请返回原稿核对。':'已恢复当前预览，请核对后再保存。');
   display({...next,interlude:true,review:false},false);
   return true;
  }catch(error){
   if(epoch!==start)return;
   if([400,401,403,404,409,410].includes(error.status)){
    notice('原对话已过期或访问权限已变化，请重新查询。');
    return [401,403].includes(error.status)?'account':'expired';
   }
   notice('暂时无法恢复，请核对网络后重试。');
   return 'retry';
  }
 }
 return {reading:watch,prepareLeave,pendingReceipt,pendingText:()=>entry.value===recovery?.original?'':entry.value,dismissPicker,hasConflict:()=>!!conflict,hasFile,active,intent,execute,recheck,exitGroup:leaving=>leaving?exitGroup:selection?.groupId,resumeId,restore,forgetSuggestions,clear,show,stop,place,running:()=>!!flight};
}
