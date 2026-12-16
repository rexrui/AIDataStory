const guide={
 ref:['引用','A 提及 B，便于查阅'],depends:['依赖','没有 B，A 无法正常工作'],
 calls:['调用','A 运行时执行 B'],contains:['包含','B 是 A 的组成部分，不改变所有权'],
 derived:['衍生','A 在 B 的基础上改写'],alternative:['替代','A 可代替 B 使用'],
 collaborates:['协作','A 与 B 配合完成任务']
};
export const labels=Object.fromEntries(Object.entries(guide).map(([k,[name]])=>[k,name]));
labels.inline='正文引用';

function setupHelp(){
 const button=document.querySelector('[data-relation-help]');
 if(!button)return;
 const tip=document.getElementById(button.getAttribute('aria-controls'));
 // The inspector is independently scrollable. Float its shared guide in
 // the top layer so the bottom sheet cannot clip it on a phone.
 const inspector=button.closest('#inspector');
 if(inspector)tip.popover='manual';
 const place=()=>{
  const {top,bottom,right}=button.closest('header').getBoundingClientRect();
  const below=innerHeight-bottom,above=below<tip.scrollHeight+10&&top>below;
  if(inspector){
   tip.style.left=Math.max(8,right-tip.offsetWidth)+'px';
   tip.style.top=above?'auto':bottom+'px';
   tip.style.bottom=above?innerHeight-top+'px':'auto';
  }else tip.classList.toggle('above',above);
  tip.style.maxHeight=Math.max(0,(above?top:below)-8)+'px';
 };
 let timer;
 const show=open=>{
  clearTimeout(timer);
  tip.hidden=!open;button.setAttribute('aria-expanded',String(open));
  if(open){
   if(inspector&&!tip.matches(':popover-open'))tip.showPopover();
   place();
   window.addEventListener('resize',place);
   window.addEventListener('scroll',place);
   inspector?.addEventListener('scroll',place);
  }else{
   if(inspector&&tip.matches(':popover-open'))tip.hidePopover();
   window.removeEventListener('resize',place);
   window.removeEventListener('scroll',place);
   inspector?.removeEventListener('scroll',place);
  }
 };
 const heading=document.createElement('strong');heading.textContent='方向：当前内容 A → 目标 B';
 tip.append(heading);
 for(const [name,meaning] of Object.values(guide)){
  const row=document.createElement('div'),title=document.createElement('b');
  title.textContent=name;row.append(title,meaning);tip.append(row);
 }
 let pinned=false;
 const close=()=>{pinned=false;show(false);};
 button.onpointerenter=e=>{if(e.pointerType!=='touch')show(true);};
 tip.onpointerenter=()=>clearTimeout(timer);
 button.onpointerleave=tip.onpointerleave=()=>{
  if(!pinned&&!button.matches(':focus-visible'))timer=setTimeout(close,150);
 };
 button.onfocus=()=>show(true);
 button.onblur=close;
 button.onclick=()=>{pinned=!pinned;show(pinned);};
}
setupHelp();
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&document.querySelector('#relation-guide:not([hidden])')){
  document.querySelector('[data-relation-help]').onblur();e.preventDefault();
 }
},true);
document.addEventListener('pointerdown',e=>{
 if(!e.target.closest('[data-relation-help],#relation-guide'))document.querySelector('[data-relation-help]')?.onblur?.();
});

// Replace the relation panel only, leaving any open body and unsaved fields alone.
document.addEventListener('click',e=>{
 const link=e.target.closest('[data-relation-page]');
 if(!link||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
 e.preventDefault();
 refreshPanel(link.closest('#asset-knowledge'),link.href);
});
document.addEventListener('submit',async e=>{
 const form=e.target.closest('[data-knowledge]');
 if(!form)return;
 e.preventDefault();
 const button=form.querySelector('[type=submit],button:not([type])');
 button.disabled=true;
 await refreshPanel(form.closest('#asset-knowledge'),form.getAttribute('action'),{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(Object.fromEntries(new FormData(form)))});
 button.disabled=false;
});
async function refreshPanel(panel,url,options){
 const status=panel.querySelector('[data-knowledge-state]');
 status.textContent='正在更新…';
 try{
  const response=await fetch(url,options);
  const parsed=new DOMParser().parseFromString(await response.text(),'text/html');
  const fresh=parsed.querySelector('#asset-knowledge');
  if(!response.ok||!fresh){
   status.textContent=parsed.querySelector('.workbench p')?.textContent||'未能更新，请检查登录状态。';return;
  }
  panel.querySelector('[data-relation-help]')?.onblur?.();
  panel.replaceWith(fresh);setupHelp();
  fresh.querySelector('[data-knowledge-state]').textContent='已更新';
 }catch{status.textContent='未能确认更新，请检查网络。';}
}

const picker=document.querySelector('.kb-picker');
if(picker){
 const query=picker.querySelector('input'),list=picker.querySelector('[data-options]');
 let accept,timer,request;
 function load(){
  clearTimeout(timer);
  request?.abort();
  list.textContent='正在查找…';
  timer=setTimeout(async()=>{
   const params=new URLSearchParams({q:query.value});
   const controller=request=new AbortController();
   try{
    const response=await fetch('/workspace/reference-targets?'+params,{signal:controller.signal});
    if(!response.ok)throw Error();
    const hits=await response.json();
    if(controller.signal.aborted)return;
    list.textContent=hits.length?'':'没有匹配内容，试试其他名称。';
    for(const hit of hits){
     const b=document.createElement('button'),meta=document.createElement('small');
     b.type='button';b.textContent=hit.title;
     meta.textContent=(hit.mine?'我的 · ':'公开 · ')+(hit.kind==='document'?'文档':hit.kind);
     b.append(meta);
     b.onclick=()=>{picker.close();accept(hit);};
     list.append(b);
    }
   }catch{if(!controller.signal.aborted)list.textContent='未能载入，请检查登录状态后重试。';}
  },140);
 }
 function show(fn){
  accept=fn;
  query.value='';picker.showModal();query.focus();load();
 }
 query.oninput=load;
 picker.querySelector('[data-close]').onclick=()=>picker.close();
 picker.onclose=()=>{clearTimeout(timer);request?.abort();};
 document.addEventListener('click',e=>{
  const b=e.target.closest('[data-choose]');
  if(!b)return;
  show(hit=>{
   b.textContent=hit.title;b.form.elements.namedItem('to').value=hit.key;
   b.form.querySelector('.kb-primary').disabled=false;
  });
 });
 document.addEventListener('knowledge-pick',e=>show(e.detail));
}

// Keep unsaved text on screen if the document was edited in another tab.
const form=document.querySelector('form[data-note]');
if(form)document.addEventListener('submit',async e=>{
 if(e.target!==form||e.defaultPrevented)return;
 e.preventDefault();
 window.__documentSubmitting=false;
 const status=form.querySelector('[data-note-state]'),button=form.querySelector('.kb-primary');
 if(button.disabled)return;
 button.disabled=true;
 status.textContent='正在保存…';
 const snapshot=()=>JSON.stringify(Object.fromEntries(new FormData(form)));
 const body=snapshot();
 try{
  const response=await fetch(form.getAttribute('action'),{method:'POST',headers:{'content-type':'application/json'},body});
  const next=new URL(response.url);
  if(!response.ok||!response.redirected||!/^\/assets\/[a-f0-9-]{36}\/docs\/[a-f0-9-]{36}$/.test(next.pathname)){
   const error=new DOMParser().parseFromString(await response.text(),'text/html');
   status.textContent=error.querySelector('.workbench p')?.textContent||'未能保存，请检查登录状态。';
   return;
  }
  if(body!==snapshot()){
   // A later GET can already include somebody else's edit. Only advance
   // from the exact version accepted by our own successful POST.
   const version=String(Number(JSON.parse(body).version||0)+1);
   form.elements.namedItem('action').value='save';
   history.replaceState(null,'',next.pathname+'?edit=1');
   form.querySelector('.kb-heading a').href=next.pathname;
   for(const [name,value] of [['document',next.pathname.split('/').pop()],['version',version]]){
    const input=form.elements.namedItem(name)||document.createElement('input');
    input.type='hidden';input.name=name;input.value=value;form.append(input);
   }
   status.textContent='有新修改，请再次保存';return;
  }
  window.__documentSubmitting=true;
  location.assign(next.href);
 }catch{status.textContent='保存结果未确认，请检查网络及文档版本。';}
 finally{button.disabled=false;}
});
