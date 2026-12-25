import {mountChat} from '/capture-chat.mjs';
import {mountColumns,savedFilters,validSearch} from '/catalog-columns.mjs';
import {highlight} from '/discovery-views.mjs';
const query=new URLSearchParams(location.search).get('q');
if(query)for(const title of document.querySelectorAll('.atlas-title'))title.innerHTML=highlight(title.textContent,query);
mountColumns(document.querySelector('.atlas-library'),'workspace');
const filter=document.querySelector('.atlas-filter'),select=filter.elements.status,wrap=document.createElement('div'),trigger=document.createElement('button'),menu=document.createElement('div');
wrap.className='atlas-picker';menu.className='atlas-menu';menu.setAttribute('role','menu');menu.hidden=true;trigger.type='button';trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-expanded','false');trigger.textContent=select.selectedOptions[0].text+'　⌄';trigger.setAttribute('aria-label','资产状态筛选：'+select.selectedOptions[0].text);select.after(wrap);wrap.append(trigger,menu);select.hidden=true;
function toggle(open){menu.hidden=!open;trigger.setAttribute('aria-expanded',String(open));}
for(const opt of select.options){const b=document.createElement('button');b.type='button';b.setAttribute('role','menuitemradio');b.setAttribute('aria-checked',String(opt.selected));if(['public','draft','private'].includes(opt.value)){const i=new Image();i.src='/atlas-media/'+opt.value+'.png';i.alt='';b.append(i)}b.append(opt.text+(opt.selected?'　✓':''));b.onclick=()=>{select.value=opt.value;filter.requestSubmit()};menu.append(b)}
trigger.onclick=()=>toggle(menu.hidden);wrap.onkeydown=e=>{if(e.key==='Escape'){toggle(false);trigger.focus()}if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();toggle(true);const items=[...menu.children],i=items.indexOf(document.activeElement);items[(i<0?(e.key==='ArrowDown'?0:items.length-1):(i+(e.key==='ArrowDown'?1:-1)+items.length)%items.length)].focus()}};document.addEventListener('pointerdown',e=>{if(!wrap.contains(e.target))toggle(false)});wrap.onfocusout=e=>{if(!wrap.contains(e.relatedTarget))toggle(false)};filter.elements.topic_id.onchange=filter.elements.sort.onchange=()=>filter.requestSubmit();
const form=document.querySelector('.atlas-capture'),note=form.elements.note;
const send=form.querySelector('button[type=submit]'),status=form.querySelector('[role=status]');
const preview=form.querySelector('.capture-preview');
function captureState(busy,message=''){
 preview.textContent=note.value.trim().replace(/\s+/g,' ');
 form.setAttribute('aria-busy',String(busy));
 note.readOnly=busy;
 send.disabled=busy||!note.value.trim();
 status.textContent=message;
}
note.addEventListener('input',()=>captureState(false));
window.addEventListener('pageshow',()=>captureState(false));
captureState(false);
// Keep the dock above the on-screen keyboard without resizing the list.
const viewport=window.visualViewport;
if(viewport){
 const positionDock=()=>{
   const inset=Math.max(0,innerHeight-viewport.height-viewport.offsetTop);
   form.style.setProperty('--keyboard-inset',inset+'px');
 };
 viewport.addEventListener('resize',positionDock);
 viewport.addEventListener('scroll',positionDock);
 positionDock();
}
form.addEventListener('keydown',event=>{
 if(event.isComposing||event.keyCode===229)return;
 if(event.key==='Escape')event.target.blur();
 if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)){
   event.preventDefault();
   if(!send.disabled)form.requestSubmit();
 }
});
const chat=mountChat(document.querySelector('#capture-chat'),form.elements.csrf.value);
form.querySelector('[data-intent]').onclick=()=>{
 if(chat.start(note.value,'search')){note.value='';captureState(false);}
};
form.querySelector('#capture-help').onclick=()=>{
 if(chat.start(note.value,'permission')){note.value='';captureState(false);}
};
form.querySelector('.capture-history').onclick=()=>chat.history();
form.addEventListener('submit',event=>{
 event.preventDefault();
 if(!note.value.trim())return;
 if(!chat.start(note.value))return;
 note.value='';
 captureState(false);
});

savedFilters(filter,filter.elements.q);
filter.addEventListener('submit',e=>{if(!validSearch(filter.elements.q))e.preventDefault()});
filter.elements.days.onchange=filter.elements.page_size.onchange=()=>filter.requestSubmit();
const space=document.querySelector('.atlas-space');
const lastKey='catalog:return:'+space.dataset.account;
function restoreRow(){
 try{
  const last=JSON.parse(sessionStorage.getItem(lastKey));
  if(last?.url===location.pathname+location.search){
   const row=[...document.querySelectorAll('[data-asset]')].find(el=>el.dataset.asset===last.id);
   row?.classList.add('returned');
   if(row)setTimeout(()=>row.classList.remove('returned'),1800);
   requestAnimationFrame(()=>row?.scrollIntoView({block:'center'}));
   sessionStorage.removeItem(lastKey);
  }
 }catch{}
}
restoreRow();
window.addEventListener('pageshow',e=>{if(e.persisted)restoreRow();});
space.addEventListener('click',e=>{
 const row=e.target.closest('[data-asset]');
 if(!row||!e.target.closest('a'))return;
 try{
  const url=location.pathname+location.search;
  sessionStorage.setItem(lastKey,JSON.stringify({url,id:row.dataset.asset}));
  sessionStorage.setItem('catalog:back:'+row.dataset.asset,url);
 }catch{}
});
