import {mountTimeline} from './chat-timeline.mjs';
import {mountStudio} from './chat-studio.mjs';
import {materialChat} from './chat-material.mjs';
const root='/workspace/chats';
function node(tag,cls,text){
 const el=document.createElement(tag);
 if(cls)el.className=cls;
 if(text)el.textContent=text;
 return el;
}
function button(label,action,cls){
 const b=node('button',cls,label);
 b.type='button';
 b.onclick=action;
 return b;
}
const date=new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
const layouts={
 prompt:[['body','提示词正文']],
 skill:[['body','执行步骤与方法']],
 tool:[['subtype','工具类型'],['url','工具入口'],['permissions','所需权限'],['dependencies','依赖'],['risks','风险提示'],['body','工具说明']],
 agent:[['goal','任务目标'],['audience','适用人群'],['workflow','工作流程'],['bounds','能力边界'],['dependencies','数据与系统依赖'],['url','外部入口'],['body','场景与能力']],
 ai_app:[['audience','面向用户'],['body','应用展示'],['url','访问入口']]
};
const required={prompt:['body'],skill:['body'],tool:['subtype','url','permissions','dependencies','risks'],agent:['goal','bounds'],ai_app:['audience']};
function difference(label,text){
 const part=node('div','diff-value');
 part.append(node('strong','',label));
 const value=node('div','card-value',text||(label==='修改后'?'清空':'（空）'));
 if(text?.length>240||text?.split('\n').length>6){
   const details=node('details');
   details.append(node('summary','','查看全文 · '+text.length+' 字'),value);
   part.append(node('div','card-excerpt',text.slice(0,120)+'…'),details);
 }else part.append(value);
 return part;
}
function renderCard(card,labels){
 const {type,fields:f,version,changed,target}=card;
 const box=node('article','chat-card');
 box.dataset.kind=type;
 if(card.action==='update'){
   const link=node('a','',target.title);
   link.href='/assets/'+encodeURIComponent(target.id);
   link.target='_blank';link.rel='noopener';
   const heading=node('h3','','修改草稿 · ');
   heading.append(link);
   box.append(heading,node('div','card-summary',labels.types[type]+' · 当前工作版 v'+target.version));
   const names={title:'名称',summary:'摘要',body:'正文'};
   for(const key of changed){
     const diff=node('div','card-field card-diff');
     diff.append(node('strong','',names[key]||key),difference('原内容',card.before[key]),difference('修改后',f[key]));
     box.append(diff);
   }
   return box;
 }
 box.append(node('strong','','新建草稿'));
 const head=node('div','card-heading'),icon=node('img');
 icon.alt='';
 icon.src='/atlas-media/'+(type==='ai_app'?'App':labels.types[type])+'.png';
 head.append(icon,node('b','',labels.types[type]),node('span','card-version','v'+version),node('span','card-topic',labels.topics[f.topic]||'待选主题'));
 const mark=(el,key)=>{
   if(version>1&&changed.includes(key)){
     el.classList.add('card-changed');
     el.title='本轮已更新';
   }
   return el;
 };
 mark(head.lastChild,'topic');
 box.append(head,mark(node('h3','',f.title||'待补充名称'),'title'),mark(node('div','card-summary',f.summary||'待补充用途'),'summary'));
 const grid=node('div','card-grid');
 for(const [key,name] of [...layouts[type],['source','来源']]){
   const text=key==='subtype'?labels.subtypes[f[key]]:f[key];
   const needsDemo=type==='ai_app'&&key==='body'&&!f.url;
   if(!text&&!needsDemo&&!required[type].includes(key)&&!changed.includes(key))continue;
   const field=mark(node('div','card-field'),key);
   field.dataset.key=key;
   field.append(node('strong','',name));
   const value=node('div',text?'card-value':'card-missing',text||(needsDemo?'待补充展示材料或外部入口':'待补充'));
   if(text&&(text.length>260||text.split('\n').length>6)){
     const more=node('details'),summary=node('summary','', '查看全文 · '+text.length+' 字');
     const excerpt=node('div','card-excerpt',text.slice(0,140)+'…');
     more.append(summary,value);
     more.ontoggle=()=>{excerpt.hidden=more.open;summary.textContent=more.open?'收起全文':'查看全文 · '+text.length+' 字';};
     field.append(excerpt,more);
   }else field.append(value);
   grid.append(field);
 }
 box.append(grid);
 if(f.tags){
   const tags=mark(node('div','card-tags'),'tags');
   for(const tag of f.tags.split(/[,，、]/).map(t=>t.trim()).filter(Boolean))tags.append(node('span','',tag));
   box.append(tags);
 }
 return box;
}
const problems={
 400:'请检查消息长度和版本。',403:'登录已失效，请先复制未发送的文字再登录。',
 404:'对话已不存在，请刷新历史。',409:'会话有更新，请重新打开历史再继续。',
 413:'会话已满，请新建对话。',422:'最多保留 100 个会话，请先删除不需要的会话。',
 429:'请求较多，请稍后重试。',502:'未能回复，请重试。',503:'AI 服务尚不可用。'
};

// A text acknowledgement can follow a live proposal without replacing it.
export function proposalState(turn,latest,now=Date.now()){
 if(turn.saved)return 'saved';
 if(turn.cancelled||turn!==latest)return 'inactive';
 if(!turn.proposalId||!(turn.expires>now))return 'expired';
 return 'active';
}

export function publicResultLink(href,page){
 if(page.pathname!=='/discover'||!/^\/assets\/[a-f0-9-]{36}$/.test(href))return href;
 const safe=new URLSearchParams();
 for(const [key,value] of new URLSearchParams(page.search)){
  if(!/^(?:view|mode|q|tag|type|topic|sort|status|saved|days|scope|feed|deleted|limit)$/.test(key))continue;
  if(/(?:[a-z]+:\/\/|\/\/|(?:^|[?&])from=|[\r\n])/i.test(value))continue;
  safe.set(key,value);
 }
 const from='/discover'+(safe.size?'?'+safe:'');
 return from.length<=1010?href+'?from='+encodeURIComponent(from):href;
}

export function guestReply({context,invalidated,...turn}){
 // A single missing source invalidates comparisons across the whole guest transcript.
 if(turn.results?.some(item=>item.unavailable)||invalidated===true&&!context&&turn.results){
   return {reset:true,turn:{reply:'来源已变更或不可用，请重新查询。'}};
 }
 // A fresh independent search may return a new selection alongside invalidated.
 return {reset:invalidated===true,context,turn};
}

// Only translate the old server templates, never user text, titles or summaries.
export function resultText(turn){
 if(!turn.results||turn.derived||turn.card)return turn.reply;
 return turn.reply
  .replace(/，可按编号查看、比较或另存。$/,'，可按编号查看或比较。')
  .replace(/^已选中该条，输入「用第(\d+)个另存」可整理摘记。$/,'已选中第 $1 条，可继续追问。')
  .replace(/^请说具体编号，例如「打开第一个」或「用第二个另存」。$/,'请说具体编号，例如「打开第一个」。')
  .replace(/^请用已显示的编号指定来源。比较需要两个不同编号，另存只能选择一个。$/,'请用已显示的编号指定来源。比较需要两个不同编号。')
  .replace(/^已取消选择，不会创建草稿。$/,'已取消选择。');
}

export function followQuestion(text,inserted,n){
 const body=inserted&&text.startsWith(inserted)?text.slice(inserted.length):text;
 const prefix='第'+n+'条';
 if(body.startsWith(prefix))return {text:body,prefix:undefined};
 return {text:prefix+body,prefix};
}

export function preference(data,account){
 if(data?.account!==account||!['allowed','denied','unset'].includes(data.state)||typeof data.revision!=='string'||!data.revision)throw Error('无法核对账号授权，请重新打开设置。');
 return {state:data.state,revision:data.revision};
}

export function historyBounds(width,preferred){
 const max=Math.min(360,Math.floor(width*.4),width-412);
 return {min:200,max,now:Math.max(200,Math.min(max,preferred))};
}

export function composerKey(event,composing,locked){
 if(event.key!=='Enter'||composing||event.isComposing||event.keyCode===229)return;
 if(event.repeat||locked)return 'ignore';
 if(event.altKey)return 'newline';
 if(!event.shiftKey||event.ctrlKey||event.metaKey)return 'send';
}

// Only a committed, same-tab asset or account hand-off changes the next page's launch state.
export function trackAssetExit(dialog,win){
 let pending;
 function destination(link){
  return link&&dialog.contains(link)&&(!link.target||link.target.toLowerCase()==='_self')&&
   !link.hasAttribute('download')&&link.origin===win.location.origin&&
   /^\/(?:(?:assets|workspace)\/[^/]+|login|register|recover)$/.test(link.pathname);
 }
 if(win.navigation&&win.NavigateEvent&&'sourceElement' in win.NavigateEvent.prototype){
  win.navigation.addEventListener('navigate',event=>{
   pending=!event.hashChange&&destination(event.sourceElement?.closest('a[href]'))?event:null;
  });
 }else{
  // Older browsers lack NavigateEvent. Discard a cancelled attempt on the next interaction.
  const reset=()=>{pending=null;};
  for(const type of ['click','keydown','submit','pageshow'])win.addEventListener(type,reset,true);
  dialog.addEventListener('click',event=>{
   if(event.button===0&&!event.ctrlKey&&!event.metaKey&&!event.shiftKey&&!event.altKey&&
      destination(event.target.closest('a[href]')))pending=event;
  });
 }
 return ()=>{
  const event=pending;pending=null;
  return !!event&&!event.defaultPrevented&&!event.signal?.aborted;
 };
}

export function mountChat({trigger,data,state,resumeStudio,accountForm,remember,invalidate}){
 const {csrf,account}=data,guest=account==='guest',labels=data;
 const dialog=node('dialog');
 dialog.id='capture-chat';
 const assetExit=trackAssetExit(dialog,window);
 dialog.setAttribute('aria-label','AI 资产助手');
 dialog.innerHTML=`
  <div class="chat-resize" role="separator" aria-label="调整助手宽度" aria-orientation="vertical" tabindex="0"></div>
  <div class="chat-top">
   <button class="chat-history" title="历史" aria-label="对话历史" aria-controls="chat-side" aria-expanded="false">☰</button>
   <strong><i class="glass-mark" aria-hidden="true"></i><span>AIDataStory</span></strong>
   <button class="chat-new" type="button" title="新对话" aria-label="新对话">✎</button>
   <button class="chat-zoom" title="放大" aria-label="放大">⛶</button>
   <button class="chat-settings" aria-label="助手设置" title="助手设置">设置</button>
   <button class="chat-more" title="更多" aria-label="更多" aria-expanded="false">•••</button>
   <button class="chat-close" aria-label="收起" title="收起">×</button>
  </div>
  <div class="chat-menu" hidden><button class="chat-position">切换为浮窗</button></div>
  <div class="history-shade" hidden></div>
  <aside id="chat-side" aria-label="对话历史" hidden>
   <div class="history-heading"><strong>对话历史</strong><button type="button" class="history-collapse" title="收起历史" aria-label="收起历史">‹</button></div>
   <nav class="session-groups" aria-label="本次对话" hidden></nav><div class="chat-list"></div>
  </aside>
  <div class="history-divider" role="separator" aria-orientation="vertical" aria-controls="chat-side" aria-label="调整历史栏宽度" tabindex="0" hidden></div>
  <section class="chat-options" hidden><button class="chat-back">← 返回</button>
   <h3>AI 偏好</h3><p>使用远程 AI 时，问题、近期上下文及所选材料的必要节选会发送至火山方舟，可能产生费用。引用资产仅在站内处理。图片须另行勾选本次识别，可见文字不会自动遮挡，请先裁剪或遮挡敏感信息。可随时关闭授权。</p>
   <p class="chat-auth" role="status"></p>
   <button class="chat-allow chat-primary">允许远程 AI</button><button class="chat-revoke">关闭远程 AI</button>
   <button class="chat-reread" hidden>重新读取</button>
   <p class="chat-notice" role="status"></p>
  </section>
  <div class="chat-room">
   <div class="chat-log" role="log" aria-label="对话消息" tabindex="0"></div>
   <div class="chat-bottom">
    <button hidden class="chat-latest">查看新消息 ↓</button>
    <div class="chat-status" role="status"></div>
    <section role="dialog" id="chat-consent" aria-labelledby="consent-title" hidden>
     <strong id="consent-title">允许使用远程 AI？</strong>
     <button class="consent-close" aria-label="暂不选择">×</button>
     <p>使用远程 AI 时，问题、近期上下文及所选材料的必要节选会发送至火山方舟，可能产生费用。引用资产仅在站内处理。图片须另行勾选本次识别，可见文字不会自动遮挡，请先裁剪或遮挡敏感信息。可随时关闭授权。</p>
     <button class="chat-local">不允许</button><button class="chat-grant chat-primary">允许并继续</button>
    </section>
    <div class="material-file" hidden></div>
    <input type="file" class="material-picker" aria-label="选择材料" accept=".pdf,.pptx,.txt,.md,.png,.jpg,.jpeg,.webp" multiple hidden>
    <form class="chat-compose" autocomplete="off">

     <button type="button" class="material-attach" aria-label="添加材料" title="添加文件、图片或引用资产" hidden>＋</button>
     <textarea rows="1" aria-label="对话内容" aria-describedby="chat-keys" placeholder="输入问题，或继续追问…" maxlength="4000" required></textarea>
     <button class="chat-primary" type="submit" aria-label="发送消息" title="发送消息（Enter）">↑</button>
    </form><small id="chat-keys">Enter 发送 · Alt + Enter 换行</small><small class="chat-count"></small>
   </div>
  </div>`;
 document.body.append(dialog);
 const get=s=>dialog.querySelector(s);
 const settings=get('.chat-options'),menu=get('.chat-menu'),room=get('.chat-room'),latest=get('.chat-latest');
 function icon(control,path){
  const namespace='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(namespace,'svg'),line=document.createElementNS(namespace,'path');
  svg.setAttribute('viewBox','0 0 24 24');svg.setAttribute('aria-hidden','true');
  line.setAttribute('d',path);svg.append(line);control.replaceChildren(svg);
 }
 icon(get('.chat-new'),'M12 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7 M10 14l1-4 8-8 3 3-8 8z');
 icon(get('.chat-close'),'M6 6l12 12M6 18L18 6');
 icon(get('.chat-more'),'M5 11a1 1 0 1 0 .1 0 M12 11a1 1 0 1 0 .1 0 M19 11a1 1 0 1 0 .1 0');
 icon(get('.material-attach'),'M5 12h14M12 5v14');
 icon(latest,'M12 4v16M5 13l7 7 7-7');
 latest.setAttribute('aria-label','回到底部');
 let closed=false,context,pendingResults,selectedGroup,exitContext,pendingStudio,blocked=false;
 get('.session-groups').addEventListener('click',()=>{if(!split){drawer=false;syncHistory();}},true);
 const memoryKey=account+':'+state.tab;
 let port;
 // Account pages neither consume nor replace the previous guest draft.
 if(!accountForm)try{port=new SharedWorker('/assistant-memory.mjs',{extendedLifetime:true}).port;}catch{}
 const restoreMemory=port?new Promise(resolve=>{
  port.onmessage=e=>resolve(e.data);port.postMessage({key:memoryKey,action:'read'});
  setTimeout(resolve,500);
 }):null;
 const side=get('#chat-side'),toggle=get('.chat-history'),log=get('.chat-log'),list=get('.chat-list');
 const composer=get('.chat-compose'),entry=get('textarea'),send=composer.querySelector('[type=submit]'),status=get('.chat-status');
 const mobile=matchMedia('(max-width: 720px)');
 const drafts=new Map();
 const consent=get('#chat-consent'),grant=get('.chat-grant'),decline=get('.chat-local'),revoke=get('.chat-revoke');
 let choice,consentRead=0,promptText,inserted;
 dialog.append(consent);
 const allow=get('.chat-allow'),notice=get('.chat-notice'),reread=get('.chat-reread');
 const changes=!guest&&typeof BroadcastChannel==='function'?new BroadcastChannel('assistant:preference'):null;
 let generation=0,sending=false;
 let chat={turns:[]},base,waiting=false,listRequest=0;
 const material=guest?null:materialChat({dialog,entry,log,csrf,account,ready,managed:true,run:sendMaterial,notice:text=>status.textContent=text});
 let workspaceExit,returnCard;
 function beforeNavigate(path,previous){
  const url=new URL(path,location.origin);
  const expected=previous.target?'/workspace/'+previous.target.id:'/workspace/new';
  if(url.origin!==location.origin||url.pathname!==expected||closed||!dialog.open)throw Error('工作区已变化，请重新核对。');
  workspaceExit={offset:log.querySelector('.studio-card')?.getBoundingClientRect().top-log.getBoundingClientRect().top};
  const reset=()=>{workspaceExit=undefined;};
  for(const event of ['pointerdown','keydown','pageshow'])window.addEventListener(event,reset,{once:true,capture:true});
 }
 function focusCard(){
  const anchor=log.querySelector('.studio-open');
  if(!returnCard||!anchor)return;
  const offset=returnCard.offset;returnCard=undefined;
  requestAnimationFrame(()=>{
   if(!anchor.isConnected||!dialog.open)return;
   const card=anchor.closest('.studio-card');
   log.scrollTop+=card.getBoundingClientRect().top-log.getBoundingClientRect().top-(Number.isFinite(offset)?offset:12);
   timeline.pin(card.dataset.originTurn);
   anchor.focus({preventScroll:true});
  });
 }
 const timeline=mountTimeline({dialog,room,log,latest,jumped:()=>studio?.reading()});
 const studio=guest?null:mountStudio({beforeNavigate,dialog,entry,log,csrf,account,ready,legacy:material,run:sendMaterial,notice:text=>status.textContent=text});
 get('.chat-menu').append(get('.chat-settings'));
 if(material){
   composer.classList.add('with-material');
   get('.material-attach').hidden=false;
   entry.placeholder='提问，或粘贴文件和想法…';
 }
 function forgetGuestResults(){
   chat={turns:[]};
   context=pendingResults=selectedGroup=exitContext=undefined;
   port?.postMessage({key:memoryKey,action:'clear'});
 }
 async function request(path,data){
   if(closed)throw Error('登录状态已变化');
   if(path!=='/guest'){
   if(data)data={protocol:2,...data};else path+=(path.includes('?')?'&':'?')+'protocol=2';
   }
   const opts=data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(guest?data:{...data,csrf})}:{};
   const res=await fetch(root+path,{...opts,signal:AbortSignal.timeout(guest&&data?.restore?6000:85000)});
   if(closed)throw Error('登录状态已变化');
   if(!res.ok){
    if(guest&&res.status===400&&data?.context&&!data.restore){
      forgetGuestResults();
      throw Error('之前的查找已失效，请重新查询。');
    }
    const info=await res.json().catch(()=>({}));
    const code=info.error?.code;
    if(!guest&&(res.status===401||res.status===403&&!code))invalidate();
    if(!guest&&code==='FORBIDDEN'){
      // This code also covers a local content refusal. Verify before dropping the draft.
      const session=await fetch('/assistant/bootstrap',{cache:'no-store',redirect:'error'})
        .then(r=>r.ok?r.json():null).catch(()=>null);
      if(session?.account!==account||session.csrf!==csrf)invalidate();
    }
    const labels={
      STALE_SEQ:'会话有更新，请核对最新内容。',MODEL_ERROR:'未能回复，请重试。',ASSIST_UNAVAILABLE:'AI 服务尚不可用。',RATE_LIMITED:'请求较多，请稍后重试。',
      SOURCE_CHANGED:'来源已更新，请重新查找后选择。',SOURCE_UNAVAILABLE:'来源已不可用，请重新查询。',NOTE_REQUIRED:'请先补充自己的摘记。',PREVIEW_EXPIRED:'预览已过期，请重新生成。',PROPOSAL_CONSUMED:'已经保存，请从历史打开草稿。',TAG_DISABLED:'标签已停用，请换个标签。',FORBIDDEN:'请检查登录状态，请勿向模型发送链接或敏感内容。',INVALID_CARD:'字段过长或格式有误，请修改后再试。',REQUEST_IN_FLIGHT:'正在处理，请稍后从历史查看。'};
    throw Object.assign(Error(labels[code]||problems[res.status]||'暂时无法完成，请稍后再试。'),{info,code,httpStatus:res.status});
   }
   const result=await res.json();
   if(closed)throw Error('登录状态已变化');
   return result;
 }
 function message(error){
   return error.name==='TimeoutError'?'请求超时，请先查看历史。':error instanceof TypeError?'网络连接失败。':error.message;
 }
 const separator=get('.history-divider'),shade=get('.history-shade'),collapse=get('.history-collapse');
 const historyKey='assistant:history-width:'+account;
 let split=false,expanded=true,drawer=false,preferred=240;
 try{
   const saved=Number(localStorage.getItem(historyKey));
   if(saved>=200&&saved<=360)preferred=saved;
 }catch{}
 function setHistoryWidth(value){
   const bounds=historyBounds(dialog.clientWidth,value);
   dialog.style.setProperty('--history-width',bounds.now+'px');
   for(const [key,n] of Object.entries(bounds))separator.setAttribute('aria-value'+key,n);
   return bounds.now;
 }
 function persistWidth(){
   try{localStorage.setItem(historyKey,String(preferred));}catch{}
 }
 let origin;
 separator.onpointerdown=e=>{
   if(!e.isPrimary||e.button!==0)return;
   origin=side.offsetWidth-e.clientX;
   separator.setPointerCapture(e.pointerId);
   separator.classList.add('dragging');
 };
 separator.onpointermove=e=>{
   if(separator.hasPointerCapture(e.pointerId))preferred=setHistoryWidth(origin+e.clientX);
 };
 separator.onlostpointercapture=()=>{separator.classList.remove('dragging');persistWidth();};
 separator.ondblclick=()=>{preferred=240;setHistoryWidth(preferred);persistWidth();};
 separator.onkeydown=e=>{
   const {min,max,now}=historyBounds(dialog.clientWidth,preferred);
   const next={ArrowLeft:now-16,ArrowRight:now+16,Home:min,End:max}[e.key];
   if(next===undefined)return;
   e.preventDefault();preferred=setHistoryWidth(next);persistWidth();
 };
 function syncHistory(){
   const open=!guest&&settings.hidden&&(split?expanded:drawer);
   const opening=open&&side.hidden;
   side.hidden=!open;
   separator.hidden=!open||!split;
   shade.hidden=!open||split;
   room.inert=!shade.hidden;
   dialog.classList.toggle('history-split',!separator.hidden);
   toggle.setAttribute('aria-expanded',String(open));
   if(split)setHistoryWidth(preferred);
   if(opening)void refresh();
 }
 function showHistory(open){
   settings.hidden=true;room.hidden=false;
   if(split)expanded=open;else drawer=open;
   syncHistory();
   if(open&&!split)collapse.focus();
   else if(!open)entry.focus({preventScroll:true});
 }
 collapse.onclick=shade.onclick=()=>showHistory(false);
 function returnToChat(){
   settings.hidden=true;room.hidden=false;drawer=false;
   syncHistory();
   entry.focus({preventScroll:true});
 }

 function ready(){
   entry.readOnly=waiting;
   send.disabled=!studio?.running()&&(waiting||(!entry.value.trim()&&!studio?.hasFile()));
   get('.material-attach').disabled=waiting;
   for(const b of dialog.querySelectorAll('.material-stack button,.material-file button'))b.disabled=waiting;
   get('.chat-auth').textContent=guest?'访客仅可在站内查找公开资产。':!choice?(reread.hidden?'正在核对账号授权…':'未能核对账号授权'):
    choice.state==='allowed'?'已允许 · 本账号所有会话':choice.state==='denied'?'已关闭 · 仅站内功能':'未选择 · 旧授权不再生效';
   allow.hidden=!choice||choice.state==='allowed';
   revoke.hidden=!choice||choice.state==='denied';
   revoke.textContent='关闭远程 AI';
   allow.disabled=waiting;
   revoke.disabled=waiting&&!sending;
   decline.disabled=waiting;
   get('.chat-count').textContent=entry.value.length>entry.maxLength-200?entry.value.length+'/'+entry.maxLength:'';
   grant.disabled=send.disabled||!choice;
   for(const b of dialog.querySelectorAll('.chat-empty button,.chat-status button,.card-actions button,.chat-new,.chat-list button'))b.disabled=waiting;
 }
 function hint(){
   status.replaceChildren();
   if(base)status.append(node('span','', '基于 v'+base+' 修改'),button('取消',()=>{base=undefined;hint();}));
 }
 function revise(version){
   base=version;hint();entry.focus();
 }
 function transfer(version){
   if(waiting||!chat.id)return;
   if(entry.value.trim()&&!confirm('还有未发送的内容。只带入所选版本并离开对话？'))return;
   if(document.querySelector('#studio-edit')&&!confirm('离开编辑页会中断当前编辑，仍要打开新建页吗？'))return;
   const form=document.createElement('form');
   form.method='post';form.action='/workspace/capture';
   for(const [name,value] of Object.entries({sessionId:chat.id,version,csrf})){
     form.append(Object.assign(node('input'),{type:'hidden',name,value}));
   }
   dialog.append(form);form.submit();form.remove();
 }
 async function submit(op,data){
   const key=data.requestId;
   try{return await request('/'+op,data);}
   catch(err){
     if(!key||err.info)throw err;
     const recovered=await request('/requests/'+key+'?op='+op).catch(()=>null);
     if(recovered?.status==='succeeded')return recovered;
     throw Error('连接中断，请先刷新历史查看结果，再决定是否重试。');
   }
 }
 async function decide(turn,save){
   if(waiting)return;
   waiting=true;ready();
   try{
     const args={id:chat.id,seq:chat.seq,proposalId:turn.proposalId};
     if(!save)chat=await request('/cancel',args);
     else{
       const payload={...args,confirmed:true,requestId:crypto.randomUUID()};
       try{chat=await submit('save-draft',payload);}
       catch(e){
         if(e.code!=='DUPLICATE_REVIEW')throw e;
         const names=e.info.matches.map(m=>m.title).filter(Boolean).join('、');
         if(!confirm('发现相似资产 '+names+(turn.card.action==='update'?'。仍要更新当前工作版吗？':'。仍要创建独立草稿吗？')))return;
         chat=await submit('save-draft',{...payload,confirmation:e.info.confirmation,requestId:crypto.randomUUID()});
       }
     }
     base=undefined;render();hint();
     status.textContent=save?(turn.card.action==='update'?'已更新工作版，公开版本不变。':'已存入我的草稿。'):'已取消，未写入资产。';
     if(save)[...log.querySelectorAll('.draft-link')].at(-1)?.focus();
   }catch(e){
     if(e.code==='STALE_SEQ')await reloadChat();
     if(['SOURCE_CHANGED','SOURCE_UNAVAILABLE','PREVIEW_EXPIRED'].includes(e.code)){
       turn.cancelled=true;render();
     }
     status.textContent=e.code==='SOURCE_CHANGED'?'资产已更新，请重新查看差异。':message(e);
   }finally{waiting=false;ready();}
 }
 let expiryTimer;
 function proposal(turn,latest){
   const state=proposalState(turn,latest);
   const update=turn.card.action==='update';
   if(state==='saved'){
     const link=node('a','draft-link',update?'已保存 · 查看工作版':'已保存 · 查看草稿');
     link.href='/workspace/'+encodeURIComponent(turn.saved);
     return link;
   }
   if(state==='inactive')return node('small','','预览已取消或更新');
   const expired=()=>node('small','','预览已过期，请重新生成。');
   if(state==='expired')return expired();
   const card=renderCard(turn.card,labels);
   const actions=node('div','card-actions');
   if(!update&&!turn.derived)actions.append(button('预览填入',()=>{
     const editor=document.querySelector('#studio-edit');
     if(!editor||editor.elements.type.value!==turn.card.type)return transfer(turn.card.version);
     if(!confirm('预览将列出建议字段。核对后手动勾选填入，不会自动保存。'))return;
     close();document.dispatchEvent(new CustomEvent('assistant-preview',{detail:turn.card.fields}));
   }));
   actions.append(button('取消',()=>decide(turn,false)),button('继续调整',()=>revise(turn.card.version)),
     button(update?'确认保存修改':'确认创建草稿',()=>decide(turn,true),'chat-primary'));
   if(turn.card.fields.tags)card.append(node('small','','标签名全平台共用。'));
   card.append(node('small','',update?'仅更新工作版，公开版本不变':'仅保存草稿，公开版本不变'),actions);
   expiryTimer=setTimeout(()=>card.replaceWith(expired()),turn.expires-Date.now());
   return card;
 }
 function render(received=false){
   clearTimeout(expiryTimer);
   const latestCard=chat.turns.findLast(turn=>turn.card);
   remember({id:chat.id});
   log.replaceChildren();
   if(!chat.turns.length){
     const intro=node('div','chat-empty');
     intro.append(node('strong','',guest?'想找什么资产？':'今天想整理什么？'));
     if(guest)intro.append(node('p','','可查公开资产，登录后可查看自己的资产并保存草稿。仅本页签保留。'));
     const star=node('i','glass-mark');star.setAttribute('aria-hidden','true');intro.prepend(star);
     log.append(intro);
   }
   if(chat.before)log.append(button('查看更早消息',async()=>{
     if(waiting)return;
     waiting=true;ready();
     try{
       const prev=await request('/'+chat.id+'?before='+chat.before);
       const gap=log.scrollHeight-log.scrollTop;
       chat.turns.unshift(...prev.turns);chat.before=prev.before;
       render();log.scrollTop=log.scrollHeight-gap;
     }catch(e){status.textContent=message(e);}finally{waiting=false;ready();}
   }));
   for(const turn of chat.turns){
     const response=node('section','chat-response');
     response.append(node('div','chat-reply',turn.results?.length&&!turn.derived?resultText(turn).replace('显示前 ','找到 '):resultText(turn)));
     if(turn.loginRequired)response.append(Object.assign(node('a','draft-link','登录后继续'),{href:'/login'}));
     if(turn.results?.length){
       const list=node('div','chat-results');
       const ask=text=>{if(waiting)return;if(entry.value.trim()){status.textContent='请先处理尚未发送的内容。';return;}inserted=undefined;selectedGroup=turn.group;entry.value=text;ready();entry.focus();if(!/^比较/.test(text))sendTurn();};
       for(const item of turn.results){
         const box=node('section','chat-result');
         if(item.unavailable)box.append(node('span','',item.n+' · 来源已变更或不可用'));
         else{
           const link=node('a','',item.title);
           link.title=item.version?'打开来源 · 修订 '+item.version:'打开来源';
           link.href=publicResultLink(item.href.replace(/^\/workspace\//,'/assets/'),location);
           link.addEventListener('click',()=>{exitContext=turn.group;link.href=publicResultLink(item.href.replace(/^\/workspace\//,'/assets/'),location);});
           const meta=node('div','result-meta');
           meta.append(node('span','',String(item.n).padStart(2,'0')),node('small','',item.type+' · '+(item.href.startsWith('/workspace/')?'我的资产':'公开')));
           box.append(meta,link,node('p','',item.summary||'暂无摘要'));
           if((turn.group||!guest&&turn===chat.turns.at(-1))&&!turn.derived){
             const follow=button('继续问',()=>{
               if(waiting)return;
               const next=followQuestion(entry.value,inserted,item.n);
               selectedGroup=turn.group;inserted=next.prefix;
               entry.value=next.text;
               entry.focus();entry.setSelectionRange(next.text.length,next.text.length);ready();
             },'result-follow');
             follow.setAttribute('aria-label','继续追问第 '+item.n+' 条');
             box.append(follow);
           }
         }
         list.append(box);
       }
       list.dataset.count=Math.min(turn.results.length,6);response.append(list);
       if(guest&&turn.results.length>2){
        const toggle=button('',()=>{turn.expanded=!turn.expanded;sync();});
        function sync(){
         list.classList.toggle('folded',!turn.expanded);
         toggle.textContent=turn.expanded?'收起':'展开全部 '+turn.results.length+' 项';
         toggle.setAttribute('aria-expanded',String(!!turn.expanded));
        }
        toggle.className='group-fold';sync();response.append(toggle);
       }
       if(turn.group||!guest&&turn===chat.turns.at(-1)){
         if(turn.derived)response.append(button('取消来源',()=>ask('取消来源')));
         if(turn.more)response.append(button('查看更多',()=>ask('展开更多')));
         if(!turn.derived&&turn.results.filter(item=>!item.unavailable).length>=2&&!/并列|对比|比较结果/.test(turn.reply)&&!/比较|对比|比一比|差异|区别|哪个更|compare|versus/i.test(turn.text)){
           const [a,b]=turn.results.filter(item=>!item.unavailable);
           response.append(button('比较前两项',()=>ask('比较第'+a.n+'和第'+b.n+'个')));
         }
       }
     }
     if(turn.card)response.append(proposal(turn,latestCard));
     if(turn.text){
      const user=node('div','chat-user',turn.text);
      user.dataset.turnId=turn.turnId||turn.id||(turn.turnId=crypto.randomUUID());
      log.append(user);
     }
     log.append(response);
   }
   material?.show();studio?.show();
   const last=log.lastElementChild;
   if(received&&last?.querySelector('.chat-results'))log.scrollTop+=last.getBoundingClientRect().top-log.getBoundingClientRect().top-16;
   else log.scrollTop=log.scrollHeight;
 }
 // Park only opaque live Studio IDs. Every switch revalidates the server session.
 const parked=new Map();
 let activeNumber,serial=0;
 function mayLeave(){
  if(studio?.hasConflict())return confirm('切换对话将放弃尚未取回的修改，继续吗？');
  if(!studio?.resumeId()&&entry.value.trim())return confirm('切换对话可能放弃未发送的文字和材料，是否继续？');
  return !studio?.active()&&!studio?.hasFile()&&!entry.value.trim()||
   confirm('切换对话后可从本页历史重开有效预览。未提交的附件将移除，是否继续？');
 }
 async function leaveConfirmed(){
  if(!studio)return true;
  waiting=true;ready();
  try{return await studio.prepareLeave()&&!closed;}
  finally{waiting=false;ready();}
 }
 function park(){
  const id=studio?.resumeId();
  if(!id)return;
  const count=log.querySelectorAll('.chat-user').length;
  const receipt=studio.pendingReceipt();
  const kind=receipt?'待核对':log.querySelector('.studio-card')?'资产整理':log.querySelector('.studio-results')?'资产查询':'日常对话';
  parked.set(id,{receipt,text:studio.pendingText(),selection:[entry.selectionStart,entry.selectionEnd],timeline:timeline.snapshot(),top:log.scrollTop,at:Date.now(),number:activeNumber||++serial,count,kind});
  activeNumber=undefined;
  studio.clear(true);
 }
 async function resumeParked(id){
  if(waiting||!parked.has(id)||!mayLeave()||!await leaveConfirmed())return;
  const prior=parked.get(id);
  waiting=true;ready();
  try{
   select({turns:[]});
   const result=await studio.restore(id,undefined,prior.receipt);
   if(closed)return;
   if(result===true){
    timeline.restore(prior.timeline);
    activeNumber=prior.number;
    entry.value=prior.text;
    entry.setSelectionRange(...prior.selection);
    log.scrollTop=prior.top;
    entry.focus({preventScroll:true});
    parked.delete(id);
   }else{
    timeline.reset();
    if(result==='account')parked.clear();
    else if(result==='expired')parked.delete(id);
    else if(result==='retry')status.textContent='连接中断，已保留本页输入和定位，请从历史重新打开。';
   }
  }finally{waiting=false;ready();if(!side.hidden)refresh();}
 }
 function select(next){
   const current=studio?.resumeId();park();
   timeline.reset();studio?.clear();
   material?.clear();
   consent.hidden=true;
   if(chat.id&&!current)drafts.set(chat.id,{text:entry.value,base,inserted});
   chat=next;
   const draft=drafts.get(chat.id);
   entry.value=draft?.text||'';
   base=draft?.base;inserted=draft?.inserted;
   hint();
   returnToChat();
   render();ready();
   entry.focus({preventScroll:true});
 }
 async function openRow(row,remove){
   if(waiting)return;
   if(!remove&&(!mayLeave()||!await leaveConfirmed()))return;
   if(remove&&!confirm('删除「'+row.title+'」及全部消息和卡片？此操作无法撤销。'))return;
   waiting=true;ready();
   try{
     if(remove){
       await request('/delete',{id:row.id,seq:row.seq});
       if(row.id===chat.id)select({turns:[]});
       drafts.delete(row.id);
     }else{
       select(await request('/'+row.id));
     }
     if(!side.hidden)refresh();
   }catch(err){
     if(closed)return;
     if(err.httpStatus===404&&row.id===chat.id){select({turns:[]});drafts.delete(row.id);}
     list.replaceChildren(node('p','',err.httpStatus===404?'这段对话已失效，请刷新历史。':message(err)),button('刷新历史',refresh));
   }finally{waiting=false;ready();}
 }
 async function refresh(){
   const current=++listRequest;
   if(!list.childElementCount)list.append(node('p','','正在读取…'));
   list.setAttribute('aria-busy','true');
   try{
     const rows=await request('');
     if(closed||current!==listRequest)return;
     const top=list.scrollTop;
     const focused=list.contains(document.activeElement)?document.activeElement:null;
     const index=[...list.children].indexOf(focused?.closest('.chat-row'));
     list.replaceChildren();
     for(const [id,data] of [...parked].reverse()){
       const item=button('',()=>resumeParked(id),'chat-pick');
       item.append(node('span','',data.kind+' '+data.number+' · '+data.count+' 轮'),node('small','',date.format(new Date(data.at))+' · 重开时核权'));
       const line=node('div','chat-row');line.dataset.id='session-'+data.number;line.append(item);list.append(line);
     }
     if(!rows.length&&!parked.size)list.append(node('p','history-empty','暂无其他历史对话。'));
     for(const row of rows){
       const line=node('div','chat-row');
       const open=button('',()=>openRow(row,false),'chat-pick');
       open.append(node('span','',row.title),node('small','',date.format(new Date(row.updated))));
       open.title=row.title;
       if(row.id===chat.id)open.setAttribute('aria-current','true');
       const del=button('删除',()=>openRow(row,true),'chat-delete');
       del.title='删除对话';del.setAttribute('aria-label','删除对话：'+row.title);
       line.dataset.id=row.id;
       line.append(open,del);list.append(line);
     }
     list.scrollTop=top;
     ready();
     if(index>=0){
       const id=focused.closest('.chat-row').dataset.id;
       const row=[...list.children].find(line=>line.dataset.id===id);
       (row?.querySelector('.'+focused.className)||collapse).focus({preventScroll:true});
     }
   }catch(err){
     if(!closed&&current===listRequest)list.replaceChildren(node('p','',message(err)),button('重试加载',refresh));
   }finally{if(current===listRequest)list.removeAttribute('aria-busy');}
 }
 async function reloadChat(){
   if(!chat.id)return;
   try{
     chat=await request('/'+chat.id);
     base=undefined;render();
   }catch(err){
     if(err.info&&err.code!=='STALE_SEQ'){drafts.clear();entry.value='';chat={turns:[]};render();}
     status.textContent=message(err);
   }
 }
 function showConsent(open){
   promptText=open?entry.value:undefined;
   consent.hidden=!open;

   ready();
   if(dialog.open)(open?decline:entry).focus({preventScroll:true});
 }
 async function readChoice(){
   if(guest||closed)return false;
   const id=++consentRead;
   choice=undefined;notice.textContent='';reread.hidden=true;ready();
   try{
     const data=await request('/consent');
     if(closed||id!==consentRead)return false;
     if(data.account!==account){invalidate();return false;}
     choice=preference(data,account);
     if(choice.state==='denied'){blocked=false;studio?.forgetSuggestions();}
     return true;
   }catch(error){
     if(id===consentRead){notice.textContent=message(error);reread.hidden=false;}
     return false;
   }finally{ready();}
 }
 async function permission(enabled,fromPrompt=false){
   if(guest||!choice||closed||waiting&&(!sending||enabled))return;
   const pending=fromPrompt&&!consent.hidden&&promptText===entry.value?promptText:null;
   if(fromPrompt&&pending===null)return;
   if(!enabled){studio?.stop();studio?.forgetSuggestions();}
   const token=++generation;
   ++consentRead;
   const revision=choice.revision;
   sending=false;waiting=true;consent.hidden=true;
   hint();ready();notice.textContent='正在保存…';
   try{
     const data=await request('/consent',{scope:'account-ai',account,revision,enabled});
     if(token!==generation||closed)return;
     if(data.account!==account){invalidate();return;}
     choice=preference(data,account);
     if(choice.state!==(enabled?'allowed':'denied'))throw Error('授权状态已变化。');
     blocked=false;
     changes?.postMessage(account);document.dispatchEvent(new Event('ai-consent-changed'));
     notice.textContent=enabled?'已允许。可随时关闭。':'已关闭。已发送内容无法收回。';
     if(fromPrompt&&dialog.open&&!document.hidden&&promptText===pending&&entry.value===pending){
       promptText=undefined;
       if(enabled||studio?.intent(entry.value)){
         waiting=false;
         return sendTurn();
       }
       status.textContent='未发送，已记住拒绝。仍可查找站内资产。';
       entry.focus();
     }
   }catch(err){
     if(token!==generation||closed)return;
     if(!enabled)blocked=true;
     await readChoice();
     if(choice?.state==='denied')blocked=false;
     const info=err.code==='STALE_CONSENT'?'授权状态已变化，请核对设置。':'未确认保存，请在设置中核对后重试。';
     notice.textContent=info;status.replaceChildren(node('span','',info),button('前往设置',openSettings));
   }finally{
     if(token===generation){
       waiting=false;ready();
       if(!settings.hidden)(choice?.state==='allowed'?revoke:allow).focus();
     }
   }
 }
 if(changes)changes.onmessage=async e=>{
   if(closed||e.data!==account)return;
   promptText=undefined;consent.hidden=true;
   if(sending){studio?.stop();generation++;sending=waiting=false;render();}
   await readChoice();
   status.textContent='账号授权已变更，未自动发送。';
 };
 async function sendMaterial(intent){
   if(waiting||closed)return;
   const text=entry.value,token=++generation;
   const valid=()=>token===generation&&!closed;
   waiting=true;consent.hidden=true;ready();status.replaceChildren();
   try{
     if(intent.kind==='studio')sending=true;
     if(['file','text','refine'].includes(intent.kind)||intent.kind==='studio'&&!intent.hold&&!intent.markdown&&!intent.save&&!intent.undo&&!intent.skip){
       if(!await readChoice()||!valid())return;
       if(choice.state==='unset'){
         if(dialog.open)showConsent(true);
         return;
       }
     }
     const result=await (intent.kind==='studio'?studio:material).execute(intent,text,choice,valid);
     if(!valid())return;
     if(result?.separate){
       const validScope=()=>{
         if(waiting||!valid()||studio.resumeId()!==result.separate)return false;
         if(entry.value===text&&result.unchanged()&&!studio.hasConflict())return true;
         status.textContent='输入或材料已变化，请核对后再试。';return false;
       };
       const scope=result.chooseScope?'新建一份，还是修改原稿？':'已保留原稿。';
       const carry=result.files?'原句和本次本地附件':'这句话';
       const refs=result.references?'引用需重新选择。':'';
       status.replaceChildren(scope+'另录只带入'+carry+'，不会自动发送。'+refs,button('在新对话录入',()=>{
         if(!validScope())return;
         entry.value='';inserted=base=selectedGroup=undefined;
         showMenu(false);select({turns:[]});
         result.move();
         entry.value=text;entry.setSelectionRange(text.length,text.length);
         ready();entry.focus({preventScroll:true});
         if(!side.hidden)refresh();
       },'chat-separate'));
       if(result.chooseScope)status.append(button('修改原稿',()=>{
         if(!validScope())return;
         status.textContent='请核对追加内容后发送。';
         entry.value='追加到当前预览，'+text;ready();entry.focus();
       },'chat-append'));
       status.append(button('取消',()=>{status.replaceChildren();entry.focus();}));
     }
     if(result?.keep)return;
     if(!['owned','save'].includes(intent.kind)||material.intent(text)?.kind==='save'){
       entry.value='';inserted=base=undefined;drafts.delete(chat.id);
     }
     if(intent.kind==='owned')entry.value='';
     if(intent.kind!=='studio'||intent.markdown)material.choose();
   }catch(error){
     if(valid())status.textContent=error instanceof TypeError?'未能完成请求，请检查连接并重试。':error.message;
   }finally{
     if(valid()){
       waiting=sending=false;ready();
       if(dialog.open&&consent.hidden&&!log.contains(document.activeElement)&&!get('.turn-rail').contains(document.activeElement))entry.focus({preventScroll:true});
     }
   }
 }
 async function sendTurn(){
   const text=entry.value;
   const intent=studio?.intent(text);
   if(blocked&&!intent?.hold&&!intent?.site){status.replaceChildren(button('请先在设置中核对授权',openSettings));return;}
   if(intent)return sendMaterial(intent);
   if(waiting||!text.trim())return;
   const token=++generation;
   waiting=sending=true;consent.hidden=true;ready();
   status.replaceChildren();
   get('.chat-empty')?.remove();
   const bubble=node('div','chat-user',text),pending=node('div','chat-pending',/(找|查|搜|看公开库|比较|展开|打开第)/.test(text.trim())?'正在查找…':'正在回复…');
   log.dispatchEvent(new Event('turnstart'));log.append(bubble,pending);log.scrollTop=log.scrollHeight;
   const began=performance.now();
   const timer=setInterval(()=>{pending.textContent='等待回复中 · '+((performance.now()-began)/1000).toFixed(1)+' 秒';},500);
   try{
     let result;
     if(guest){
       const current=selectedGroup||context;
       const previous=guestGroups();
       const {revoked,...response}=await request('/guest',{text,context:current,...previous.length?{previous}:{}});
       const {reset,context:next,turn}=guestReply(response);
       if(token!==generation)return;
       if(reset){
        if(!Array.isArray(revoked)||revoked.length!==previous.length)forgetGuestResults();
        else{
         port?.postMessage({key:memoryKey,action:'clear'});
         chat.turns=chat.turns.map(old=>{
          if(!old.group)return old;
          const slots=revoked[previous.indexOf(old.group)];
          if(!slots)return {expiredGroup:old.group,reply:'这组结果已过期，请重新查询。'};
          if(!old.results.some(r=>slots.includes(r.n)))return old;
          return {group:old.group,reply:'部分来源已变更或不可用。',expanded:old.expanded,
           results:old.results.map(r=>slots.includes(r.n)?{n:r.n,unavailable:true}:r)};
         });
        }
       }
       selectedGroup=undefined;context=next;
       const recent=chat.turns.filter(t=>!t.group||t.group===current||previous.includes(t.group));
       result={turns:[...recent,{...turn,text,group:turn.results?.length?previous[response.origin]||next:undefined}]};
     }else result=await submit('turn',{id:chat.id,seq:chat.seq,text,action:'chat',account,revision:choice?.revision,base,requestId:crypto.randomUUID()});
     if(token!==generation)return;
     drafts.delete(chat.id);
     material?.advance();
     entry.value='';inserted=undefined;chat=result;base=undefined;
     const top=log.scrollTop,reading=log.scrollHeight-log.clientHeight-top>60;
     render(true);hint();
     latest.hidden=!reading;if(reading)log.scrollTop=top;
     if(!side.hidden)refresh();
   }catch(err){
     if(token!==generation)return;
     sending=false;ready();
     render();hint();
     if(err.code==='CONSENT_REQUIRED'){
       if(!await readChoice()||choice?.state!=='unset'){
         status.replaceChildren(node('span','','请核对远程 AI授权。'),button('前往设置',openSettings));
       }else if(token===generation&&entry.value===text&&dialog.open&&settings.hidden)showConsent(true);
     }else if(err.code==='CONSENT_DENIED'||err.code==='STALE_CONSENT'){
       await readChoice();
       status.replaceChildren(node('span','',err.code==='CONSENT_DENIED'?'远程 AI已关闭，未发送。':'授权已变化，请重新核对。'),button('前往设置',openSettings));
     }else if(err.code==='STALE_SEQ'){
       await reloadChat();
       status.textContent=message(err);
     }else{
       status.append(node('span','',message(err)),button('重试',sendTurn));
     }
   }finally{
     clearInterval(timer);
     if(token===generation){
       waiting=sending=false;ready();
       if(dialog.open&&!get('.chat-room').inert)(consent.hidden?entry:decline).focus({preventScroll:true});
     }
   }
 }
 get('.consent-close').onclick=()=>showConsent(false);
 allow.onclick=()=>permission(true);
 reread.onclick=readChoice;
 revoke.onclick=()=>permission(false);
 grant.onclick=()=>permission(true,true);
 decline.onclick=()=>permission(false,true);
 latest.onclick=()=>{log.scrollTop=log.scrollHeight;latest.hidden=true;};
 let composing=false,compositionEnd=-Infinity;
 entry.addEventListener('compositionstart',()=>{composing=true;});
 entry.addEventListener('compositionend',()=>{composing=false;compositionEnd=performance.now();});
 composer.onsubmit=e=>{e.preventDefault();if(!composing)sendTurn();};
 entry.onkeydown=e=>{
   const action=composerKey(e,composing,waiting||performance.now()-compositionEnd<80);
   if(!action)return;
   e.preventDefault();
   if(action==='send'&&(entry.value.trim()||studio?.hasFile()))sendTurn();
   if(action==='newline'&&entry.value.length-entry.selectionEnd+entry.selectionStart<entry.maxLength){
     if(inserted&&entry.selectionStart<inserted.length)inserted=undefined;
     entry.setRangeText('\n',entry.selectionStart,entry.selectionEnd,'end');
     entry.dispatchEvent(new Event('input',{bubbles:true}));
   }
 };
 entry.onbeforeinput=()=>{
   if(inserted&&entry.selectionStart<inserted.length)inserted=undefined;
 };
 entry.oninput=()=>{
   if(inserted&&!entry.value.startsWith(inserted))inserted=selectedGroup=undefined;
   consent.hidden=true;hint();ready();
 };
 const resize=get('.chat-resize'),position=get('.chat-position'),zoom=get('.chat-zoom'),more=get('.chat-more');
 const prefsKey='assistant:panel:'+account;
 let width=420,centered=false,large=!!state.large,initialized=false;
 try{
  const prefs=JSON.parse(localStorage.getItem(prefsKey));
  if(Number.isFinite(prefs?.width))width=prefs.width;
  centered=!!prefs?.centered;
 }catch{}
 function size(){
  const max=Math.min(680,innerWidth-32),px=Math.max(360,Math.min(max,width));
  document.documentElement.style.setProperty('--assistant-width',px+'px');
  for(const [key,value] of Object.entries({min:360,max,now:px}))resize.setAttribute('aria-value'+key,value);
  resize.dataset.width=px+'px';
  const viewport=window.visualViewport;
  if(viewport){
   dialog.style.setProperty('--chat-height',viewport.height+'px');
   dialog.style.setProperty('--chat-top',viewport.offsetTop+'px');
  }
 }
 function adjust(value){
  width=Math.max(360,Math.min(680,innerWidth-32,value));size();
  try{localStorage.setItem(prefsKey,JSON.stringify({width,centered}));}catch{}
 }
 resize.onkeydown=e=>{
  const px=Number(resize.getAttribute('aria-valuenow'));
  const value={ArrowLeft:px+16,ArrowRight:px-16,Home:360,End:680}[e.key];
  if(value){e.preventDefault();adjust(value);}
 };
 resize.ondblclick=()=>adjust(420);
 let resizeStart;
 resize.onpointerdown=e=>{resizeStart=dialog.offsetWidth+e.clientX;resize.setPointerCapture(e.pointerId);resize.classList.add('dragging');};
 resize.onpointermove=e=>{if(resize.hasPointerCapture(e.pointerId))adjust(resizeStart-e.clientX);};
 resize.onlostpointercapture=()=>resize.classList.remove('dragging');
 function compactHeader(){
  const compact=dialog.clientWidth<450;
  dialog.classList.toggle('compact',compact);
  dialog.classList.toggle('icon-brand',!guest&&compact);
  const create=get('.chat-new');
  if(dialog.clientWidth<360){if(create.parentNode!==menu)menu.prepend(create);}
  else if(create.parentNode===menu)(zoom.parentNode===menu?more:zoom).before(create);
  if(compact&&!mobile.matches){
   if(zoom.parentNode!==menu)menu.prepend(zoom);
   zoom.textContent=zoom.title;
  }else{
   if(zoom.parentNode===menu)more.before(zoom);
   icon(zoom,large?'M9 3v6H3M15 3v6h6M9 21v-6H3M15 21v-6h6':'M3 9V3h6M15 3h6v6M3 15v6h6M15 21h6v-6');
  }
 }
 new ResizeObserver(compactHeader).observe(dialog);
 function layout(){
  const top=log.scrollTop,focus=document.activeElement;
  const modal=mobile.matches||centered||large;
  if(dialog.open&&dialog.matches(':modal')!==modal)dialog.close();
  dialog.classList.toggle('floating',!modal);
  dialog.classList.toggle('large',large&&!mobile.matches);
  size();
  if(!dialog.open)modal?dialog.showModal():dialog.show();
  const nextSplit=!guest&&large&&!mobile.matches&&dialog.clientWidth>=1200;
  if(nextSplit!==split){
    split=nextSplit;expanded=false;drawer=false;
  }
  syncHistory();
  position.hidden=mobile.matches||large;
  position.textContent=centered?'移到右侧':'居中显示';
  zoom.hidden=mobile.matches;studio?.place();
  if(mobile.matches)showMenu(false);
  zoom.title=large?'还原':'放大';zoom.setAttribute('aria-label',zoom.title);
  compactHeader();
  trigger.setAttribute('aria-expanded','true');
  remember({open:true,large});
  log.scrollTop=top;
  (dialog.contains(focus)&&focus.offsetWidth?focus:entry).focus({preventScroll:true});
 }
 window.addEventListener('resize',()=>{if(dialog.open)layout();});
 window.addEventListener('scroll',()=>{if(dialog.open)size();},{passive:true});
 window.visualViewport?.addEventListener('resize',size);
 window.visualViewport?.addEventListener('scroll',size);
 function showMenu(open){
  menu.hidden=!open;more.setAttribute('aria-expanded',String(open));
 }
 more.onclick=()=>showMenu(menu.hidden);
 position.onclick=()=>{
  centered=!centered;showMenu(false);
  try{localStorage.setItem(prefsKey,JSON.stringify({width,centered}));}catch{}
  layout();
 };
 zoom.onclick=()=>{large=!large;showMenu(false);layout();};
 async function openSettings(){
  showMenu(false);drawer=false;room.hidden=true;settings.hidden=false;syncHistory();
  showConsent(false);settings.querySelector('.chat-back').focus();
  await readChoice();
 }
 get('.chat-settings').onclick=openSettings;
 get('.chat-back').onclick=returnToChat;
 function close(){
  promptText=undefined;
  remember({open:false,top:log.scrollTop});
  studio?.dismissPicker(false);showMenu(false);consent.hidden=true;dialog.close();trigger.setAttribute('aria-expanded','false');trigger.focus({preventScroll:true});
 }
 get('.chat-close').onclick=close;
 dialog.oncancel=e=>e.preventDefault();
 dialog.onkeydown=e=>{
  e.stopPropagation();
  if(!consent.hidden&&e.key==='Tab'){
   const controls=[get('.consent-close'),decline,grant];
   const index=controls.indexOf(document.activeElement);
   e.preventDefault();controls[(index+(e.shiftKey?2:1))%3].focus();return;
  }
  if(e.key!=='Escape'||e.isComposing||e.keyCode===229)return;
  e.preventDefault();
  if(e.repeat)return;
  if(!menu.hidden){showMenu(false);more.focus();}
  else if(!consent.hidden)showConsent(false);
  else if(!settings.hidden||drawer)returnToChat();
  else if(studio?.dismissPicker())return;
  else if(timeline.escape())return;
  else if(large&&!zoom.hidden)zoom.click();
  else close();
 };
 get('.chat-new').onclick=async()=>{
  if(waiting)return;
  if(!mayLeave()||!await leaveConfirmed()){
    entry.focus();return;
  }
  if(!chat.id)inserted=base=undefined;
  if(guest)forgetGuestResults();
  showMenu(false);select({turns:[]});
  if(!side.hidden)refresh();
 };
 toggle.hidden=guest;entry.maxLength=guest?2000:40000;
 toggle.onclick=()=>{showMenu(false);showHistory(side.hidden);if(side.hidden)entry.focus();};
 // Only the original signed references cross a navigation in tab memory.
 function guestGroups(){
  return [...new Set(chat.turns.map(t=>t.group||t.expiredGroup).filter(Boolean))].slice(-8);
 }
 async function restoreResults(saved){
  const token=generation,turns=[],until=performance.now()+12000;
  const refs=typeof saved==='string'?[saved]:saved.refs?.slice(-8)||[];
  const selected=typeof saved==='string'?saved:saved.selected;
  context=undefined;
  for(const ref of refs){
   if(closed||generation!==token)return;
   try{
    if(performance.now()>until)throw Error('核对超时');
    const data=await request('/guest',{restore:true,context:ref});
    if(closed||generation!==token)return;
    if(data.context===ref&&data.results?.length){
     turns.push({...guestReply(data).turn,group:ref});
     if(ref===selected)context=ref;
    }else{
     turns.push({reply:'来源已变更或不可用，请重新查询。',expiredGroup:ref,results:data.results});
    }
   }catch{
    if(closed||generation!==token)return;
    turns.push({reply:'无法核对上次的公开结果，请重新查询。',expiredGroup:ref});
   }
  }
  if(!closed&&generation===token)chat={turns};
 }
 async function restore(){
  if(initialized)return;
  initialized=true;
  const previous=await restoreMemory;
  if(closed)return;
  if(guest&&previous?.context)await restoreResults(previous.context);
  if(closed)return;
  if(!guest&&/^[a-f0-9-]{36}$/.test(state.id)){
   chat.id=state.id;await reloadChat();
  }
  if(previous?.id===chat.id){
    entry.value=previous?.text||'';
    inserted=previous?.inserted;
    if(previous?.selection)entry.setSelectionRange(...previous.selection);
    if(previous&&previous.studioId===resumeStudio){
     returnCard=previous?.workspaceExit;
     timeline.restore(previous.timeline);
     activeNumber=previous.activeNumber;serial=previous.serial||0;
     for(const [id,data] of previous.parked||[])parked.set(id,data);
    }
  }
  if(studio&&resumeStudio)await studio.restore(resumeStudio,previous?.exitGroup);
  if(closed)return;
  render();ready();
 }
 return {
  csrf,close,settings:openSettings,opened:()=>dialog.open,
  async open(){
   const fresh=!initialized;
   await Promise.all([restore(),!guest&&!waiting&&readChoice()]);
   if(closed)return;
   if(!fresh&&!waiting)await studio?.recheck();
   if(!fresh&&!waiting&&chat.id)await reloadChat();
   if(closed)return;
   const visible=!side.hidden;
   if(!dialog.open){expanded=false;drawer=false;room.hidden=false;settings.hidden=true;}
   layout();log.scrollTop=state.top??log.scrollHeight;focusCard();
   if(visible&&!side.hidden)refresh();
  },
  async refresh(){
   if(pendingStudio&&!waiting){
    const {id,group}=pendingStudio;pendingStudio=undefined;
    await studio.restore(id,group);focusCard();
   }
   if(guest&&pendingResults){
    const saved=pendingResults;pendingResults=undefined;
    waiting=true;ready();
    try{await restoreResults(saved);}
    finally{waiting=false;if(!closed){render();ready();}}
   }
   if(!dialog.open)return;
   if(!guest&&!waiting){
     await readChoice();
     if(choice?.state!=='unset'&&!consent.hidden)showConsent(false);
   }
   if(!side.hidden&&!waiting)refresh();
   if(!waiting)await studio?.recheck();
   if(waiting||!chat.id)return;
   const top=log.scrollTop;
   await reloadChat();ready();log.scrollTop=top;
  },
  hide(persisted){
   if(closed)return;
   const leaving=(assetExit()||!!workspaceExit)&&dialog.open;
   if(persisted)returnCard=workspaceExit;
   const studioId=studio?.resumeId(),exitGroup=studio?.exitGroup(leaving);
   const saved=guest&&!sending?{refs:guestGroups(),selected:leaving&&exitContext||selectedGroup||context}:undefined;
   // Never restore live Studio DOM from the browser's back-forward cache.
   if(persisted){
    if(studioId)pendingStudio={id:studioId,group:exitGroup};
    studio?.clear(true);
    if(guest){
     pendingResults=saved;
     context=undefined;chat={turns:[]};log.replaceChildren();
    }
    if(!leaving)return;
   }
   if(!persisted)promptText=undefined;
   remember({id:chat.id,studioId,top:dialog.open?log.scrollTop:state.top,...(leaving?{open:false,assetExit:true}:{})});
   port?.postMessage({key:memoryKey,action:'save',value:{exitGroup,context:saved,id:chat.id,text:entry.value,inserted,studioId,workspaceExit,parked:[...parked],serial,activeNumber,timeline:timeline.snapshot(),selection:[entry.selectionStart,entry.selectionEnd,entry.selectionDirection]}});
   if(!persisted){dialog.close();dialog.hidden=true;}
  },
  clear(){
   parked.clear();timeline.destroy();listRequest++;list.replaceChildren();log.replaceChildren();
   changes?.close();closed=true;studio?.clear();material?.clear();generation++;drafts.clear();context=undefined;entry.value='';chat={turns:[]};
   port?.postMessage({key:memoryKey,action:'clear'});
   dialog.close();dialog.remove();trigger.setAttribute('aria-expanded','false');
  }
 };
}
