// The header loads independently of chat history and the conversation renderer.
const trigger=document.querySelector('[data-assistant-toggle]');
const account=trigger.dataset.account;
const key='assistant:tab';
const read=()=>{try{return JSON.parse(sessionStorage.getItem(key))||{};}catch{return {};}};
const write=value=>{try{sessionStorage.setItem(key,JSON.stringify(value));}catch{}};
let state=read(),instance,loading,expired=false;
if(state.account!==account||window.opener&&performance.getEntriesByType('navigation')[0]?.type==='navigate'){
 state={account,tab:crypto.randomUUID()};write(state);
}
const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('assistant:session'):null;
function invalidate(){
 expired=true;
 instance?.clear();
 if(read().account===account)write({});
}
channel?.addEventListener('message',e=>{if(e.data!==account)invalidate();});
document.querySelector('form[action="/logout"]')?.addEventListener('submit',()=>{
 invalidate();channel?.postMessage(null);
});
async function verify(){
 const response=await fetch('/assistant/bootstrap',{cache:'no-store',redirect:'error'});
 if(!response.ok)throw Error();
 const data=await response.json();
 if(expired||data.account!==account||instance&&instance.csrf!==data.csrf){
  invalidate();throw Error();
 }
 return data;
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
async function toggle(){
 if(loading)return;
 if(instance?.opened()){instance.close();return;}
 if(expired){location.reload();return;}
 loading=true;
 trigger.setAttribute('aria-busy','true');
 try{
  const [data,{mountChat}]=await Promise.all([verify(),import('/capture-chat.mjs'),loadStyles()]);
  if(expired)return;
  instance??=mountChat({trigger,data,state,remember:patch=>{
   if(!expired)write(Object.assign(state,patch));
  },invalidate});
  await instance.open();
 }catch{
  trigger.title=expired?'登录状态已变化，点击刷新':'助手暂不可用，点击重试';
  trigger.setAttribute('aria-label',trigger.title);
 }finally{loading=false;trigger.removeAttribute('aria-busy');}
}
if(account){
 trigger.onclick=e=>{e.preventDefault();toggle();};
 channel?.postMessage(account);
 if(location.hash==='#assistant'||state.open)toggle();
 document.addEventListener('visibilitychange',async()=>{
  if(document.hidden||!instance||expired)return;
  try{await verify();await instance.refresh();}catch{invalidate();}
 });
 window.addEventListener('pagehide',()=>{instance?.hide();});
 window.addEventListener('pageshow',async e=>{
  if(!e.persisted)return;
  try{await verify();location.reload();}catch{invalidate();}
 });
}
