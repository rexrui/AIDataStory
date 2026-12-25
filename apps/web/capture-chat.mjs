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
   link.href='/workspace/'+encodeURIComponent(target.id)+'?read=1';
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

export function guestReply({context,invalidated,...turn}){
 // A single missing source invalidates comparisons across the whole guest transcript.
 if(turn.results?.some(item=>item.unavailable)||invalidated===true&&!context&&turn.results){
   return {reset:true,turn:{reply:'来源已变更或不可用，请重新查询。'}};
 }
 // A fresh independent search may return a new selection alongside invalidated.
 return {reset:invalidated===true,context,turn};
}

export function mountChat({trigger,data,state,remember,invalidate}){
 const {csrf,account}=data,guest=account==='guest',labels=data;
 const dialog=node('dialog');
 dialog.id='capture-chat';
 dialog.setAttribute('aria-label','AI 资产助手');
 dialog.innerHTML=`
  <div class="chat-resize" role="separator" aria-label="调整助手宽度" aria-orientation="vertical" tabindex="0"></div>
  <div class="chat-top">
   <button class="chat-history" title="历史" aria-label="历史" aria-expanded="false">☰</button>
   <strong>AI 资产助手</strong>
   <button class="chat-new" title="新对话" aria-label="新对话">＋</button>
   <button class="chat-zoom" title="放大" aria-label="放大">⛶</button>
   <button class="chat-more" title="更多" aria-label="更多" aria-expanded="false">•••</button>
   <button class="chat-close" aria-label="收起" title="收起">×</button>
  </div>
  <div class="chat-menu" hidden><button class="chat-position">切换为浮窗</button><button class="chat-settings">设置</button></div>
  <aside id="chat-side" hidden><button class="chat-back">← 返回</button><strong>对话历史</strong><div class="chat-list"></div></aside>
  <section class="chat-options" hidden><button class="chat-back">← 返回</button>
   <h3>外部模型授权</h3><p>火山方舟 · 仅限本次授权后的当前会话，发送当条普通对话和最近最多 6 轮普通模型对话。不发送站内查询、结果、卡片、资产或附件。</p>
   <p class="chat-auth"></p><button class="chat-revoke">撤销授权</button><div class="other-grants"></div>
  </section>
  <div class="chat-room">
   <div class="chat-log" role="log" aria-label="对话消息" tabindex="0"></div>
   <div class="chat-bottom">
    <button hidden class="chat-latest">查看新消息 ↓</button>
    <div class="chat-status" role="status"></div>
    <section id="chat-consent" aria-labelledby="consent-title" hidden>
     <strong id="consent-title">允许将这条消息发送给火山方舟吗？</strong>
     <blockquote></blockquote>
     <p>用于生成回复。仅发送本条普通对话和本次授权后本会话最近最多 6 轮普通模型对话。站内查询、结果、卡片、资产内容和附件不会发送。请勿输入敏感信息。可在助手设置撤销，已发送内容无法收回。</p>
     <button class="chat-grant chat-primary">同意并发送</button><button class="chat-local">暂不发送</button>
    </section>
    <form class="chat-compose" autocomplete="off">
     <textarea rows="1" aria-label="对话内容" placeholder="问点什么，或描述你想做的事…" maxlength="4000" required></textarea>
     <button class="chat-primary" type="submit" aria-label="发送消息" title="发送消息（⌘ / Ctrl + Enter）">↑</button>
    </form><small class="chat-count"></small>
   </div>
  </div>`;
 document.body.append(dialog);
 const get=s=>dialog.querySelector(s);
 const settings=get('.chat-options'),menu=get('.chat-menu'),room=get('.chat-room'),latest=get('.chat-latest');
 let closed=false,context,blocked=false;
 const memoryKey=account+':'+state.tab;
 let port;
 try{port=new SharedWorker('/assistant-memory.mjs',{extendedLifetime:true}).port;}catch{}
 const restoreMemory=port?new Promise(resolve=>{
  port.onmessage=e=>resolve(e.data);port.postMessage({key:memoryKey,action:'read'});
  setTimeout(resolve,500);
 }):null;
 const side=get('#chat-side'),toggle=get('.chat-history'),log=get('.chat-log'),list=get('.chat-list');
 const composer=get('.chat-compose'),entry=get('textarea'),send=composer.querySelector('button'),status=get('.chat-status');
 const mobile=matchMedia('(max-width: 767px)');
 const drafts=new Map();
 const consent=get('#chat-consent'),grant=get('.chat-grant'),decline=get('.chat-local'),revoke=get('.chat-revoke');
 let generation=0,sending=false;
 let chat={turns:[]},base,waiting=false,listRequest=0;
 function forgetGuestResults(){
   chat={turns:[]};
   context=undefined;
   port?.postMessage({key:memoryKey,action:'clear'});
 }
 async function request(path,data){
   if(closed)throw Error('登录状态已变化');
   if(path!=='/guest'){
   if(data)data={protocol:2,...data};else path+=(path.includes('?')?'&':'?')+'protocol=2';
   }
   const opts=data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(guest?data:{...data,csrf})}:{};
   const res=await fetch(root+path,{...opts,signal:AbortSignal.timeout(85000)});
   if(closed)throw Error('登录状态已变化');
   if(!res.ok){
    if(guest&&res.status===400&&data?.context){
      forgetGuestResults();
      throw Error('之前的查找已失效，请重新查询。');
    }
    const info=await res.json().catch(()=>({}));
    const code=info.error?.code;
    if(!guest&&res.status===403&&!code)invalidate();
    const labels={
      STALE_SEQ:'会话有更新，请核对最新内容。',MODEL_ERROR:'未能回复，请重试。',ASSIST_UNAVAILABLE:'AI 服务尚不可用。',RATE_LIMITED:'请求较多，请稍后重试。',
      SOURCE_CHANGED:'来源已更新，请重新查找后选择。',SOURCE_UNAVAILABLE:'来源已不可用，请重新查询。',NOTE_REQUIRED:'请先补充自己的摘记。',PREVIEW_EXPIRED:'预览已过期，请重新生成。',PROPOSAL_CONSUMED:'已经保存，请从历史打开草稿。',TAG_DISABLED:'标签已停用，请换个标签。',FORBIDDEN:'请检查登录状态，请勿向模型发送链接或敏感内容。',INVALID_CARD:'字段过长或格式有误，请修改后再试。',REQUEST_IN_FLIGHT:'正在处理，请稍后从历史查看。'};
    throw Object.assign(Error(labels[code]||problems[res.status]||'暂时无法完成，请稍后再试。'),{info,code});
   }
   return res.json();
 }
 function message(error){
   return error.name==='TimeoutError'?'请求超时，请先查看历史。':error instanceof TypeError?'网络连接失败。':error.message;
 }
 function showHistory(open){
   side.hidden=!open;
   toggle.setAttribute('aria-expanded',String(open));
   dialog.classList.toggle('history-open',open);
   settings.hidden=true;room.hidden=open;
   if(open)refresh();
 }

 function ready(){
   entry.readOnly=waiting;
   send.disabled=waiting||!entry.value.trim();
   get('.chat-auth').textContent=guest?'访客不使用外部模型':chat.modelEnabled?'本会话已授权':'本会话未授权';
   revoke.hidden=!chat.modelEnabled;
   revoke.disabled=waiting&&!sending;
   get('.chat-count').textContent=entry.value.length>entry.maxLength-200?entry.value.length+'/'+entry.maxLength:'';
   grant.disabled=send.disabled;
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
 function render(){
   clearTimeout(expiryTimer);
   const latestCard=chat.turns.findLast(turn=>turn.card);
   remember({id:chat.id});
   log.replaceChildren();
   if(!chat.turns.length){
     const intro=node('div','chat-empty');
     intro.append(node('strong','','想找什么，或聊聊你的想法？'));
     if(guest)intro.append(node('p','','可查公开资产，登录后可查看自己的资产并保存草稿。仅本页签保留。'));
     for(const example of ['找几个做访谈纪要的 Skill','帮我梳理一个想法']){
       intro.append(button(example,()=>{entry.value=example;entry.focus();ready();}));
     }
     log.append(intro);
   }
   if(chat.before)log.append(button('查看更早消息',async()=>{
     if(waiting)return;
     waiting=true;ready();
     try{
       const prev=await request('/'+chat.id+'?before='+chat.before);
       chat.turns.unshift(...prev.turns);chat.before=prev.before;
       render();log.scrollTop=0;
     }catch(e){status.textContent=message(e);}finally{waiting=false;ready();}
   }));
   for(const turn of chat.turns){
     const response=node('section','chat-response');
     response.append(node('div','chat-reply',turn.reply));
     if(turn.loginRequired)response.append(Object.assign(node('a','draft-link','登录后继续'),{href:'/login'}));
     if(turn.results?.length){
       const list=node('div','chat-results');
       const ask=text=>{if(waiting||entry.value.trim()&&!confirm('替换尚未发送的输入？'))return;entry.value=text;sendTurn();};
       for(const item of turn.results){
         const box=node('section','chat-result');
         if(item.unavailable)box.append(node('span','',item.n+' · 来源已变更或不可用'));
         else{
           const link=node('a','',item.n+' · '+item.title);
           link.title=item.version?'打开来源 · 修订 '+item.version:'打开来源';
           link.href=item.href;link.target='_blank';link.rel='noopener';
           box.append(link,node('small','',(item.href.startsWith('/workspace/')?'我的资产':'公开资产')+' · '+item.type),node('p','',item.summary||'暂无摘要'));
           if(!guest&&!turn.derived&&turn===chat.turns.at(-1))box.append(button('用第 '+item.n+' 条另存',()=>ask('用第'+item.n+'个另存')));
         }
         list.append(box);
       }
       response.append(list);
       if(turn===chat.turns.at(-1)){
         if(turn.derived)response.append(button('取消来源',()=>ask('取消来源')));
         if(turn.more)response.append(button('查看更多',()=>ask('展开更多')));
         if(!turn.derived&&turn.results.length>=2&&!/并列|对比|比较结果/.test(turn.reply)&&!/比较|对比|比一比|差异|区别|哪个更|compare|versus/i.test(turn.text)){
           const [a,b]=turn.results;
           response.append(button('比较第 '+a.n+'、'+b.n+' 项',()=>ask('比较第'+a.n+'和第'+b.n+'个')));
         }
       }
     }
     if(turn.card)response.append(proposal(turn,latestCard));
     log.append(node('div','chat-user',turn.text),response);
   }
   log.scrollTop=log.scrollHeight;
 }
 function select(next){
   consent.hidden=true;
   drafts.set(chat.id,{text:entry.value,base});
   chat=next;
   const draft=drafts.get(chat.id);
   entry.value=draft?.text||'';
   base=draft?.base;
   hint();
   showHistory(false);
   render();ready();
   entry.focus({preventScroll:true});
 }
 async function openRow(row,remove){
   if(waiting)return;
   if(remove&&!confirm('删除「'+row.title+'」及全部消息和卡片？此操作无法撤销。'))return;
   waiting=true;ready();
   try{
     if(remove){
       await request('/delete',{id:row.id,seq:row.seq});
       if(row.id===chat.id)select({turns:[]});
       drafts.delete(row.id);
     }else select(await request('/'+row.id));
     if(!side.hidden)refresh();
   }catch(err){
     list.replaceChildren(node('p','',message(err)),button('刷新历史',refresh));
   }finally{waiting=false;ready();}
 }
 async function refresh(){
   const current=++listRequest;
   list.replaceChildren(node('p','','正在读取…'));
   try{
     const rows=await request('');
     if(current!==listRequest)return;
     list.replaceChildren();
     if(!rows.length)list.append(node('p','','还没有对话'));
     for(const row of rows){
       const line=node('div','chat-row');
       const open=button('',()=>openRow(row,false),'chat-pick');
       open.append(node('span','',row.title),node('small','',date.format(new Date(row.updated))));
       open.title=row.title;
       if(row.id===chat.id)open.setAttribute('aria-current','true');
       const del=button('删除',()=>openRow(row,true),'chat-delete');
       del.title='删除对话';del.setAttribute('aria-label','删除对话：'+row.title);
       line.append(open,del);list.append(line);
     }
     ready();
   }catch(err){
     if(current===listRequest)list.replaceChildren(node('p','',message(err)),button('重试加载',refresh));
   }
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
   consent.hidden=!open;
   get('blockquote').textContent=open?entry.value:'';
   ready();
   if(dialog.open)(open?decline:entry).focus({preventScroll:true});
 }
 async function permission(enabled){
   if(enabled&&(waiting||consent.hidden||!entry.value.trim()))return;
   if(!enabled&&(!chat.modelEnabled||waiting&&!sending))return;
   // A revoked in-flight turn must never replace the post-revocation conversation.
   const token=++generation;
   const previous=chat.id;
   sending=false;waiting=true;consent.hidden=true;
   hint();ready();
   try{
     chat=await request('/consent',{enabled,id:chat.id,seq:chat.seq});
     if(previous!==chat.id)drafts.delete(previous);
     render();
     if(!side.hidden)refresh();
     if(enabled&&chat.modelEnabled){
       waiting=false;
       return sendTurn();
     }
     blocked=false;settings.hidden=true;room.hidden=false;
     status.textContent='授权已撤销。已发送内容无法收回。';
   }catch(err){
     if(err.code==='STALE_SEQ')await reloadChat();
     if(!enabled){blocked=true;settings.hidden=true;room.hidden=false;}
     status.textContent=(enabled?'授权未完成。':'未确认撤销成功，请重新撤销。')+message(err);
     render();
   }finally{
     if(generation===token){waiting=false;ready();}
   }
 }
 async function sendTurn(){
   const text=entry.value;
   if(blocked){status.textContent="请先在设置中重新撤销授权。";return;}
   if(waiting||!text.trim())return;
   const token=++generation;
   waiting=sending=true;consent.hidden=true;ready();
   status.replaceChildren();
   get('.chat-empty')?.remove();
   const bubble=node('div','chat-user',text),pending=node('div','chat-pending',/^(找|查|搜|看公开库|比较|展开|打开第)/.test(text.trim())?'正在查找…':'正在回复…');
   log.append(bubble,pending);log.scrollTop=log.scrollHeight;
   try{
     let result;
     if(guest){
       const {reset,context:next,turn}=guestReply(await request('/guest',{text,context}));
       if(token!==generation)return;
       if(reset)forgetGuestResults();
       context=next;
       result={turns:[...chat.turns.slice(-29),{...turn,text}]};
     }else result=await submit('turn',{id:chat.id,seq:chat.seq,text,action:'chat',base,requestId:crypto.randomUUID()});
     if(token!==generation)return;
     drafts.delete(chat.id);
     entry.value='';chat=result;base=undefined;
     const top=log.scrollTop,reading=log.scrollHeight-log.clientHeight-top>60;
     render();hint();
     latest.hidden=!reading;if(reading)log.scrollTop=top;
     if(!side.hidden)refresh();
   }catch(err){
     if(token!==generation)return;
     sending=false;ready();
     render();hint();
     if(err.code==='CONSENT_REQUIRED'){
       chat.modelEnabled=false;
       showConsent(dialog.open);
     }else if(err.code==='STALE_SEQ'){
       await reloadChat();
       status.textContent=message(err);
     }else{
       status.append(node('span','',message(err)),button('重试',sendTurn));
     }
   }finally{
     if(token===generation){
       waiting=sending=false;ready();
       if(dialog.open&&!get('.chat-room').inert)(consent.hidden?entry:decline).focus({preventScroll:true});
     }
   }
 }
 revoke.onclick=()=>permission(false);
 grant.onclick=()=>permission(true);
 decline.onclick=()=>{showConsent(false);status.textContent='未发送，仍可查找站内资产。';};
 latest.onclick=()=>{log.scrollTop=log.scrollHeight;latest.hidden=true;};
 composer.onsubmit=e=>{e.preventDefault();sendTurn();};
 entry.onkeydown=e=>{
   if(e.key==='Enter'&&(e.ctrlKey||e.metaKey)&&!e.isComposing&&e.keyCode!==229){
     e.preventDefault();sendTurn();
   }
 };
 entry.oninput=()=>{consent.hidden=true;hint();ready();};
 const resize=get('.chat-resize'),position=get('.chat-position'),zoom=get('.chat-zoom'),more=get('.chat-more');
 const wide=matchMedia('(min-width:1024px)'),prefsKey='assistant:layout:'+account;
 let width=420,floating=false,large=!!state.large,initialized=false;
 try{
  const prefs=JSON.parse(localStorage.getItem(prefsKey));
  if(Number.isFinite(prefs?.width))width=prefs.width;
  floating=!!prefs?.floating;
 }catch{}
 function size(){
  const max=Math.min(680,innerWidth-640),px=Math.max(360,Math.min(max,width));
  document.documentElement.style.setProperty('--assistant-width',px+'px');
  document.documentElement.style.setProperty('--assistant-header',Math.max(0,trigger.closest('header').getBoundingClientRect().bottom)+'px');
  for(const [key,value] of Object.entries({min:360,max,now:px}))resize.setAttribute('aria-value'+key,value);
  resize.dataset.width=px+'px';
  const viewport=window.visualViewport;
  if(viewport){
   dialog.style.setProperty('--chat-height',viewport.height+'px');
   dialog.style.setProperty('--chat-top',viewport.offsetTop+'px');
  }
 }
 function adjust(value){
  width=Math.max(360,Math.min(680,innerWidth-640,value));size();
  try{localStorage.setItem(prefsKey,JSON.stringify({width,floating}));}catch{}
 }
 resize.onkeydown=e=>{
  const px=Number(resize.getAttribute('aria-valuenow'));
  const value={ArrowLeft:px+16,ArrowRight:px-16,Home:360,End:680}[e.key];
  if(value){e.preventDefault();adjust(value);}
 };
 resize.ondblclick=()=>adjust(420);
 resize.onpointerdown=e=>{resize.setPointerCapture(e.pointerId);resize.classList.add('dragging');};
 resize.onpointermove=e=>{if(resize.hasPointerCapture(e.pointerId))adjust(innerWidth-e.clientX);};
 resize.onlostpointercapture=()=>resize.classList.remove('dragging');
 function layout(){
  const top=log.scrollTop,focus=document.activeElement;
  const dock=wide.matches&&!floating&&!large;
  if(dialog.open&&dialog.matches(':modal')===dock)dialog.close();
  dialog.classList.toggle('docked',dock);
  dialog.classList.toggle('large',large&&!mobile.matches);
  size();
  if(!dialog.open)dock?dialog.show():dialog.showModal();
  position.hidden=!wide.matches||large;
  position.textContent=floating?'停靠右侧':'切换为浮窗';
  zoom.hidden=mobile.matches;
  zoom.title=large?'还原':'放大';zoom.setAttribute('aria-label',zoom.title);
  zoom.textContent=large?'⧉':'⛶';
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
  floating=!floating;showMenu(false);
  try{localStorage.setItem(prefsKey,JSON.stringify({width,floating}));}catch{}
  layout();
 };
 zoom.onclick=()=>{large=!large;showMenu(false);layout();};
 get('.chat-settings').onclick=async()=>{
  showMenu(false);showHistory(false);room.hidden=true;settings.hidden=false;
  const grants=get('.other-grants');grants.replaceChildren();
  if(guest)return;
  try{
   const rows=await request('');
   for(const row of rows.filter(item=>item.modelEnabled&&item.id!==chat.id)){
    const action=button('撤销授权',async()=>{
     action.disabled=true;
     try{await request('/consent',{enabled:false,id:row.id,seq:row.seq});action.textContent='已撤销';}
     catch{action.disabled=false;action.textContent='撤销失败，请重试';}
    });
    const line=node('p','',row.title+' ');line.append(action);grants.append(line);
   }
  }catch(err){grants.textContent=message(err);}
 };
 for(const b of dialog.querySelectorAll('.chat-back'))b.onclick=()=>{showHistory(false);entry.focus();};
 function close(){
  remember({open:false,top:log.scrollTop});
  showMenu(false);consent.hidden=true;dialog.close();trigger.setAttribute('aria-expanded','false');trigger.focus({preventScroll:true});
 }
 get('.chat-close').onclick=close;
 dialog.oncancel=e=>e.preventDefault();
 dialog.onkeydown=e=>{
  e.stopPropagation();
  if(e.key!=='Escape'||e.isComposing||e.keyCode===229)return;
  e.preventDefault();
  if(!menu.hidden){showMenu(false);more.focus();}
  else if(!side.hidden||!settings.hidden){showHistory(false);entry.focus();}
  else if(!consent.hidden)showConsent(false);
  else close();
 };
 get('.chat-new').onclick=()=>{
  if(!chat.id&&entry.value.trim()&&!confirm('新建对话将清空未发送的内容，继续吗？'))return;
  if(!chat.id)entry.value='';
  if(guest)forgetGuestResults();
  blocked=false;showMenu(false);select({turns:[]});
 };
 toggle.hidden=guest;entry.maxLength=guest?2000:4000;
 toggle.onclick=()=>{showMenu(false);showHistory(side.hidden);if(side.hidden)entry.focus();};
 async function restore(){
  if(initialized)return;
  initialized=true;
  const previous=await restoreMemory;
  if(closed)return;
  context=previous?.context;
  if(!guest&&/^[a-f0-9-]{36}$/.test(state.id)){
   chat.id=state.id;await reloadChat();
  }
  if(previous?.id===chat.id)entry.value=previous?.text||'';
  render();ready();
 }
 return {
  csrf,close,opened:()=>dialog.open,
  async open(){
   const fresh=!initialized;
   await restore();
   if(closed)return;
   if(!fresh&&!waiting&&chat.id)await reloadChat();
   if(closed)return;
   layout();log.scrollTop=state.top??log.scrollHeight;
  },
  async refresh(){
   if(waiting||!dialog.open||!chat.id)return;
   const top=log.scrollTop;
   await reloadChat();ready();log.scrollTop=top;
  },
  hide(){
   if(closed)return;
   remember({id:chat.id,top:dialog.open?log.scrollTop:state.top});
   port?.postMessage({key:memoryKey,action:'save',value:{context:guest&&sending?undefined:context,id:chat.id,text:entry.value}});
   dialog.close();dialog.hidden=true;
  },
  clear(){
   closed=true;generation++;drafts.clear();context=undefined;entry.value='';chat={turns:[]};
   port?.postMessage({key:memoryKey,action:'clear'});
   dialog.close();dialog.remove();trigger.setAttribute('aria-expanded','false');
  }
 };
}
