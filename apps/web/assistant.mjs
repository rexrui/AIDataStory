// The launcher loads independently of chat history and the conversation renderer.
const trigger=document.querySelector('[data-assistant-toggle]');
const account=trigger.dataset.account;
// Account forms must stay usable even with a stale tab or a launch URL.
// Explicit clicks on the launcher still work.
const accountForm=/^\/(?:login|register|recover)$/.test(location.pathname)||
 !!document.querySelector('form[action^="/login"],form[action="/register"],form[action="/recover"]');
const key='assistant:tab';
const read=()=>{try{return JSON.parse(sessionStorage.getItem(key))||{};}catch{return {};}};
const write=value=>{try{sessionStorage.setItem(key,JSON.stringify(value));}catch{}};
let state=read(),instance,loading,expired=false;
if(state.account!==account||window.opener&&performance.getEntriesByType('navigation')[0]?.type==='navigate'){
 state={account,tab:crypto.randomUUID()};write(state);
}
// Consume the hand-off once. A new page (including a cloned tab) may
// inherit sessionStorage but must not inherit a Studio conversation.
const navigationType=performance.getEntriesByType('navigation')[0]?.type;
const returning=navigationType==='back_forward'&&state.returnKey&&state.returnKey===entryKey();
const resumeStudio=returning?state.returnStudio:navigationType==='reload'?state.studioId:undefined;
if(returning)delete state.returnStudio;
if(state.studioId){delete state.studioId;write(state);}
// Match history entries, not URLs: an asset can link to itself. Never store a link or draft here.
function entryKey(){
 if(window.navigation?.currentEntry)return window.navigation.currentEntry.key;
 try{
  if(!history.state?.assistantEntry)history.replaceState({...history.state,assistantEntry:crypto.randomUUID()},'');
  return history.state.assistantEntry;
 }catch{return undefined;}
}
const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('assistant:session'):null;
// The session covers the entire server-rendered page, even before chat is mounted.
const logout=document.querySelector('form[action="/logout"]');
const csrf=logout?.querySelector('[name=csrf]')?.value;
const changeKey='assistant:session-change';
const guard=document.createElement('dialog');
guard.className='session-guard';
guard.oncancel=e=>e.preventDefault();
let generation=0,changing=false;
function shield(){
 generation++;
 if(!guard.isConnected)document.body.append(guard);
 guard.textContent='正在核对登录状态…';
 document.documentElement.classList.add('session-check');
 if(!guard.open)guard.showModal();
}
function invalidate(){
 if(expired)return;
 expired=true;
 instance?.clear();
 if(read().account===account)write({});
 if(account==='guest'&&!guard.open)return;
 shield();
 document.title='登录状态已变化 · AIDataStory';
 const link=document.createElement('a');
 link.href='/workspace';link.textContent='重新打开我的资产';
 guard.replaceChildren('登录状态已变化。',link);
 for(const child of [...document.body.children])if(child!==guard)child.remove();
 link.focus();
}
async function verify(){
 const response=await fetch('/assistant/bootstrap',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(12000)});
 if(!response.ok)throw Error();
 const data=await response.json();
 if(typeof data.account!=='string'||typeof data.csrf!=='string')throw Error();
 if(expired||data.account!==account||csrf&&csrf!==data.csrf||instance&&instance.csrf!==data.csrf){
  invalidate();throw Error();
 }
 const ticket=document.querySelector('input[name=handoff]')?.value;
 if(ticket){
  const id=location.pathname.split('/').at(-1);
  const checked=await fetch('/workspace/assistant/editor/check',{method:'POST',redirect:'error',
   headers:{'content-type':'application/json'},signal:AbortSignal.timeout(12000),
   body:JSON.stringify({csrf:data.csrf,handoff:ticket,id:id==='new'?undefined:id})});
  if(checked.status===403||checked.status===409){invalidate();throw Error();}
  if(checked.status===412){
   const message=document.querySelector('.studio-feedback,.reading-notice');
   if(message)message.textContent='工作版已变化或另有恢复稿，当前修改未保存。请复制修改后核对。';
  }else if(!checked.ok)throw Error();
 }
 const stamp=document.documentElement.dataset.teamStamp;
 if(stamp&&stamp!==data.teamStamp){
  shield();location.reload();throw Error();
 }
 return data;
}
async function recheck(){
 if(expired||account==='guest'&&!instance&&!loading)return;
 shield();
 const current=generation;
 try{
  await verify();
 }catch{
  if(expired||current!==generation)return;
  const retry=document.createElement('button');
  retry.textContent='重试';retry.onclick=recheck;
  guard.replaceChildren('暂时无法核对登录状态，内容已隐藏。',retry);
  retry.focus();return;
 }
 if(expired||current!==generation||document.hidden)return;
 if(instance?.opened())try{await instance.refresh();}catch{ /* A chat outage does not invalidate the verified editor. */ }
 if(expired||current!==generation||document.hidden)return;
 document.documentElement.classList.remove('session-check');
 guard.close();
}
let styles;
function loadStyles(){
 return styles??=new Promise((resolve,reject)=>{
  const link=document.createElement('link');
  link.rel='stylesheet';link.href='/capture-chat.css';
  link.onload=resolve;link.onerror=()=>{styles=null;link.remove();reject(Error());};
  document.head.append(link);
 });
}

let wantsSettings=false,workspaceChat;
async function toggle(settings=false){
 if(settings)wantsSettings=true;
 if(loading)return;
 if(instance?.opened()&&!settings){instance.close();return;}
 if(expired){location.reload();return;}
 loading=true;
 trigger.setAttribute('aria-busy','true');
 try{
  if(instance?.opened()){wantsSettings=false;await instance.settings();return;}
  const [data,{mountChat}]=await Promise.all([verify(),import('/capture-chat.mjs'),loadStyles()]);
  if(expired)return;
  const fresh=!instance;
  const sourceKey=entryKey();
  instance??=mountChat({trigger,data,state:workspaceChat??state,resumeStudio:workspaceChat?undefined:resumeStudio,accountForm,remember:({assetExit,...patch})=>{
   if(expired)return;
   if(workspaceChat){Object.assign(workspaceChat,patch);return;}
   if(assetExit){
    // The destination assigns its own entry key before deciding whether to mount.
    state.returnKey=entryKey()??sourceKey;state.assetKey=null;delete state.saveHop;state.returnStudio=patch.studioId;
   }else if(Object.hasOwn(patch,'studioId')&&state.returnKey&&state.returnKey===entryKey()){
    // Forward traversal leaves the source again without another link click.
    state.returnStudio=patch.studioId;
   }else if(!accountForm&&patch.open===false)delete state.returnKey;
   else if(!accountForm&&patch.open&&state.assetKey&&state.assetKey===entryKey())delete state.assetKey;
   write(Object.assign(state,patch));
  },invalidate});
  if(fresh)movable(document.getElementById('capture-chat'),document.querySelector('#capture-chat .chat-top'),'panel');
  await instance.open();
  if(expired)return;
  trigger.classList.remove('intro');
  trigger.title=hint;
  trigger.querySelector('span').textContent='AI 助手';
  try{localStorage.setItem(seenKey,'1');}catch{}
  if(wantsSettings){wantsSettings=false;await instance.settings();}
 }catch{
  trigger.title=expired?'登录状态已变化，点击刷新':'助手暂不可用，点击重试';
  trigger.querySelector('span').textContent='点击重试';trigger.classList.add('intro');
 }finally{loading=false;trigger.removeAttribute('aria-busy');}
}
const hint=trigger.title,seenKey='assistant:seen:'+account;
if(account){

 let seen=false;
 try{seen=localStorage.getItem(seenKey)==='1';}catch{}
 if(!seen){
  trigger.classList.add('intro');
  if(!matchMedia('(pointer:coarse)').matches)setTimeout(()=>trigger.classList.remove('intro'),4000);
 }
 movable(trigger,trigger,'ball');
 trigger.onclick=e=>{e.preventDefault();void toggle();};
 channel?.postMessage(account);
 // Back can beat the destination's DOMContentLoaded listener. In that
 // case the pending destination key must not be assigned to the source.
 if(returning)state.open=true;
 else if(state.assetKey===null&&state.returnKey!==entryKey()){
  state.assetKey=entryKey();state.open=false;write(state);
 }else if(state.assetKey&&navigationType==='back_forward'&&entryKey()===state.assetKey){
  state.open=false;write(state);
 }
 // Never accept a return URL from the query string. Use the paired history entry only.
 const form=document.getElementById('studio-edit');
 const handoff=form?.elements.namedItem('handoff');
 const entryURL=new URL(location.href);
 if(entryURL.searchParams.has('handoff')){
  entryURL.searchParams.delete('handoff');
  history.replaceState({...history.state,editorReload:handoff?.dataset.reload},'',entryURL);
 }else if(form&&navigationType==='reload'&&history.state?.editorReload&&!handoff){
  // Only this history entry can recover the original proposal. The server
  // consumes the new opaque key after checking the live proposal again.
  entryURL.searchParams.set('handoff',history.state.editorReload);
  if(state.assetKey===entryKey()){state.assetKey=null;write(state);}
  location.replace(entryURL);
 }
 const bar=form?.closest('.studio-editor')?.querySelector('.doc-command');
 if(bar&&(form.hasAttribute('data-handoff')||/^\/workspace\/[a-f0-9-]{36}$/.test(location.pathname))){
  const heading=bar.querySelector('.editor-heading'),tools=bar.querySelector('.editor-toolbar');
  const home=document.createComment('assistant');
  trigger.before(home);
  const placeEntry=()=>{
   if(innerWidth>900){
    if(trigger.closest('.doc-command')){home.after(trigger);window.dispatchEvent(new Event('resize'));}
   }else{
    const room=tools.clientWidth-tools.querySelector('.editor-buttons').offsetWidth-tools.querySelector('p').scrollWidth;
    const parent=room>=60?tools:heading;
    if(trigger.parentElement!==parent){
     if(parent===tools)tools.querySelector('p').after(trigger);
     else heading.append(trigger);
    }
    for(const name of ['left','top','right','bottom'])trigger.style.removeProperty(name);
   }
   bar.parentElement.style.setProperty('--command-height',Math.ceil(bar.getBoundingClientRect().height)+'px');
  };
  placeEntry();
  new ResizeObserver(placeEntry).observe(bar);
  window.addEventListener('resize',placeEntry);
 }
 const routeForm=form??document.querySelector('.reading-bar form:has([name=handoff])');
 const linked=!!routeForm?.elements.namedItem('handoff');
 const destination=routeForm?.getAttribute('action').replace('/workspace/assistant/editor/submit/','/workspace/');
 if(linked&&location.pathname.startsWith('/workspace/assistant/editor/submit/')){
  const type=routeForm.elements.namedItem('type').value;
  history.replaceState(history.state,'',destination+(destination==='/workspace/new'?'?type='+encodeURIComponent(type):''));
 }
 if(state.returnStudio&&state.returnKey&&destination===location.pathname&&(linked||/^\/workspace\/[a-f0-9-]{36}$/.test(location.pathname))){
  const nav=window.navigation,here=entryKey(),entries=nav?.entries?.()||[];
  const start=entries.findIndex(e=>e.key===state.returnKey);
  const chain=start<0?[]:entries.slice(start+1,nav.currentEntry.index+1);
  // A POST redirect adds an entry. Never follow a supplied URL or cross
  // intervening pages, even when their final destination looks identical.
  const hop=state.editorHop;
  const fromNew=hop&&hop.key===state.assetKey&&hop.path==='/workspace/new'&&
   location.pathname==='/workspace/'+hop.docId&&new URLSearchParams(location.search).has('saved');
  const paired=chain[0]?.key===state.assetKey&&chain.every(e=>{
   if(!e.url)return false;
   const url=new URL(e.url);
   return url.origin===location.origin&&(url.pathname===location.pathname||(fromNew&&url.pathname==='/workspace/new'));
  });
  let depth=history.state?.assistantDepth;
  if(!entries.length){
   if(here===state.assetKey)depth=1;
   else if(state.saveHop?.key===state.assetKey&&navigationType==='navigate'&&document.referrer&&
    new URL(document.referrer).origin===location.origin&&(new URL(document.referrer).pathname===location.pathname||fromNew&&new URL(document.referrer).pathname==='/workspace/new')){
    depth=state.saveHop.depth;
    history.replaceState({...history.state,assistantDepth:depth,assistantSource:state.returnKey},'');
   }else if(history.state?.assistantSource!==state.returnKey)depth=undefined;
   delete state.saveHop;write(state);
  }
  if(paired||!entries.length&&Number.isSafeInteger(depth)&&depth>0&&depth<history.length){
   const back=document.createElement('button');
   back.type='button';back.className='studio-return';back.textContent='返回原对话';
   back.onclick=()=>{
    if(expired||read().returnKey!==state.returnKey)return;
    // Chromium may reuse a pending traverseTo for the same key after a
    // cancelled beforeunload. Request a fresh traversal on each user click.
    if(paired){
     const current=nav.entries();
     if(nav.currentEntry.key!==here||current[nav.currentEntry.index-chain.length]?.key!==state.returnKey)return;
    }
    history.go(-(paired?chain.length:depth));
   };
   routeForm.addEventListener('submit',e=>{
    const submit=e.submitter;
    const confirmed=submit?.name==='confirm_duplicate'&&routeForm.elements.namedItem('duplicate_action')?.value==='save';
    if(!expired&&!e.defaultPrevented&&(linked||submit?.value==='save'||confirmed)){
     if(linked&&(submit?.value==='save'||confirmed))state.editorHop={key:state.assetKey,path:location.pathname,docId:routeForm.elements.docId.value};
     if(!entries.length)state.saveHop={key:state.assetKey,depth:depth+1};
     write(state);
    }
   });
   // A separate in-page chat cannot consume or replace the original tab hand-off.
   workspaceChat={account,tab:crypto.randomUUID()};
   bar?.querySelector('.editor-heading')?.append(back);
  }
 }
 const launch=new URL(location.href);
 const capture=launch.searchParams.get('assistant')==='1'||location.hash==='#assistant';
 if(capture){
   launch.searchParams.delete('assistant');launch.hash='';
   history.replaceState(history.state,'',launch);
 }
 if(accountForm){
  state.open=false;
  write(state);
 }else if(capture||state.open&&location.hash!=='#assistant-settings')toggle();
 channel?.addEventListener('message',e=>{if(e.data!==account)void recheck();});
 window.addEventListener('storage',e=>{if(e.key===changeKey)void recheck();});
 document.addEventListener('submit',e=>{
  changing=e.target.matches('form[action="/logout"],form[action="/login"],form[action="/register"]');
 });
 window.addEventListener('pagehide',e=>{
  if(accountForm&&instance?.opened())instance.close();
  if(changing){
   try{localStorage.setItem(changeKey,crypto.randomUUID());}catch{}
   if(logout){instance?.clear();write({});}
   changing=false;
  }else instance?.hide(e.persisted);
  if(!expired&&(logout||instance))shield();
 });
 document.addEventListener('visibilitychange',()=>{
  if(!document.hidden)void recheck();
  else if(!expired&&(logout||instance))shield();
 });
 window.addEventListener('pageshow',e=>{
  if(!e.persisted)return;
  const saved=read();
  if(!expired&&saved.tab===state.tab&&saved.assetKey!==undefined){
   Object.assign(state,saved,{returnKey:saved.returnKey});
   state.open=!!instance?.opened();write(state);
  }
  void recheck();
 });
 window.addEventListener('online',()=>{if(guard.open)void recheck();});
 let blurred=false;
 window.addEventListener('blur',()=>{blurred=true;});
 window.addEventListener('focus',()=>{
  if(blurred&&!document.hidden&&!guard.open)void recheck();
  blurred=false;
 });
}

// Store normalized geometry only. The draft and authorization never enter localStorage.
function movable(node,handle,kind){
 const ball=node===trigger;
 const pref='assistant:position:'+kind+':'+account;
 const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
 let saved,drag,keyboard,pending,blocked=false;
 try{
  const value=JSON.parse(localStorage.getItem(pref));
  if([value?.x,value?.y].every(v=>Number.isFinite(v)&&v>=0&&v<=1))saved=value;
 }catch{}
 function bounds(){
  const view=window.visualViewport,style=getComputedStyle(trigger);
  const safe=edge=>parseFloat(style.getPropertyValue('--safe-'+edge))||0;
  const pad=ball?20:16;
  const left=(view?.offsetLeft||0)+safe('l')+pad;
  const top=(view?.offsetTop||0)+safe('t')+pad;
  const right=(view?.offsetLeft||0)+(view?.width||innerWidth)-safe('r')-pad-node.offsetWidth;
  const bottom=(view?.offsetTop||0)+(view?.height||innerHeight)-safe('b')-pad-node.offsetHeight;
  return {left,top,w:Math.max(0,right-left),h:Math.max(0,bottom-top)};
 }
 function put(x,y){
  Object.assign(node.style,{left:Math.round(x)+'px',top:Math.round(y)+'px',right:'auto',bottom:'auto',margin:'0'});
 }
 function save(x,y,b){
  saved={x:ball?Number(x>=b.left+b.w/2):b.w?clamp((x-b.left)/b.w,0,1):1,
   y:b.h?clamp((y-b.top)/b.h,0,1):0};
  try{localStorage.setItem(pref,JSON.stringify(saved));}catch{}
  place();
 }
 function reset(){
  saved=null;
  try{localStorage.removeItem(pref);}catch{}
  place();
 }
 // The hint may appear without a layout event. Keep docking independent
 // of hover/focus, and decide separately whether the hint has room.
 const listMode=document.querySelector('#discovery #list-view');
 const desktopList=()=>listMode?.getAttribute('aria-pressed')==='true'&&matchMedia('(min-width:1024px)').matches;
 function catalogBounds(){
  const list=document.querySelector('#discovery #asset-list');
  if(!list?.clientWidth)return null;
  const selectors=['.asset-symbol','.catalog-heading','button','a','summary','select','input','#more-results'];
  if(list.clientWidth<800)selectors.push('.catalog-type','.catalog-state');
  return [...document.querySelectorAll('#discovery :is(#status,#reset-query,#list-summary,.context-actions,#list-panel :is('+selectors.join(',')+'))')]
   .map(el=>el.getBoundingClientRect()).filter(r=>r.width&&r.height&&r.bottom>0&&r.top<innerHeight);
 }
 function avoid(x,y,b,catalog){
  // Test the center and edges, including controls underneath the launcher.
  const samples=[26,6,46];
  const narrow=innerWidth<=480;
  if(!catalog&&!narrow&&node.matches('.intro,:focus-visible,:hover'))samples.push(...(x===b.left?[68,110]:[-16,-60]));
  const controls='button,a,input,textarea,select,summary,[role=button],.line-tools,.doc-command,.map-tools,.rich-toolbar';
  // The setting link only covers the first few words of the explanation.
  const protectedRows=narrow?[...document.querySelectorAll('.team-space label'),document.querySelector('[data-copy-status]'),
   document.getElementById('assistant-settings')?.parentElement].filter(Boolean)
   .map(el=>el.getBoundingClientRect()).filter(r=>r.right>x&&r.left<x+52&&r.height):[];
  const obstacles=narrow?[...document.querySelectorAll('main input,main textarea,main select,main button,main summary,main a')]
   .map(el=>el.getBoundingClientRect()).filter(r=>r.right>x&&r.left<x+52&&r.height&&r.bottom>b.top&&r.top<b.top+b.h+52):[];
  for(const r of catalog||[]){
   if(r.right>x-12&&r.left<x+64)obstacles.push({top:r.top-12,bottom:r.bottom+12});
  }
  let fallback;
  function free(top){
   if(obstacles.some(r=>r.bottom>top&&r.top<top+52))return false;
   if(samples.some(dx=>[26,8,44].some(dy=>
    document.elementsFromPoint(x+dx,top+dy).some(el=>!node.contains(el)&&el.closest(controls)))))return false;
   fallback??=top;
   return !protectedRows.some(r=>r.bottom>top&&r.top<top+52);
  }
  if(free(y))return y;
  // A usable gap can be narrower than the scan stride.
  const edges=[b.top,b.top+b.h,...[...obstacles,...protectedRows].flatMap(r=>[Math.floor(r.top)-53,Math.ceil(r.bottom)+1])];
  if(narrow||obstacles.length)for(const top of edges.sort((a,c)=>Math.abs(a-y)-Math.abs(c-y))){
   if(top>=b.top&&top<=b.top+b.h&&free(top))return top;
  }
  const step=protectedRows.length?12:56;
  for(let offset=step;offset<=b.h;offset+=step){
   if(y-offset>=b.top&&free(y-offset))return y-offset;
   if(y+offset<=b.top+b.h&&free(y+offset))return y+offset;
  }
  return fallback;
 }
 function enabled(){return ball?!trigger.closest('.doc-command')&&trigger.getAttribute('aria-expanded')!=='true':node.open&&node.classList.contains('floating')&&innerWidth>720;}
 function place(){
  if(!node.isConnected||drag||keyboard)return;
  if(!enabled()||(!ball&&!saved)){
   if(!ball)for(const key of ['left','top','right','bottom','margin'])node.style.removeProperty(key);
   return;
  }
  const b=bounds(),x=b.left+b.w*(saved?.x??1);
  const y=b.top+(saved?b.h*saved.y:Math.min(b.h,(b.h+node.offsetHeight)*.64));
  if(!ball)return put(x,y);
  if(desktopList()){
   // The list reserves a gutter on the chosen side. Only a user gesture changes it.
   node.classList.toggle('at-left',x===b.left);
   const header=document.querySelector('.header')?.getBoundingClientRect().bottom||0;
   const top=Math.min(b.top+b.h,Math.max(b.top,header+12));
   const dockY=clamp(saved?y:b.top+b.h-4,top,b.top+b.h);
   node.classList.toggle('hint-blocked',dockY<top+44);
   return put(x,dockY);
  }
  const catalog=catalogBounds();
  const preferred=avoid(x,y,b,catalog);
  const opposite=x===b.left?b.left+b.w:b.left;
  const alternate=preferred===undefined&&(innerWidth<=480||catalog)?avoid(opposite,y,b,catalog):undefined;
  const side=alternate===undefined?x:opposite;
  node.classList.toggle('at-left',side===b.left);
  put(side,preferred??alternate??y);
  const hint=node.querySelector('span');
  const box=hint.getBoundingClientRect();
  const hide=catalog&&catalog.some(r=>r.right>box.left-6&&r.left<box.right+6&&r.bottom>box.top-6&&r.top<box.bottom+6);
  node.classList.toggle('hint-blocked',!!hide);
 }
 function schedule(){
  if(!pending)pending=requestAnimationFrame(()=>{pending=0;place();});
 }
 handle.addEventListener('pointerdown',e=>{
  if(!enabled()||!e.isPrimary||e.button!==0||keyboard||(!ball&&e.target.closest('button,a,input')))return;
  if(!ball)for(const animation of node.getAnimations())animation.finish();
  const r=node.getBoundingClientRect();
  drag={id:e.pointerId,x:e.clientX,y:e.clientY,left:r.left,top:r.top,b:bounds()};
  blocked=false;
  handle.setPointerCapture(e.pointerId);
 });
 handle.addEventListener('pointermove',e=>{
  if(e.pointerId!==drag?.id)return;
  const {x,y,left,top,b}=drag,dx=e.clientX-x,dy=e.clientY-y;
  if(!blocked&&Math.hypot(dx,dy)<6)return;
  blocked=true;node.classList.add('moving');
  put(clamp(left+dx,b.left,b.left+b.w),clamp(top+dy,b.top,b.top+b.h));
 });
 function finish(e){
  if(e.pointerId!==drag?.id)return;
  const b=drag.b;drag=null;
  node.classList.remove('moving');
  if(blocked&&e.type==='pointerup')save(node.offsetLeft,node.offsetTop,b);
  else place();
 }
 for(const type of ['pointerup','pointercancel','lostpointercapture'])handle.addEventListener(type,finish);
 handle.addEventListener('click',e=>{
  if(blocked&&e.detail){e.preventDefault();e.stopImmediatePropagation();}
  blocked=false;
 },true);
 const keyTarget=ball?trigger:handle.querySelector('strong');
 function endKeys(commit){
  if(!keyboard)return;
  keyboard=false;node.classList.remove('moving');
  if(commit)save(node.offsetLeft,node.offsetTop,bounds());else place();
 }
 keyTarget.addEventListener('keydown',e=>{
  if(!enabled()||drag)return;
  const step={ArrowLeft:[-16,0],ArrowRight:[16,0],ArrowUp:[0,-16],ArrowDown:[0,16]}[e.key];
  if(!step&&e.key!=='Home'&&!(keyboard&&['Enter','Escape'].includes(e.key)))return;
  e.stopPropagation();e.preventDefault();
  if(e.key==='Home'){endKeys(false);reset();return;}
  if(!step){endKeys(e.key==='Enter');return;}
  const b=bounds(),[dx,dy]=step;
  if(ball){
   save(dx?b.left+(dx>0?b.w:0):node.offsetLeft,node.offsetTop+dy,b);
  }else{
   keyboard=true;node.classList.add('moving');
   put(clamp(node.offsetLeft+dx,b.left,b.left+b.w),clamp(node.offsetTop+dy,b.top,b.top+b.h));
  }
 });
 if(!ball){
  const menu=node.querySelector('.chat-menu'),more=node.querySelector('.chat-more');
  const action=(text,run)=>{
   const button=document.createElement('button');button.type='button';button.textContent=text;
   button.onclick=()=>{more.click();run();};menu.append(button);return button;
  };
  keyTarget.tabIndex=-1;
  keyTarget.title='拖动窗口 · 方向键移动，Enter 确认，Esc 取消';
  keyTarget.setAttribute('role','group');
  keyTarget.setAttribute('aria-label',keyTarget.title);
  keyTarget.onblur=()=>endKeys(false);
  const move=action('移动窗口',()=>{keyboard=true;keyTarget.focus({preventScroll:true});});
  const home=action('复位位置',()=>{reset();more.focus({preventScroll:true});});
  const sync=()=>{
   if(!enabled()){drag=null;endKeys(false);if(node.classList.contains('moving'))node.classList.remove('moving');}
   move.hidden=home.hidden=!enabled();
   place();
  };
  new MutationObserver(sync).observe(node,{attributes:true,attributeFilter:['class','open']});
  new ResizeObserver(schedule).observe(node);
  sync();
 }else{
  new MutationObserver(schedule).observe(trigger,{attributes:true,attributeFilter:['aria-expanded']});
  const listPanel=document.querySelector('#discovery #list-panel');
  if(listPanel){
   if(listMode)new MutationObserver(place).observe(listMode,{attributes:true,attributeFilter:['aria-pressed']});
   new ResizeObserver(schedule).observe(listPanel);
   new MutationObserver(schedule).observe(listPanel,{subtree:true,childList:true,attributes:true,attributeFilter:['hidden','open']});
  }
  // Wait for scrolling to settle instead of hit-testing a moving document every frame.
  let timer;
  document.addEventListener('scroll',()=>{
   if(!enabled()||desktopList())return;
   if(listPanel&&!listPanel.hidden)node.classList.add('hint-blocked');
   clearTimeout(timer);timer=setTimeout(schedule,100);
  },{capture:true,passive:true});
  document.addEventListener('focusin',schedule);
  const copyStatus=document.querySelector('[data-copy-status]');
  if(copyStatus)new MutationObserver(schedule).observe(copyStatus,{childList:true,subtree:true,characterData:true});
  place();
 }
 window.addEventListener('resize',schedule);
 window.visualViewport?.addEventListener('resize',schedule);
 window.visualViewport?.addEventListener('scroll',schedule);
}
