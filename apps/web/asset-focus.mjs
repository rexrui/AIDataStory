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
  const {id,title,type,mine}=item;
  const center=lookup(id)??star({id,title,type,mine});
  current={center,groups:[],similar:[],cursor:null,offset:0};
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
  return '<div class="focus-edge"><b>'+label+'</b><span>'+provenance(kind==='material'?'资产资料':source,href)+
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
  const request=active=new AbortController();
  // A cursor cannot attest to earlier permissions. Rebuild the whole
  // requested window; keep only the numeric offset for a failed retry.
  if(current.groups.length)current.offset=current.groups.length;
  const {center,offset,pageSize,cursor}=current;
  const params=new URLSearchParams(location.search);
  params.delete('cursor');
  body.textContent='正在查找关联…';
  if(offset){
   current.groups=[];current.similar=[];current.cursor=null;
   onUpdate(current);
  }
  try{
   const groups=[];
   let data;
   do{
    // Preserve the initial page size; the API accepts at most 50 per request.
    if(offset)params.set('limit',Math.min(50,offset+pageSize-groups.length));
    const response=await fetch('/discovery-focus/'+center.id+'?'+params,{signal:request.signal});
    if(request.signal.aborted)return;
    if(response.status===404){clear();onRevoked();return;}
    if(!response.ok)throw Error();
    data=await response.json();
    if(request.signal.aborted)return;
    groups.push(...data.groups.map(star));
    if(!data.next_cursor||!offset||groups.length>=offset+pageSize)break;
    if(!data.groups.length)throw Error();
    params.set('cursor',data.next_cursor);
   }while(true);
   current.center={...center,...star(data.center)};
   if(center.title!==current.center.title||center.type!==current.center.type)showCenter(current.center);
   current.pageSize??=groups.length;
   current.groups=groups;
   current.similar=data.similar.map(star);
   current.cursor=data.next_cursor;
   render();
   if(offset){
    // UUID order is stable even if an earlier neighbor disappeared.
    const next=cursor?groups.findIndex(g=>g.id>cursor):offset;
    (body.querySelectorAll('[data-neighbor]')[next]??inspector).focus();
   }
  }catch{
   if(request.signal.aborted)return;
   body.innerHTML='<p>关联暂时无法加载</p><button data-load-focus>重试</button>';
   if(offset)body.querySelector('[data-load-focus]').focus();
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
