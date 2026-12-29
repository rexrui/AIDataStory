// One observer per visible scroll surface. A stopped generation cannot re-arm itself.
export function listTail(host,{root=null,start,step}){
 const status=document.createElement('span'),button=document.createElement('button'),skip=document.createElement('button');
 status.setAttribute('role','status');
 button.type=skip.type='button';
 skip.className='list-skip';skip.textContent='跳过列表';
 host.classList.add('list-tail');
 host.replaceChildren(status,button);
 start.before(skip);
 let observer,run,more=false,paused=false,error=false,timer,disposed=false;
 const events=new AbortController();
 function watch(){
  observer?.disconnect();
  if(!more||paused||run||error||document.hidden||disposed||!window.IntersectionObserver)return;
  const margin=Math.min(480,Math.max(200,(root?.clientHeight||innerHeight)/2));
  observer=new IntersectionObserver((entries,source)=>{
   if(source===observer&&entries.some(e=>e.isIntersecting)&&host.getClientRects().length)void advance();
  },{root,rootMargin:'0px 0px '+margin+'px'});
  observer.observe(host);
 }
 function update(count,next,total,added=0){
  more=!!next;error=false;
  host.hidden=!count;
  skip.hidden=!more;
  button.classList.toggle('back-to-top',!more);
  button.textContent=more?'加载更多':'返回顶部';
  status.textContent=more?(added?'新增 '+added+' 条，':'')+'已显示 '+count+(total?' / '+total:'')+' 条':
   '已全部显示 · 共 '+count+' 条';
  watch();
 }
 function busy(value){
  clearTimeout(timer);
  host.setAttribute('aria-busy',String(value));
  button.setAttribute('aria-disabled',String(value));
  if(value)timer=setTimeout(()=>{status.textContent='正在加载更多…';},150);
 }
 function stop(){
  paused=true;
  observer?.disconnect();
  run?.abort();run=null;busy(false);
 }
 async function advance(manual=false,replay=false){
  if(!more||run||disposed||(!manual&&!replay&&(paused||error||document.hidden)))return false;
  observer?.disconnect();
  const active=run=new AbortController();
  busy(true);
  try{
   const result=await step(active.signal);
   if(active.signal.aborted)return false;
   if(!result)throw Error();
   const {count,next,total,added,first}=result;
   update(count,next&&added>0,total,added);
   if(manual)first?.focus();
   return true;
  }catch(e){
   if(active.signal.aborted)return false;
   error=true;
   status.textContent=e?.stale?'版本已更新，请刷新后继续':'后续内容加载失败，已显示的内容仍可查看';
   button.textContent=e?.stale?'刷新':'重试';
   if(e?.stale)button.onclick=()=>location.reload();
   return false;
  }finally{
   if(run===active){run=null;busy(false);watch();}
  }
 }
 button.onclick=()=>{
  if(run||disposed)return;
  if(!more){if(!start.hasAttribute('tabindex'))start.tabIndex=-1;start.focus({preventScroll:true});start.scrollIntoView();return;}
  paused=false;void advance(true);
 };
 skip.onclick=()=>{paused=true;observer?.disconnect();button.focus();host.scrollIntoView({block:'end'});};
 document.addEventListener('visibilitychange',watch,{signal:events.signal});
 window.addEventListener('pagehide',stop,{signal:events.signal});
 return {update,replay:()=>advance(false,true),stop,resume(){paused=false;watch();},
  destroy(){disposed=true;events.abort();stop();skip.remove();}};
}
