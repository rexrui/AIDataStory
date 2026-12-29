// Only the server-rendered page proof and display counter leave this module.
const script=document.querySelector('script[data-visit-proof]');
const header=document.querySelector('body > :is(.site-header,.header)');
if(script&&header&&window===window.top&&!document.getElementById('visit-settings'))mount();

function mount(){
 const home=header.classList.contains('site-header');
 const paused=script.dataset.choice==='paused';
 const marker=()=>document.cookie.split(';').map(v=>v.trim()).find(v=>v.startsWith('ads_visit_choice='))?.split('=')[1];
 function setMarker(value){
  document.cookie='ads_visit_choice='+value+'; Path=/; SameSite=Lax; Max-Age=2592000'+(location.protocol==='https:'?'; Secure':'');
  return marker()===value;
 }
 // Each approval gets a fresh opaque generation. No account, session or
 // visitor ID is available to this script, even when the user opts in.
 let proof=script.dataset.visitProof,generation=script.dataset.visitGeneration;
 const matches=()=>!!generation&&marker()==='yes.'+generation;
 let allowed=script.dataset.choice==='on'&&matches();
 let epoch=0,view=0,sent=false,away=false;
 const toggle=document.createElement('button');
 toggle.id='visit-settings';
 toggle.type='button';
 toggle.setAttribute('aria-controls','visit-preferences');
 toggle.setAttribute('aria-label','统计设置');
 toggle.innerHTML='<span aria-hidden="true">统计设置</span><small></small>';
 if(home)header.querySelector('.brand').after(toggle);
 else header.querySelector('.real-identity').before(toggle);
 const panel=document.createElement('aside');
 panel.id='visit-preferences';
 panel.setAttribute('aria-label','访问统计设置');
 panel.hidden=true;
 panel.innerHTML=`
  <div class="visit-copy">
   <strong></strong>
   管理员可查看你访问的页面类别和时间。游客用随机代号，登录后按账号显示。拒绝不影响使用。
   <details><summary>范围与保留期限</summary>
    仅适用于本浏览器当前身份的官网和产品页，切换身份后需重新选择。可随时在统计设置中撤回，停止后续记录。
    管理员最多可查看最近 30 个自然日的记录，满 30 天的明细由独立任务定期清理，备份不会同步清除。
   </details>
   <span role="status"></span>
  </div>
  <div class="visit-actions">
   <button type="button" data-allow>同意统计</button>
   <button type="button" data-deny>暂不统计</button>
  </div>
  <button type="button" data-dismiss aria-label="关闭统计设置">×</button>`;
 header.after(panel);
 const allow=panel.querySelector('[data-allow]'),deny=panel.querySelector('[data-deny]');
 const message=panel.querySelector('[role=status]');
 function render(){
  toggle.querySelector('small').textContent=paused?'已暂停':allowed?'已开启':'未开启';
  toggle.title='统计设置 · '+toggle.querySelector('small').textContent;
  toggle.setAttribute('aria-expanded',String(!panel.hidden));
  panel.querySelector('strong').textContent=paused?'访问统计已暂停。':allowed?'已允许统计访问。':'允许统计访问吗？';
  allow.hidden=paused||allowed;
  deny.textContent=paused||allowed?'撤回同意':'暂不统计';
 }
 const promptKey='ads.visit.prompted';
 function resetPrompt(){
  try{sessionStorage.removeItem(promptKey);}catch{}
 }
 function rememberDisplay(){
  if(panel.hidden||document.visibilityState!=='visible'||paused||allowed)return;
  try{sessionStorage.setItem(promptKey,'yes');}catch{}
 }
 function show(open,focus=true){
  panel.hidden=!open;
  if(!open)panel.querySelector('details').open=false;
  render();
  rememberDisplay();
  if(focus)(open?panel.querySelector('summary'):toggle).focus({preventScroll:true});
 }
 toggle.onclick=()=>show(panel.hidden);
 panel.querySelector('[data-dismiss]').onclick=()=>show(false);
 panel.onkeydown=e=>{if(e.key==='Escape'){e.stopPropagation();show(false);}};
 let channel;
 try{channel=new BroadcastChannel('ads-visit-change');}catch{}
 function invalidate(){
  resetPrompt();
  epoch++;
  allowed=false;
  allow.disabled=deny.disabled=false;
  message.textContent='统计设置已改变，请刷新页面后再设置。';
  render();
 }
 if(channel)channel.onmessage=()=>{if(!matches())invalidate();};

 async function post(op,fields){
  const r=await fetch('/visits/'+op,{method:'POST',mode:'same-origin',credentials:'same-origin',cache:'no-store',
   referrerPolicy:'no-referrer',redirect:'error',headers:{'Content-Type':'application/json'},
   body:JSON.stringify({proof,...fields}),signal:AbortSignal.timeout(6000)});
  if(!r.ok)throw Error();
  if(op==='choice'){
   const result=await r.json();
   if(typeof result.proof!=='string'||!result.proof)throw Error();
   if(fields.allow&&(typeof result.generation!=='string'||!/^[a-f0-9-]{36}$/.test(result.generation)))throw Error();
   return result;
  }
 }
 function display(){
  if(away||document.visibilityState!=='visible'||document.prerendering)return;
  rememberDisplay();
  if(!allowed)return;
  if(!matches()){invalidate();return;}
  if(sent)return;
  sent=true;
  const current=epoch;
  void post('view',{view}).catch(()=>{
   if(current===epoch)message.textContent='本次统计未能确认，不会自动重试。';
  });
 }
 async function choose(yes){
  if(generation&&!matches()){invalidate();return;}
  const current=++epoch,initial=marker();
  allowed=false;
  allow.disabled=true;
  deny.disabled=!yes;
  message.textContent='正在更新…';
  try{
   // Only an exact generation may veto offline. Unapproved or stale pages
   // must pass the server's session and proof check before changing shared
   // state. A pending approval has no positive marker and cannot send views.
   const veto=!yes&&matches();
   if(veto){
    if(!setMarker('no'))throw Error();
    generation=undefined;
    resetPrompt();
    channel?.postMessage('invalidate');
   }
   const next=await post('choice',{allow:yes});
   if(current!==epoch)return;
   if(!veto){
    if(marker()!==initial||!setMarker(yes?'yes.'+next.generation:'no'))throw Error();
    resetPrompt();
    channel?.postMessage('invalidate');
   }
   proof=next.proof;
   generation=next.generation;
   allowed=yes;
   message.textContent='';
   show(false);
   if(yes)display();
  }catch{
   if(current===epoch){
    message.textContent='未能确认设置，已暂停本页统计。请重试或刷新页面。';
    render();
   }
  }finally{
   if(current===epoch)allow.disabled=deny.disabled=false;
  }
 }
 allow.onclick=()=>choose(true);
 deny.onclick=()=>choose(false);
 addEventListener('pagehide',()=>{away=true;epoch++;});
 addEventListener('pageshow',e=>{
  if(e.persisted&&away){view++;sent=false;}
  away=false;
  display();
 });
 document.addEventListener('visibilitychange',display);
 document.addEventListener('prerenderingchange',display);
 // A stale affirmative marker without its matching grant is not consent.
 // Remember only a displayed prompt, never the compact entry alone.
 let first=!paused&&!allowed&&marker()!=='no';
 try{if(sessionStorage.getItem(promptKey))first=false;}catch{first=false;}
 const roomy=home?matchMedia('(min-width: 1200px) and (min-height: 900px)').matches:
  !document.querySelector('.studio-editor,[data-document-reader]')&&innerHeight>=620;
 show(first&&roomy,false);
 display();
}
