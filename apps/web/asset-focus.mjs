import {labels} from '/knowledge.mjs';
import {escapeHTML as esc,inspectorHTML} from '/prototype/src/views.mjs';

// Focus has its own request, cursor and path. The panorama and list keep
// their original records, scroll position, filters and camera.
export function mountFocus(inspector,{types,lookup,clean,onUpdate,onRevoked}){
 const summary=inspector.querySelector('[data-center]'),body=inspector.querySelector('[data-connections]');
 const path=[];
 let current,active;
 function clear(){
  active?.abort();current=null;path.length=0;
  inspector.querySelector('[data-relation-help]').onblur?.();
  inspector.hidden=true;summary.replaceChildren();body.replaceChildren();
  delete inspector.dataset.asset;
  onUpdate(null);
 }
 const star=s=>({...s,type:types[s.type]??s.type});
 function showCenter(center){
  const previous=path.length?'<button data-back-center>上一步</button>':'';
  summary.innerHTML=previous+clean(inspectorHTML(center));
  summary.querySelector('[data-show-list]').hidden=!lookup(center.id);
 }
 function select(item,back=false){
  if(!item||item.id===current?.center.id)return;
  if(current&&!back)path.push(current.center.id);
  active?.abort();
  const center=lookup(item.id)??star(item);
  current={center,groups:[],similar:[],cursor:null};
  inspector.querySelector('[data-relation-help]').onblur?.();
  inspector.hidden=false;inspector.scrollTop=0;
  inspector.dataset.asset=center.id;
  const deleted=center.visibility==='deleted';
  showCenter(center);
  inspector.querySelector('header').hidden=deleted;
  body.replaceChildren();
  inspector.focus({preventScroll:true});
  onUpdate(current);
  if(!deleted)void load();
 }
 const provenance=(text,href)=>href?'<a href="'+esc(href)+'">'+esc(text)+'</a>':esc(text);
 function line({kind,direction,source,href,target,targetHref}){
  const label=direction==='out'?labels[kind]+' →':'← '+labels[kind];
  return '<div class="focus-edge"><b>'+label+'</b><span>'+provenance(source,href)+
   (targetHref?' → '+provenance(target,targetHref):'')+'</span></div>';
 }
 function render(){
  const {groups,similar,cursor}=current;
  const rows=groups.map(group=>'<article><button data-neighbor="'+esc(group.id)+'">'+esc(group.title)+
   '</button>'+group.edges.map(line).join('')+'</article>').join('');
  const more=cursor?'<button data-load-focus>加载更多</button>':'';
  const like=similar.length?'<strong>相似资产</strong>'+similar.map(s=>'<div class="focus-similar"><button data-similar="'+
   esc(s.id)+'">'+esc(s.title)+'</button><small>'+esc(s.reason)+'</small></div>').join(''):'';
  body.innerHTML=(rows||'<p>暂无可见关联</p>')+more+like;
  onUpdate(current);
 }
 async function load(){
  active?.abort();
  const request=active=new AbortController(),{center,cursor,groups}=current;
  const params=new URLSearchParams(location.search);
  params.delete('cursor');
  if(cursor)params.set('cursor',cursor);
  const more=body.querySelector('[data-load-focus]');
  if(more){more.disabled=true;more.textContent='加载中…';}
  else body.textContent='正在查找关联…';
  try{
   const response=await fetch('/discovery-focus/'+center.id+'?'+params,{signal:request.signal});
   if(request.signal.aborted)return;
   if(response.status===404){clear();onRevoked();return;}
   if(!response.ok)throw Error();
   const data=await response.json();
   if(request.signal.aborted)return;
   current.center={...center,...star(data.center)};
   if(center.title!==current.center.title||center.type!==current.center.type)showCenter(current.center);
   current.groups=[...new Map([...groups,...data.groups.map(star)].map(g=>[g.id,g])).values()];
   current.similar=data.similar.map(star);
   current.cursor=data.next_cursor;
   render();
   if(cursor)body.querySelectorAll('[data-neighbor]')[groups.length]?.focus();
  }catch{
   if(request.signal.aborted)return;
   if(more){more.disabled=false;more.textContent='重试';}
   else body.innerHTML='<p>关联暂时无法加载</p><button data-load-focus>重试</button>';
  }
 }
 inspector.addEventListener('click',e=>{
  const b=e.target.closest('button');
  if(!b||!current)return;
  if(b.hasAttribute('data-load-focus'))void load();
  if(b.hasAttribute('data-back-center')){
   const id=path.pop();
   select(lookup(id)??{id,title:'正在加载…'},true);
  }
  if(b.dataset.neighbor)select(current.groups.find(g=>g.id===b.dataset.neighbor));
  if(b.dataset.similar)select(current.similar.find(g=>g.id===b.dataset.similar));
 });
 return {select,clear,get center(){return current?.center;}};
}
