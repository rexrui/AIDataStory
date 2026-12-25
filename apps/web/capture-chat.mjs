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
function renderCard(card,labels,revise,transfer){
 const {type,fields:f,version,changed}=card;
 const box=node('article','chat-card');
 box.dataset.kind=type;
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
 const actions=node('div','card-actions');
 actions.append(button('基于此版修改',()=>revise(version)),button('确认并带入新增',()=>transfer(version),'chat-primary'));
 box.append(actions);
 return box;
}
const problems={
 400:'请检查消息长度和版本。',403:'登录已失效，请先复制未发送的文字再登录。',
 404:'对话已不存在，请刷新历史。',409:'会话有更新，请重新打开历史再继续。',
 413:'会话已满，请新建对话。',422:'最多保留 100 个会话，请先删除不需要的会话。',
 429:'请求较多，请稍后重试。',502:'AI 暂时无法整理。',503:'AI 服务尚不可用。'
};

export function mountChat(dialog,csrf){
 const get=s=>dialog.querySelector(s);
 const labels=JSON.parse(get('#chat-labels').content.textContent);
 const side=get('#chat-side'),toggle=get('.chat-history'),log=get('.chat-log'),list=get('.chat-list');
 const composer=get('.chat-compose'),entry=get('textarea'),send=composer.querySelector('button'),status=get('.chat-status');
 const mobile=matchMedia('(max-width: 720px)');
 const drafts=new Map();
 let chat={turns:[]},base,waiting=false,listRequest=0;
 async function request(path,data){
   if(data)data={protocol:2,...data};else path+=(path.includes('?')?'&':'?')+'protocol=2';
   const opts=data?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,csrf})}:{};
   const res=await fetch(root+path,{...opts,signal:AbortSignal.timeout(85000)});
   if(!res.ok){
    const info=await res.json().catch(()=>({}));
    const code=info.error?.code;
    const labels={SOURCE_CHANGED:'来源已更新，请重新查找后选择。',SOURCE_UNAVAILABLE:'来源已不可用，请重新查询。',NOTE_REQUIRED:'请先补充自己的摘记。',PREVIEW_EXPIRED:'预览已过期，请重新生成。',PROPOSAL_CONSUMED:'已经保存，请从历史打开草稿。',TAG_DISABLED:'标签已停用，请换个标签。',FORBIDDEN:'请检查登录状态。含链接或敏感内容请使用站内整理。',INVALID_CARD:'字段过长或格式有误，请修改后再试。',REQUEST_IN_FLIGHT:'正在处理，请稍后从历史查看。'};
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
   get('.chat-room').inert=open&&mobile.matches;
   if(open)refresh();
 }
 mobile.addEventListener('change',()=>showHistory(!side.hidden));
 function ready(){
   entry.readOnly=waiting;
   send.disabled=waiting||!entry.value.trim();
   get('.chat-ai').disabled=send.disabled||!!chat.turns.at(-1)?.derived;
   for(const b of dialog.querySelectorAll('.card-actions button,.chat-new,.chat-list button'))b.disabled=waiting;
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
         if(!confirm('发现相似资产 '+names+'。仍要创建独立草稿吗？'))return;
         chat=await submit('save-draft',{...payload,confirmation:e.info.confirmation,requestId:crypto.randomUUID()});
       }
     }
     render();hint();
     status.textContent=save?'已存入我的草稿。':'已取消预览，未创建资产。';
     log.querySelector('.draft-link:last-child')?.focus();
   }catch(e){status.textContent=message(e);}finally{waiting=false;ready();}
 }
 function render(){
   get('.chat-top strong').textContent=chat.turns[0]?.text.slice(0,80)||'AI 资产助手';
   log.replaceChildren();
   if(!chat.turns.length){
     const intro=node('div','chat-empty');
     intro.append(node('strong','','想记录还是查找？'),node('p','','用一句话开始，随时补充细节。只有点击确认才会创建草稿。'));
     for(const example of ['记成 Skill，闭店前检查冷柜并登记温度','找巡检','看公开库']){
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
     response.append(node('div','chat-stamp','✦  AIDataStory　'+date.format(new Date(turn.at))+(turn.base?'　基于 v'+turn.base:'')),node('div','chat-reply',turn.reply));
     if(turn.results?.length){
       const list=node('div','chat-results');
       const ask=text=>{if(waiting||entry.value.trim()&&!confirm('替换尚未发送的输入？'))return;entry.value=text;sendTurn();};
       for(const item of turn.results){
         const box=node('section','chat-result');
         if(item.unavailable)box.append(node('span','',item.n+' · 来源已变更或不可用'));
         else{
           const link=node('a','',item.n+' · '+item.title);
           link.href=item.href;link.target='_blank';link.rel='noopener';
           box.append(link,node('small','',item.type+' · 版本 '+item.version),node('p','',item.summary||'暂无摘要'));
           if(!turn.derived&&turn===chat.turns.at(-1))box.append(button('用第 '+item.n+' 条另存',()=>ask('用第'+item.n+'个另存')));
         }
         list.append(box);
       }
       response.append(list);
       if(turn===chat.turns.at(-1)){
         if(turn.derived)response.append(button('取消来源',()=>ask('取消来源')));
         if(turn.more)response.append(button('展开更多',()=>ask('展开更多')));
         if(!turn.derived&&turn.results.length>=2){
           const [a,b]=turn.results;
           response.append(button('比较第 '+a.n+'、'+b.n+' 项',()=>ask('比较第'+a.n+'和第'+b.n+'个')));
         }
       }
     }
     if(turn.card){
       const card=renderCard(turn.card,labels,revise,transfer);
       const actions=card.querySelector('.card-actions');
       actions.lastChild.textContent='在编辑器打开';
       if(turn.derived)actions.lastChild.remove();
       if(turn.saved){
         const a=node('a','draft-link','已保存 · 打开我的草稿 →');
         a.href='/workspace/'+turn.saved;
         actions.replaceChildren(a);
       }else if(turn.proposalId&&!turn.cancelled&&turn.expires>Date.now()){
         if(turn.card.fields.tags)actions.before(node('small','','标签名全平台共用，草稿仅你可见。'));
         actions.append(button('取消预览',()=>decide(turn,false)),button('确认另存为我的草稿',()=>decide(turn,true),'chat-primary'));
       }else if(turn.proposalId)actions.append(node('small','',turn.cancelled?'预览已取消或更新':'预览已过期'));
       response.append(card);
     }
     log.append(node('div','chat-user',turn.text),response);
   }
   log.scrollTop=log.scrollHeight;
 }
 function select(next){
   drafts.set(chat.id,{text:entry.value,base});
   chat=next;
   const draft=drafts.get(chat.id);
   entry.value=draft?.text||'';
   base=draft?.base;
   hint();
   if(mobile.matches)showHistory(false);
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
 async function sendTurn(useAI=false){
   const text=entry.value;
   if(waiting||!text.trim())return;
   if(useAI===true&&!confirm('是否仅将下列文字发给火山方舟整理一次？不会发送历史记录和资产内容。请勿提交私人材料。\n\n'+text))return;
   waiting=true;ready();
   entry.value='';
   status.replaceChildren();
   get('.chat-empty')?.remove();
   const bubble=node('div','chat-user',text),pending=node('div','chat-pending',/^(找|查|搜|看|比较|展开)/.test(text)?'正在查找…':'正在整理…');
   log.append(bubble,pending);log.scrollTop=log.scrollHeight;
   try{
     const input={id:chat.id,seq:chat.seq,text};
     const permit=useAI===true?(await request('/permit',input)).permit:undefined;
     const result=await submit('turn',{...input,base,permit,requestId:crypto.randomUUID()});
     drafts.delete(chat.id);
     chat=result;base=undefined;
     render();hint();
     if(!side.hidden)refresh();
   }catch(err){
     bubble.remove();pending.remove();
     entry.value=text;
     hint();status.append(node('span','',message(err)),button('重试',sendTurn));
   }finally{
     waiting=false;ready();
     if(dialog.open&&!get('.chat-room').inert)entry.focus({preventScroll:true});
   }
 }
 get('.chat-ai').onclick=()=>sendTurn(true);
 composer.onsubmit=e=>{e.preventDefault();sendTurn();};
 entry.onkeydown=e=>{
   if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){
     e.preventDefault();sendTurn();
   }
 };
 entry.oninput=()=>{hint();ready();};
 get('.chat-close').onclick=()=>dialog.close();
 dialog.onclose=()=>{if(document.activeElement.closest('.atlas-capture'))document.activeElement.blur();};
 get('.chat-new').onclick=()=>{
   if(!chat.id&&entry.value.trim()&&!confirm('新建对话将清空未发送的内容，继续吗？'))return;
   if(!chat.id)entry.value='';
   select({turns:[]});
   if(!side.hidden)refresh();
 };
 toggle.onclick=()=>showHistory(side.hidden);
 render();ready();
 return {
   history(){
     dialog.showModal();
     showHistory(true);
     log.scrollTop=log.scrollHeight;
   },
   start(text){
     dialog.showModal();showHistory(!mobile.matches);
     if(waiting)return false;
     select({turns:[]});
     if(entry.value.trim()&&!confirm('新需求将替换之前未发送的文字，继续吗？')){
       return false;
     }
     entry.value=text;
     sendTurn();
     return true;
   }
 };
}
