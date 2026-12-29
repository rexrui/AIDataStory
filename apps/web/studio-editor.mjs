import {toHTML} from '/markdown-desk.mjs';

// The preview is scoped to one server proposal and one live page. Nothing
// except a random navigation marker enters session history.
let active=false;
const pending=new WeakMap();
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
function button(text,onclick){
 return Object.assign(node('button',text),{type:'button',onclick});
}

function markdown(form){
 const body=form.elements.namedItem('body');
 const bar=node('div',''),preview=node('article','');
 bar.className='toolbar';bar.setAttribute('role','group');bar.setAttribute('aria-label','正文格式');
 preview.hidden=true;
 const toggle=button('预览',()=>{
  if(!body.hidden){
   preview.innerHTML=toHTML(body.value,new Map(),true);
   for(const link of preview.querySelectorAll('a'))link.replaceWith(...link.childNodes);
  }
  preview.hidden=body.hidden;body.hidden=!body.hidden;
  toggle.textContent=body.hidden?'编辑':'预览';
  if(!body.hidden)body.focus();
 });
 for(const [label,left,right] of [['标题','## ',''],['加粗','**','**'],['列表','- ',''],['引用','> ',''],['代码','`','`']]){
  bar.append(button(label,()=>{
   if(body.hidden)toggle.click();
   const {selectionStart:start,selectionEnd:end,value}=body;
   const prefix=!right&&start&&value[start-1]!=='\n'?'\n'+left:left;
   if(value.length+prefix.length+right.length>body.maxLength)return body.reportValidity();
   body.setRangeText(prefix+value.slice(start,end)+right,start,end,'end');
   body.focus();body.setSelectionRange(start+prefix.length,end+prefix.length);
   body.dispatchEvent(new Event('input',{bubbles:true}));
  }));
 }
 bar.append(toggle);body.before(bar);body.after(preview);
}

export async function openStudioEditor({state,csrf,account,apply,signal}){
 if(active||signal?.aborted)return;
 active=true;
 const life=new AbortController(),listen={signal:life.signal};
 const origin=document.activeElement,host=document.createElement('div'),root=host.attachShadow({mode:'open'});
 const marker=crypto.randomUUID();
 const {chatId,seq,proposalId,target}=state;
 const type=state.draft.type;
 let pushed=false;
 async function verify(){
  const response=await fetch('/workspace/assistant/studio/state',{method:'POST',cache:'no-store',redirect:'error',
   signal:AbortSignal.any([life.signal,AbortSignal.timeout(15000)]),headers:{'Content-Type':'application/json'},
   body:JSON.stringify({protocol:3,csrf,account,chatId})});
  const current=response.ok&&await response.json();
  if(!current||current.saved||current.paused||current.chatId!==chatId||current.seq!==seq||!proposalId||current.proposalId!==proposalId||
    current.target?.id!==target?.id||current.target?.version!==target?.version||current.draft?.type!==type)
   throw Error('当前稿件已变化或不可用，请回到会话重新核对。');
  return current;
 }
 signal?.addEventListener('abort',()=>life.abort(),listen);
 try{
  document.body.append(host);
  const css=document.createElement('link');
  css.rel='stylesheet';css.href='/studio-editor.css';
  const styled=new Promise((resolve,reject)=>{css.onload=resolve;css.onerror=()=>reject(Error('编辑器样式未加载，请重试。'));});
  root.append(css);
  const [current,template]=await Promise.all([verify(),fetch('/workspace/assistant/editor/'+encodeURIComponent(type),
   {cache:'no-store',redirect:'error',signal:AbortSignal.any([life.signal,AbortSignal.timeout(15000)])}).then(r=>r.ok&&r.json()),styled]);
  if(life.signal.aborted)return;
  if(!template||template.account!==account)throw Error('请核对登录状态后重试。');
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
  const initial=new Map();
  for(const field of controls){
   const value=original[field.name]??'';
   if(field.tagName==='SELECT'&&value&&![...field.options].some(o=>o.value===value))field.add(new Option('原选项已失效',value));
   field.value=value;initial.set(field,field.value);
   if(retained?.patch[field.name]!==undefined)field.value=retained.patch[field.name];
  }
  const changes=()=>Object.fromEntries(controls.filter(f=>f.value!==initial.get(f)).map(f=>[f.name,f.value]));
  const dirty=()=>Object.keys(changes()).length>0;
  const hint=()=>status.textContent=dirty()?'有未应用修改 · 仅保留在本页':'应用后仍需在会话中确认保存。';
  if(target)form.querySelector('strong').textContent+=' · 工作版 v'+target.version;
  if(retained)status.textContent='已恢复未应用修改 · 仅保留在本页';
  if(current.bodyLocked){
   const body=form.elements.body;
   body.readOnly=true;
   body.before(node('small','原稿含富文本或引用。请在工作版修改正文，其余字段仍可编辑。'));
  }else markdown(form);
  let saving=false,closing=false;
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
    pending.set(state,{account,proposalId,patch:changes(),scroll:main.scrollTop,body:form.elements.body.scrollTop});close();
   }),button('放弃本次修改',()=>{pending.delete(state);close();}));
  dialog.oncancel=e=>{e.preventDefault();if(!saving)leave();};
  form.querySelector('[data-close]').onclick=leave;
  form.oninput=event=>{event.target.setCustomValidity('');hint();};
  form.onsubmit=async event=>{
   event.preventDefault();
   if(saving||closing)return;
   const patch=changes();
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
    status.textContent=error.message||'应用失败，修改仍在，请重试。';
   }finally{saving=false;form.inert=false;}
  };
  window.addEventListener('keydown',e=>{
   if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='s'){
    e.preventDefault();e.stopImmediatePropagation();hint();
   }
  },{capture:true,...listen});
  window.addEventListener('beforeunload',e=>{if(dirty()){e.preventDefault();e.returnValue='';}},listen);
  window.addEventListener('popstate',()=>{
   pushed=false;
   if(saving||dirty()){push();if(!saving)leave();}
   else close();
  },listen);
  window.addEventListener('pagehide',()=>{host.hidden=true;dialog.close();prompt.close();},listen);
  window.addEventListener('pageshow',async e=>{
   if(!e.persisted)return;
   try{await verify();if(!life.signal.aborted){host.hidden=false;dialog.showModal();}}
   catch{pending.delete(state);close();}
  },listen);
  document.body.setAttribute('data-studio-editing','');
  push();dialog.showModal();form.elements.namedItem('title').focus({preventScroll:true});
  if(retained){main.scrollTop=retained.scroll;form.elements.body.scrollTop=retained.body;}
  if(!life.signal.aborted)await new Promise(resolve=>life.signal.addEventListener('abort',resolve,{once:true}));
  closing=true;
  prompt.close();dialog.close();
 }catch(error){
  if(!signal?.aborted)throw error;
 }finally{
  life.abort();host.remove();document.body.removeAttribute('data-studio-editing');
  if(pushed&&history.state?.studioEditor===marker)history.back();
  if(!signal?.aborted&&origin?.isConnected)origin.focus({preventScroll:true});
  active=false;
 }
}
