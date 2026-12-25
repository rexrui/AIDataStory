import {labels} from '/knowledge.mjs';
import {escapeHTML as esc,inspectorHTML} from '/prototype/src/views.mjs';

// Focus has its own request, cursor and path. The panorama and list keep
// their original records, scroll position, filters and camera.
export function mountFocus(inspector,{types,lookup,clean,onUpdate,onRevoked}){
 const summary=inspector.querySelector('[data-center]'),body=inspector.querySelector('[data-connections]');
 const path=[];
 const depth=document.createElement('button');
 depth.type='button';depth.textContent='二度关联';depth.setAttribute('aria-pressed','false');
 inspector.querySelector('header').append(depth);
 depth.onclick=()=>{
  if(!current)return;
  current.two=!current.two;
  depth.setAttribute('aria-pressed',String(current.two));
  depth.textContent=current.two?'返回直接关联':'二度关联';
  inspector.querySelector('header strong').textContent=current.two?'二度关联':'直接关联';
  current.offset=0;current.groups=[];current.cursor=null;
  void load();
 };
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
  depth.setAttribute('aria-pressed','false');depth.textContent='二度关联';
  inspector.querySelector('header strong').textContent='直接关联';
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
  if(current.two){
   const paths=current.second.map(s=>'<article><small>经 '+esc(s.via_title)+'</small><button data-second="'+esc(s.id)+'">'+esc(s.title)+'</button></article>').join('');
   body.innerHTML='<strong>二度关联'+(current.secondMore?' · 前 12 条':'')+'</strong>'+(paths||'<p>暂无可见二度关联</p>');
   onUpdate(current);return;
  }
  body.innerHTML=(rows||'<p>暂无可见关联</p>')+more+like;
  onUpdate(current);
 }
 async function load(refresh=false){
  active?.abort();
  const request=active=new AbortController();
  // A cursor cannot attest to earlier permissions. Rebuild the whole
  // requested window; keep only the numeric offset for a failed retry.
  if(current.groups.length)current.offset=refresh?Math.max(0,current.groups.length-current.pageSize):current.groups.length;
  const {center,offset,pageSize,cursor}=current;
  const params=new URLSearchParams(location.search);
  params.delete('cursor');params.set('depth',current.two?'2':'1');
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
   current.groups=groups;current.second=(data.second??[]).map(star);current.secondMore=data.second_more;
   current.similar=data.similar.map(star);
   current.cursor=data.next_cursor;
   render();
   if(offset&&!refresh){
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
  if(b.dataset.second)select(current.second.find(g=>g.id===b.dataset.second));
  if(b.dataset.neighbor)select(current.groups.find(g=>g.id===b.dataset.neighbor));
  if(b.dataset.similar)select(current.similar.find(g=>g.id===b.dataset.similar));
 });
 function refresh(){
  if(!current)return;
  const center=lookup(current.center.id);
  if(center){current.center=center;showCenter(center);}
  if(current.center.visibility!=='deleted')void load(true);
 }
 return {select,clear,refresh,get center(){return current?.center;}};
}
