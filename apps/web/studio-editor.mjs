import {toHTML,draftFromHTML} from '/markdown-desk.mjs';

// The preview is scoped to one server proposal and one live page. Nothing
// except a random navigation marker enters session history.
let active=false;
const pending=new WeakMap();
export function hasPendingEditor(state){
 return !!state?.proposalId&&pending.get(state)?.proposalId===state.proposalId;
}
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
function button(text,onclick){
 return Object.assign(node('button',text),{type:'button',onclick});
}

function proposalBody(form,mount,signal){
 const source=form.elements.body,container=form.closest('dialog');
 const label=source.labels[0].textContent;
 const structured=value=>/^(?:#{1,6} |[-*>] |\d+\. |```|\|.*\|)|\*\*[^\n]+\*\*/m.test(value);
 const asDocument=value=>structured(value)
  ?toHTML(value,new Map(),true).replace(/<br>\n/g,'<br>')
  :{type:'doc',content:value.split('\n').map(text=>({type:'paragraph',content:text?[{type:'text',text}]:[]}))};
 let plain=false,changed=false,timer,lossy=false,lineMode=!structured(source.value),baseline;
 const surface=mount({form,source,label,container,temporary:true,display:asDocument(source.value),
  isPlain:()=>plain,sync:()=>{
   changed=true;clearTimeout(timer);timer=setTimeout(flush,200);
   source.dispatchEvent(new Event('input',{bubbles:true}));
  },
  editorProps:{
   // Never allow a pasted HTML resource or dropped attachment into an
   // unconfirmed draft. Upload and reference bindings are workspace-only.
   handleDrop:()=>true,
   handlePaste(view,event){
    const text=event.clipboardData?.getData('text/plain');
    if(text)view.dispatch(view.state.tr.insertText(text));
    return true;
   }
  }
 });
 const {editor,canvas,toolbar,count,mode,tableTools}=surface;
 const initial=editor.state.doc,original=source.value;
 const measure=()=>{count.textContent=source.value.length.toLocaleString()+' / 40,000 字';};
 function flush(){
  if(!changed)return;
  changed=false;lossy=false;
  const doc=editor.state.doc;
  if(doc.eq(initial))source.value=original;
  else if(doc.content.content.every(p=>p.type.name==='paragraph'&&p.content.content.every(n=>n.isText&&!n.marks.length)))
   source.value=doc.content.content.map(n=>n.textContent).join('\n');
  else{
   const lineParagraphs=lineMode&&doc.content.content.every(p=>p.type.name==='paragraph'&&p.content.content.every(n=>n.isText));
   const draft=draftFromHTML(editor.getHTML(),{lineParagraphs});
   source.value=draft.markdown;lossy=draft.lossy;
  }
  measure();
  mode.textContent=lossy?'部分格式无法用 Markdown 表示，请核对源文':'应用时保留 Markdown 格式';
 }
 const toggle=button('纯文本',()=>{
  flush();
  plain=!plain;
  if(!plain){
   if(source.value!==baseline){
    lineMode=!structured(source.value);
    editor.commands.setContent(asDocument(source.value),{emitUpdate:false,parseOptions:{preserveWhitespace:true}});
   }
   surface.update();
  }else{
   baseline=source.value;
   surface.hideSlash();tableTools.hidden=true;
  }
  source.hidden=!plain;canvas.hidden=plain;
  for(const item of toolbar.querySelectorAll('button,select'))if(item!==toggle&&item!==more)item.disabled=plain;
  toggle.textContent=plain?'富文本':'纯文本';
  surface.drawOutline();
  if(plain)source.focus();
  // Match setContent's previous end caret without rebuilding a rich document
  // or leaving the old range selected for the next keystroke.
  else editor.commands.focus('end');
 });
 const more=button('更多',()=>{
  const expanded=toolbar.classList.toggle('expanded');
  more.setAttribute('aria-expanded',String(expanded));
  more.textContent=expanded?'收起':'更多';
 });
 more.className='more';more.setAttribute('aria-expanded','false');
 toggle.className='mode';
 const historyTools=node('span','');historyTools.className='history-tools';
 historyTools.append(toolbar.querySelector('[title="撤销"]'),toolbar.querySelector('[title="重做"]'));
 toolbar.prepend(more);toolbar.append(historyTools,toggle);
 source.addEventListener('input',()=>{if(plain){lossy=false;measure();}});
 signal.addEventListener('abort',()=>{clearTimeout(timer);editor.destroy();},{once:true});
 surface.drawOutline();surface.update();measure();
 return {flush,lossy:()=>lossy};
}
export async function openStudioEditor({state,csrf,account,apply,signal,onStale,observe}){
 if(active||signal?.aborted)return;
 active=true;
 const life=new AbortController(),listen={signal:life.signal};
 const origin=document.activeElement,host=document.createElement('div'),root=host.attachShadow({mode:'open'});
 const marker=crypto.randomUUID();
 const {chatId,seq,proposalId,target}=state;
 const type=state.draft.type;
 let pushed=false;
 const stale=Error('当前稿件已变化或不可用，请回到会话重新核对。');
 async function verify(){
  const response=await fetch('/workspace/assistant/studio/state',{method:'POST',cache:'no-store',redirect:'error',
   signal:AbortSignal.any([life.signal,AbortSignal.timeout(15000)]),headers:{'Content-Type':'application/json'},
   body:JSON.stringify({protocol:3,csrf,account,chatId})});
  if(response.status>=500||response.status===429)throw Error('暂时无法核对会话，请重试。');
  if(response.status===409)throw Object.assign(stale,{status:409});
  const current=response.ok&&await response.json();
  if(!current||current.saved||current.paused||current.chatId!==chatId||current.seq!==seq||!proposalId||current.proposalId!==proposalId||
    current.target?.id!==target?.id||current.target?.version!==target?.version||current.draft?.type!==type)
   throw stale;
  return current;
 }
 signal?.addEventListener('abort',()=>life.abort(),listen);
 try{
  document.body.append(host);
  const css=document.createElement('link');
  css.rel='stylesheet';css.href='/studio-editor.css';
  const styled=new Promise((resolve,reject)=>{css.onload=resolve;css.onerror=()=>reject(Error('编辑器样式未加载，请重试。'));});
  root.append(css);
  const [template]=await Promise.all([fetch('/workspace/assistant/editor/'+encodeURIComponent(type),
   {cache:'no-store',redirect:'error',signal:AbortSignal.any([life.signal,AbortSignal.timeout(15000)])}).then(r=>r.ok&&r.json()),styled]);
  if(life.signal.aborted)return;
  if(!template||template.account!==account)throw Error('请核对登录状态后重试。');
  // Reuse the exact module already on the page, including the unversioned
  // knowledge editor. A second import must not bootstrap the host form twice.
  const script=document.querySelector('script[type=module][src^="/document-editor.mjs"]');
  if(!/^\/document-editor\.mjs\?v=[a-f0-9]{16}$/.test(template.editorURL))throw Error('编辑器版本不匹配。');
  const {mountAssetBody}=await import(script?.src||template.editorURL);
  const current=await verify();
  if(life.signal.aborted||document.hidden||!host.isConnected)return;
  const dialog=node('dialog','');
  dialog.setAttribute('aria-label','编辑资产');
  // HTML is the empty, authenticated server template. Populate data only via value.
  dialog.innerHTML=template.html;
  root.append(dialog);
  const form=dialog.querySelector('form'),status=form.querySelector('[role=status]'),main=form.querySelector('main');
  const original={...current.target?current.before:{},...current.draft.values};
  const controls=Array.from(form.elements).filter(el=>el.name);
  const buffer=pending.get(state);
  const retained=buffer?.proposalId===proposalId&&buffer.account===account?buffer:null;
  const title=form.elements.namedItem('title'),limit=title.maxLength,guide=form.querySelector('#title-guide');
  const normal=guide.textContent;
  // Native maxlength silently discards the tail of a paste before validation.
  title.removeAttribute('maxlength');
  title.setAttribute('aria-describedby',guide.id);
  function checkTitle(){
   const n=title.value.length,tooLong=n>limit;
   const warning='名称最多 '+limit+' 字，当前 '+n+' 字，请缩短后再应用。';
   title.setCustomValidity(tooLong?warning:'');
   title.setAttribute('aria-invalid',String(tooLong));
   guide.textContent=tooLong?warning:normal+' · '+n+'/'+limit;
   return !tooLong;
  }
  const initial=new Map();
  for(const field of controls){
   const value=original[field.name]??'';
   if(field.tagName==='SELECT'&&value&&![...field.options].some(o=>o.value===value))field.add(new Option('原选项已失效',value));
   field.value=value;initial.set(field,field.value);
   if(retained?.patch[field.name]!==undefined)field.value=retained.patch[field.name];
  }
  checkTitle();
  let surface;
  const changes=()=>{
   surface?.flush();
   return Object.fromEntries(controls.filter(f=>f.value!==initial.get(f)).map(f=>[f.name,f.value]));
  };
  observe?.(changes);
  const dirty=()=>Object.keys(changes()).length>0;
  const hint=()=>status.textContent=dirty()?'有未应用修改 · 仅保留在本页':'应用后仍需在会话中确认保存。';
  form.querySelector('details').open=matchMedia('(min-width:900px)').matches;
  if(target)form.querySelector('strong').textContent+=' · 工作版 v'+target.version;
  if(retained)status.textContent='已恢复未应用修改 · 仅保留在本页';
  if(current.bodyLocked){
   const body=form.elements.body;
   body.readOnly=true;
   body.before(node('small','原稿含富文本或引用。请在工作版修改正文，其余字段仍可编辑。'));
  }else surface=proposalBody(form,mountAssetBody,life.signal);
  let saving=false,closing=false,shielded=false;
  const close=()=>life.abort();
  const push=()=>{history.pushState({...history.state,studioEditor:marker},'');pushed=true;};
  const prompt=node('dialog','');
  prompt.setAttribute('aria-label','未应用修改');
  root.append(prompt);
  const leave=()=>{
   if(!dirty()){pending.delete(state);close();return;}
   if(!prompt.open)prompt.showModal();
  };
  prompt.append(node('strong','修改尚未应用'),node('p','暂存仅在本页当前提案有效。刷新或切换稿件后将丢失。'),
   button('继续编辑',()=>prompt.close()),button('暂存并返回',()=>{
    const patch=changes();observe?.(()=>patch);
    pending.set(state,{account,proposalId,patch,scroll:main.scrollTop,mobile:main.parentElement.scrollTop,body:form.elements.body.scrollTop});close();
   }),button('放弃本次修改',()=>{pending.delete(state);close();}));
  dialog.oncancel=e=>{e.preventDefault();if(!saving)leave();};
  form.querySelector('[data-close]').onclick=leave;
  form.addEventListener('keydown',event=>{
   if(event.key==='Enter'&&!event.isComposing&&event.target.tagName==='INPUT')event.preventDefault();
  });
  form.oninput=event=>{event.target.setCustomValidity?.('');checkTitle();status.textContent='有未应用修改 · 仅保留在本页';};
  form.onsubmit=async event=>{
   event.preventDefault();
   if(saving||closing||shielded)return;
   if(!checkTitle()){title.reportValidity();return;}
   const patch=changes();
   if(patch.body?.length>40000){status.textContent='正文超过 4 万字符，请精简后再应用。';return;}
   if(surface?.lossy()&&!confirm('部分格式无法保留在 Markdown 中，仍要应用到会话吗？'))return;
   if(!Object.keys(patch).length){pending.delete(state);close();return;}
   for(const f of controls){
    if(f.value.length>f.maxLength&&f.maxLength>=0)f.setCustomValidity('字段超过长度上限。');
    const v=f.value.trim();
    if(f.name==='url'&&v&&(!/^https?:\/\//i.test(v)||!URL.canParse(v)||new URL(v).username||new URL(v).password))
     f.setCustomValidity('外部入口必须为有效的 HTTP 或 HTTPS 地址。');
    if(!f.reportValidity())return;
   }
   saving=true;form.inert=true;status.textContent='正在应用到会话…';
   try{
    await apply(patch);
    pending.delete(state);close();
   }catch(error){
    if([403,404,409].includes(error.status)){onStale?.(error.status);close();return;}
    status.textContent=error.message||'应用失败，修改仍在，请重试。';
   }finally{saving=false;form.inert=false;}
  };
  window.addEventListener('keydown',e=>{
   // Holding Esc must not also dismiss the newly opened discard prompt.
   if(e.key==='Escape'&&(e.repeat||e.isComposing||e.keyCode===229)){
    e.preventDefault();e.stopImmediatePropagation();return;
   }
   if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){
    e.preventDefault();e.stopImmediatePropagation();hint();
   }
  },{capture:true,...listen});
  window.addEventListener('beforeunload',e=>{if(dirty()){e.preventDefault();e.returnValue='';}},listen);
  window.addEventListener('popstate',()=>{
   pushed=false;
   if(shielded||saving||dirty()){push();if(!saving&&!shielded)leave();}
   else close();
  },listen);
  // The shell checks login on tab return. Independently recheck the
  // proposal and source grants before remounting even for the same login.
  const shield=node('dialog','');
  shield.setAttribute('aria-label','核对会话');
  const note=node('p',''),retry=button('重试',()=>resume());
  shield.append(note,retry,button('关闭编辑器',()=>{
   if(!dirty()||confirm('关闭将放弃未应用的修改，仍要继续吗？')){pending.delete(state);close();}
  }));root.append(shield);
  let generation=0,restorePrompt=false;
  function suspend(){
   generation++;
   if(shielded)return;
   shielded=true;restorePrompt=prompt.open;
   prompt.close();
   dialog.querySelectorAll('dialog[open]').forEach(d=>d.close());
   dialog.close();dialog.remove();
  }
  async function resume(){
   if(!shielded||document.hidden||life.signal.aborted||!host.isConnected)return;
   const token=++generation;
   note.textContent='正在核对会话…';retry.hidden=true;
   if(!shield.open)shield.showModal();
   try{
    const fresh=await verify();
    if(token!==generation||document.hidden||life.signal.aborted||!host.isConnected)return;
    if(!!fresh.bodyLocked!==!!current.bodyLocked)throw stale;
    shield.close();root.prepend(dialog);shielded=false;dialog.showModal();
    if(restorePrompt)prompt.showModal();
   }catch(error){
    if(token!==generation||life.signal.aborted)return;
    if(error===stale){pending.delete(state);onStale?.(error.status);close();return;}
    note.textContent='暂时无法核对会话。编辑内容已隐藏，联网后可重试。';retry.hidden=false;
   }
  }
  shield.oncancel=e=>e.preventDefault();
  window.addEventListener('pagehide',suspend,listen);
  window.addEventListener('pageshow',e=>{if(e.persisted)void resume();},listen);
  document.addEventListener('visibilitychange',()=>document.hidden?suspend():void resume(),listen);
  window.addEventListener('online',()=>void resume(),listen);
  if(window.visualViewport){
   const viewport=window.visualViewport;
   const resize=()=>{
    dialog.style.setProperty('--editor-height',viewport.height+'px');
    dialog.style.setProperty('--editor-top',viewport.offsetTop+'px');
    const field=root.activeElement;
    if(viewport.height<innerHeight-80&&field?.matches('textarea,input,[contenteditable]'))
     field.scrollIntoView({block:'nearest'});
   };
   viewport.addEventListener('resize',resize,listen);
   viewport.addEventListener('scroll',resize,listen);resize();
  }
  document.body.setAttribute('data-studio-editing','');
  push();dialog.showModal();form.elements.namedItem('title').focus({preventScroll:true});
  if(retained){main.scrollTop=retained.scroll;main.parentElement.scrollTop=retained.mobile;form.elements.body.scrollTop=retained.body;}
  if(!life.signal.aborted)await new Promise(resolve=>life.signal.addEventListener('abort',resolve,{once:true}));
  closing=true;
  shield.close();prompt.close();dialog.close();
 }catch(error){
  if(error===stale){pending.delete(state);onStale?.(error.status);}
  if(!signal?.aborted)throw error;
 }finally{
  life.abort();host.remove();document.body.removeAttribute('data-studio-editing');
  if(pushed&&history.state?.studioEditor===marker)history.back();
  if(!signal?.aborted&&origin?.isConnected)origin.focus({preventScroll:true});
  active=false;
 }
}
