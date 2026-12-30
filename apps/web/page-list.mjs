import {listTail} from './list-tail.mjs';

// Read only server-rendered rows. Never insert a second shell, scripts or navigation.
export function mountPages(selector,rowSelector,{root=null,prepare,appendRows}={}){
 const container=document.querySelector(selector),nav=container?.querySelector('[data-pages]');
 if(!nav)return;
 const bindReturn=parent=>{
  if(!container.hasAttribute('data-community')&&!container.classList.contains('atlas-space'))return;
  for(const link of parent.querySelectorAll('a[href^="/assets/"],a.atlas-title')){
   const url=new URL(link.href);
   url.searchParams.set('from',location.pathname+location.search);
   link.href=url.href;
  }
 };
 bindReturn(container);
 const rows=()=>[...container.querySelectorAll(rowSelector)];
 const initial=rows();
 if(!initial.length)return;
 const ids=new Set(initial.map(row=>row.dataset.asset)),visited=new Set();
 const account=container.dataset.account,key='list:return:'+account+location.pathname;
 const link=node=>node.querySelector('a[rel=next]')?.getAttribute('href');
 let next=link(nav),pages=1;
 const prev=nav.querySelector('a[rel=prev]');
 if(prev)nav.before(prev);
 const tail=listTail(nav,{root,start:initial[0],step:async signal=>{
  const url=new URL(next,location.href);
  if(url.origin!==location.origin||url.pathname!==location.pathname||visited.has(url.href))throw Error();
  const response=await fetch(url,{cache:'no-store',signal});
  const revoke=()=>{
   container.replaceChildren();
   try{sessionStorage.removeItem(key);}catch{}
   location.reload();
   throw Error();
  };
  if(signal.aborted)return;
  if(response.redirected||[401,403,404].includes(response.status))revoke();
  if(!response.ok)throw Error();
  const template=document.createElement('template');
  template.innerHTML=await response.text();
  if(signal.aborted)return;
  const page=template.content.querySelector(selector),footer=page?.querySelector('[data-pages]');
  if(!page||page.dataset.account!==account)revoke();
  if(!footer||footer.dataset.version!==nav.dataset.version)throw Object.assign(Error(),{stale:true});
  const fragment=document.createDocumentFragment(),seen=new Set();
  for(const row of page.querySelectorAll(rowSelector)){
   const id=row.dataset.asset;
   if(!id||ids.has(id)||seen.has(id))continue;
   seen.add(id);fragment.append(row);
  }
  prepare?.(fragment);
  bindReturn(fragment);
  const first=fragment.firstElementChild?.querySelector('summary,a,button');
  if(appendRows)appendRows(fragment);else nav.before(fragment);
  for(const id of seen)ids.add(id);
  pages++;visited.add(url.href);
  next=link(footer);
  if(next&&visited.has(new URL(next,location.href).href))next=null;
  return {count:ids.size,next,total:footer.dataset.total,added:seen.size,first};
 }});
 tail.stop();tail.update(ids.size,next,nav.dataset.total);
 if(!next&&ids.size===1&&nav.dataset.version&&!location.search)nav.firstChild.textContent='暂无更早版本';
 function save(target){
  const row=target?.closest(rowSelector);
  if(!row)return;
  const state={url:location.search,id:row.dataset.asset,pages,index:rows().indexOf(row),
   top:row.getBoundingClientRect().top,left:container.querySelector('.catalog-track')?.scrollLeft,
   focus:[...row.querySelectorAll('summary,a,button')].indexOf(target),
   open:rows().filter(r=>r.open).map(r=>r.dataset.asset)};
  try{sessionStorage.setItem(key,JSON.stringify(state));}catch{}
 }
 container.addEventListener('click',e=>save(e.target.closest('a')),true);
 async function restore(){
  try{
   const last=JSON.parse(sessionStorage.getItem(key));sessionStorage.removeItem(key);
   if(last?.url!==location.search)return;
   while(next&&pages<last.pages)if(!await tail.replay())break;
   const items=rows();
   for(const item of items)if(last.open.includes(item.dataset.asset))item.open=true;
   const found=items.find(r=>r.dataset.asset===last.id);
   const row=found||items[Math.min(items.length-1,last.index)];
   if(!row)return;
   if(!found)nav.firstChild.textContent='原记录已不可见，已定位到邻近记录';
   // Wait for column sizing and the browser's history scroll restoration.
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
   const track=container.querySelector('.catalog-track');
   if(track)track.scrollLeft=last.left||0;
   row.querySelectorAll('summary,a,button')[last.focus]?.focus({preventScroll:true});
   (root||window).scrollBy({top:row.getBoundingClientRect().top-last.top,behavior:'instant'});
   row.classList.add('returned');setTimeout(()=>row.classList.remove('returned'),1800);
  }catch{}finally{tail.resume();}
 }
 void restore();
 window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
}
if(document.querySelector('[data-community]'))mountPages('[data-community]','.community-asset');
