import {listTail} from '/list-tail.mjs';
import {labels} from '/knowledge.mjs';
import {escapeHTML as esc,inspectorHTML,relationshipRows,appendFocusPage} from '/discovery-views.mjs';

// Focus has its own request, cursor and path. The panorama and list keep
// their original records, scroll position, filters and camera.
export function mountFocus(inspector,{types,lookup,onUpdate,onRevoked,onHighlight}){
 const summary=inspector.querySelector('[data-center]'),body=inspector.querySelector('[data-connections]');
 const path=[];
 const panel=inspector.parentElement;
 const mobile=matchMedia('(max-width:767px)');
 const fold=document.createElement('button');
 fold.type='button';fold.className='focus-fold';
 body.id='focus-connections';fold.setAttribute('aria-controls',body.id);
 function collapse(value){
  panel.classList.toggle('folded',value);
  fold.textContent=value?'展开':'收起';
  fold.setAttribute('aria-expanded',String(!value));
 }
 fold.onclick=()=>collapse(!panel.classList.contains('folded'));
 mobile.addEventListener('change',()=>collapse(false));
 function highlight(id,direction,kind){
  for(const row of body.querySelectorAll('[data-peer]')){
   const active=row.dataset.peer===id;
   row.classList.toggle('is-path',active);
   for(const b of row.querySelectorAll('[data-direction]')){
    b.classList.toggle('is-edge',active&&b.dataset.direction===direction&&b.dataset.kind===kind);
   }
  }
  onHighlight(id,direction,kind);
 }
 function point(target){
  const row=target?.closest?.('[data-peer]');
  const edge=target?.closest?.('.focus-edge')?.querySelector('[data-direction]');
  highlight(row?.dataset.peer,edge?.dataset.direction,edge?.dataset.kind);
 }
 body.onpointerover=e=>point(e.target);
 body.onpointerleave=()=>point(document.activeElement);
 body.onfocusin=e=>point(e.target);
 body.onfocusout=e=>point(e.relatedTarget);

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
 let current,active,tail;
 function clear(){
  tail?.destroy();collapse(false);active?.abort();current=null;path.length=0;
  inspector.querySelector('[data-relation-help]').onblur?.();
  inspector.hidden=true;summary.replaceChildren();body.replaceChildren();
  delete inspector.dataset.asset;
  onUpdate(null);
 }
 const star=s=>({...s,type:types[s.type]??s.type});
 function showCenter(center){
  const previous=path.length?'<button data-back-center>上一步</button>':'';
  summary.innerHTML=previous+inspectorHTML(center);
  summary.prepend(fold);
  summary.querySelector('[data-show-list]').hidden=!lookup(center.id);
 }
 function select(item,back=false,saved={}){
  if(!item||item.id===current?.center.id)return;
  tail?.destroy();
  if(current&&!back)path.push(current.center.id);
  active?.abort();
  const {id,title,type,mine}=item;
  const center=lookup(id)??star({id,title,type,mine});
  collapse(mobile.matches&&!!saved.folded);
  const two=!!saved.two;
  depth.setAttribute('aria-pressed',String(two));depth.textContent=two?'返回直接关联':'二度关联';
  inspector.querySelector('header strong').textContent=two?'二度关联':'直接关联';
  current={center,groups:[],similar:[],cursor:null,offset:saved.offset||0,pageSize:saved.pageSize,two};
  inspector.querySelector('[data-relation-help]').onblur?.();
  inspector.hidden=false;inspector.scrollTop=0;
  inspector.dataset.asset=center.id;
  const deleted=center.visibility==='deleted';
  showCenter(center);
  inspector.querySelector('header').hidden=deleted;
  body.replaceChildren();
  inspector.focus({preventScroll:true});
  onUpdate(current);
  if(!deleted)void load(true,saved.scroll);
 }
 function render(from=0){
  const {groups,similar,cursor}=current;
  const rows=groups.slice(from).map(group=>'<article data-peer="'+esc(group.id)+'"><button data-neighbor="'+esc(group.id)+'">'+esc(group.title)+
   '</button>'+relationshipRows(current.center,group,labels)+'</article>').join('');
  const more='<div data-tail></div>';
  const like=similar.length?'<strong>相似推荐</strong>'+similar.map(s=>'<div class="focus-similar"><button data-similar="'+
   esc(s.id)+'">'+esc(s.title)+'</button><small>'+esc(s.reason)+'</small></div>').join(''):'';
  if(current.two){
   const paths=current.second.map(s=>'<article><small>经 '+esc(s.via_title)+' 到达 </small><button data-second="'+esc(s.id)+'">'+esc(s.title)+'</button></article>').join('');
   body.innerHTML='<strong>二度关联'+(current.secondMore?' · 前 12 条':'')+'</strong>'+(paths||'<p>暂无可见二度关联</p>');
   onUpdate(current);return;
  }
  if(from){
   body.querySelector('[data-tail]').insertAdjacentHTML('beforebegin',rows);
  }else{
   tail?.destroy();
   body.innerHTML=(rows||'<p>暂无可见关联</p>')+more+like;
   const host=body.querySelector('[data-tail]');
   tail=listTail(host,{root:body,start:body.firstElementChild,step:signal=>load(false,body.scrollTop,signal)});
   tail.update(groups.length,cursor,current.total);
  }
  onUpdate(current);
 }
 async function load(refresh=false,scroll=refresh?body.scrollTop:0,signal){
  if(!signal)tail?.destroy();
  active?.abort();
  const request=active=new AbortController();
  signal?.addEventListener('abort',()=>request.abort(),{once:true});
  // A cursor cannot attest to earlier permissions. Rebuild the whole
  // requested window; keep only the numeric offset for a failed retry.
  if(current.groups.length)current.offset=refresh?Math.max(0,current.groups.length-current.pageSize):current.groups.length;
  const {center,offset,pageSize}=current;
  const previous=current.groups;
  const params=new URLSearchParams(location.search);
  params.delete('cursor');
  if(['fulltext','semantic'].includes(params.get('mode'))){
   params.delete('limit');
   params.set('mode',current.fallback?'fulltext':document.getElementById('discovery')?.dataset.effectiveMode||params.get('mode'));
  }params.set('depth',current.two?'2':'1');
  if(!signal){
   body.textContent='正在查找关联…';
   current.groups=[];current.similar=[];current.cursor=null;
   onUpdate(current);
  }
  try{
   const groups=[],seen=new Set();
   let data;
   do{
    // Preserve the initial page size; the API accepts at most 50 per request.
    if(offset)params.set('limit',Math.min(50,offset+pageSize-groups.length));
    const response=await fetch('/discovery-focus/'+center.id+'?'+params,{signal:request.signal,cache:'no-store'});
    if(request.signal.aborted)return;
    const owner=response.headers.get('x-catalog-account');
    if([401,403].includes(response.status)||owner&&owner!==document.querySelector('.contextbar').dataset.account){
     clear();location.replace('/discover');return;
    }
    if(response.status===404){
     if(path.length)previousCenter();
     else {clear();onRevoked();}
     return;
    }
    // A changed revision can invalidate a continuation. Restart once without it.
    if(response.status===400&&params.has('cursor')){
     current.groups=[];current.offset=0;current.pageSize=undefined;
     return load(true,0);
    }
    if(!response.ok)throw Error();
    data=await response.json();
    if(request.signal.aborted)return;
    if(data.fallback_reason)current.fallback=true;
    if(appendFocusPage(groups,data)){
     current.offset=0;current.pageSize=undefined;scroll=0;
     break;
    }
    if(!data.next_cursor||!offset||groups.length>=offset+pageSize)break;
    if(!data.groups.length||seen.has(data.next_cursor))throw Error();
    seen.add(data.next_cursor);
    params.set('cursor',data.next_cursor);
   }while(true);
   current.center={...center,...star(data.center)};
   showCenter(current.center);
   current.pageSize??=groups.length||12;
   inspector.querySelector('header strong').textContent=current.two?'二度关联':
    Number.isInteger(data.total)?'直接关联 · '+data.total:'直接关联';
   current.total=data.total;
   current.groups=[...new Map(groups.map(g=>[g.id,star(g)])).values()];current.second=(data.second??[]).map(star);current.secondMore=data.second_more;
   const oldSimilar=JSON.stringify(current.similar);
   current.similar=data.similar.map(star);
   current.cursor=data.next_cursor;
   const keep=signal&&!data.pagination_reset&&JSON.stringify(previous)===JSON.stringify(current.groups.slice(0,previous.length))
    &&JSON.stringify(current.similar)===oldSimilar;
   render(keep?previous.length:0);
   if(!keep&&current.fallback){
    body.insertAdjacentHTML('afterbegin','<p role="status">语义检索暂不可用，已用全文检索</p><button class="secondary" data-retry-focus>重试语义</button>');
   }
   if(!keep)body.scrollTop=scroll||0;
   return {count:current.groups.length,next:current.cursor,total:current.total,added:current.groups.length-previous.length,
    first:body.querySelectorAll('[data-neighbor]')[previous.length]};
  }catch{
   if(request.signal.aborted||signal)return;
   body.innerHTML='<p>关联暂时无法加载</p><button data-load-focus>重试</button>';
   if(offset)body.querySelector('[data-load-focus]').focus();
  }
 }
 function previousCenter(){
  const id=path.pop();
  select(lookup(id)??{id,title:'正在加载…'},true);
 }
 inspector.addEventListener('click',e=>{
  const b=e.target.closest('button');
  if(!b||!current)return;
  if(b.hasAttribute('data-retry-focus')){
   current.fallback=false;current.groups=[];current.offset=0;current.pageSize=undefined;
   void load();return;
  }
  if(b.hasAttribute('data-load-focus'))void load();
  if(b.hasAttribute('data-back-center'))previousCenter();
  if(b.dataset.direction)point(b);
  if(b.dataset.second)select(current.second.find(g=>g.id===b.dataset.second));
  if(b.dataset.neighbor)select(current.groups.find(g=>g.id===b.dataset.neighbor));
  if(b.dataset.similar)select(current.similar.find(g=>g.id===b.dataset.similar));
 });
 function refresh(){
  if(!current)return;
  const center=lookup(current.center.id);
  if(center){current.center=center;showCenter(center);}
  if(current.center.visibility!=='deleted')void load(true);
  else {active?.abort();current.groups=[];body.replaceChildren();inspector.querySelector('header').hidden=true;onUpdate(current);}
 }
 function snapshot(){
  if(!current)return null;
  return {path:[...path],id:current.center.id,two:current.two,scroll:body.scrollTop,
   offset:Math.max(0,current.groups.length-(current.pageSize||0)),pageSize:current.pageSize,
   folded:panel.classList.contains('folded')};
 }
 function restore(saved){
  const valid=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
  if(!valid(saved?.id)||!Array.isArray(saved.path)||!saved.path.every(valid))return false;
  path.push(...saved.path);
  select(lookup(saved.id)??{id:saved.id,title:'正在加载…'},true,saved);
  return true;
 }
 return {select,clear,refresh,highlight,snapshot,restore,get center(){return current?.center;}};
}
