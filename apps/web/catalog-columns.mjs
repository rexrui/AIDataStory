// One scroll surface keeps the header and all rows aligned, including after paging.
const minimum=[110,90,64,60,52,60,78,76];
const maximum=960;

function fitTags(track){
 const widths=new WeakMap();
 const observer=new ResizeObserver(entries=>{
  // Restore all labels before measuring, so widening a column reveals them again.
  const changes=[];
  for(const {target:lines,contentRect:{width}} of entries){
   if(!width||widths.get(lines)===width)continue;
   widths.set(lines,width);
   const more=lines.lastElementChild;
   more.hidden=true;
   const tags=[...lines.querySelectorAll('span')];
   for(const tag of tags)tag.hidden=false;
   changes.push({lines,tags,more});
  }
  for(const item of changes){
   const {lines,tags}=item;
   item.limit=tags[0].offsetTop+tags[0].offsetHeight+parseFloat(getComputedStyle(lines).rowGap);
   item.end=tags.findIndex(tag=>tag.offsetTop>item.limit);
  }
  for(const {tags,more,end,limit} of changes){
   if(end<0)continue;
   for(const tag of tags.slice(end))tag.hidden=true;
   more.hidden=false;
   let kept=end;
   more.textContent='+'+(tags.length-kept);
   while(kept && more.offsetTop>limit){
    tags[--kept].hidden=true;
    more.textContent='+'+(tags.length-kept);
   }
   more.setAttribute('aria-label','还有 '+(tags.length-kept)+' 个标签，查看全部标签');
  }
 });
 for(const lines of track.querySelectorAll('.tag-lines')){
  if(lines.childElementCount<=2)continue;
  const more=document.createElement('button');
  more.type='button';
  more.className='tag-more';
  more.hidden=true;
  lines.append(more);
  observer.observe(lines);
 }
}

function previews(track,headings){
 const tip=document.createElement('div');
 tip.className='catalog-preview';
 tip.popover='auto';
 tip.setAttribute('role','tooltip');
 track.after(tip);
 let timer,current;
 function close(){
  clearTimeout(timer);
  if(tip.matches(':popover-open'))tip.hidePopover();
  current=null;
 }
 function leave(){
  clearTimeout(timer);
  timer=setTimeout(close,160);
 }
 tip.onpointerenter=()=>clearTimeout(timer);
 tip.onpointerleave=leave;
 // A fixed preview must not follow a different row when a scroll container moves.
 let listeners;
 tip.ontoggle=()=>{
  listeners?.abort();
  if(!tip.matches(':popover-open'))return;
  listeners=new AbortController();
  const options={capture:true,passive:true,signal:listeners.signal};
  window.addEventListener('scroll',e=>{
   if(e.target!==tip)close();
  },options);
  window.addEventListener('resize',close,options);
 };
 function show(cell,index){
  clearTimeout(timer);
  if(!cell.isConnected||track.querySelector('.dragging'))return;
  if(current===cell&&tip.matches(':popover-open'))return;
  close();
  current=cell;
  const label=document.createElement('strong');
  label.textContent=headings[index].textContent;
  const value=document.createElement('div');
  const tags=cell.querySelectorAll('.tag-lines span');
  if(tags.length){
   value.className='preview-tags';
   for(const tag of tags){
    const chip=document.createElement('span');
    chip.textContent=tag.textContent;
    value.append(chip);
   }
  }else value.textContent=cell.innerText.trim();
  tip.replaceChildren(label,value);
  tip.showPopover();
  tip.scrollTop=0;
  const r=cell.getBoundingClientRect();
  const below=innerHeight-r.bottom,above=r.top;
  const up=below<tip.offsetHeight+18&&above>below;
  tip.style.left=Math.max(10,Math.min(r.left,innerWidth-tip.offsetWidth-10))+'px';
  const y=up?r.top-tip.offsetHeight-6:r.bottom+6;
  tip.style.top=Math.max(10,Math.min(y,innerHeight-tip.offsetHeight-10))+'px';
 }
 for(const row of track.querySelectorAll('.catalog-entry')){
  [...row.children].forEach((cell,index)=>{
   if(cell.matches('.catalog-actions')||cell.textContent.trim()==='—')return;
   cell.removeAttribute('title');
   cell.querySelectorAll('[title]').forEach(el=>el.removeAttribute('title'));
   if(!cell.querySelector('a'))cell.tabIndex=0;
   cell.onpointerenter=e=>{
    if(e.pointerType!=='mouse'||e.buttons)return;
    close();
    timer=setTimeout(()=>show(cell,index),260);
   };
   cell.onpointerleave=e=>{if(e.pointerType==='mouse')leave()};
   cell.addEventListener('focusin',e=>{if(e.target.matches(':focus-visible'))show(cell,index)});
   cell.addEventListener('focusout',leave);
   cell.onclick=e=>{if(!e.target.closest('a'))show(cell,index)};
  });
 }
}
export function mountColumns(root,scope){
 const heading=root?.querySelector(':scope > .catalog-heading');
 if(!heading)return;
 const cells=[...heading.children];
 const key='aidatastory:columns:v1:'+scope;
 const track=document.createElement('div');
 track.className='catalog-track';
 heading.before(track);
 track.append(...root.querySelectorAll(':scope > .catalog-grid'));
 fitTags(track);
 previews(track,cells);
 const measure=()=>cells.map(cell=>cell.getBoundingClientRect().width);
 let widths=null,drag=null;
 try{
  const saved=JSON.parse(localStorage.getItem(key));
  if(Array.isArray(saved)&&saved.length===cells.length&&saved.every((n,i)=>Number.isFinite(n)&&n>=minimum[i]&&n<=maximum))widths=saved;
 }catch{/* Storage can be disabled. */}
 function draw(){
  if(widths)track.style.setProperty('--catalog-columns',widths.map(n=>n+'px').join(' '));
  else track.style.removeProperty('--catalog-columns');
  track.classList.toggle('custom-columns',!!widths);
 }
 function save(){
  try{
   if(widths)localStorage.setItem(key,JSON.stringify(widths));
   else localStorage.removeItem(key);
  }catch{/* Retain the session layout. */}
 }
 function reset(){widths=null;draw();save();track.scrollLeft=0}
 draw();
 cells.forEach((cell,i)=>{
  const grip=document.createElement('span');
  grip.className='column-grip';
  grip.tabIndex=0;
  grip.setAttribute('role','separator');
  grip.setAttribute('aria-orientation','vertical');
  grip.setAttribute('aria-label','调整'+cell.textContent+'列宽');
  grip.setAttribute('aria-valuemin',minimum[i]);
  grip.setAttribute('aria-valuemax',maximum);
  grip.title='拖动调整列宽 · 双击恢复全部默认列宽';
  cell.append(grip);
  function announce(){
   if(cell.offsetWidth)grip.setAttribute('aria-valuenow',cell.offsetWidth);
  }
  const observer=new ResizeObserver(announce);
  observer.observe(cell);
  function change(base,value){
   widths=base.slice();
   widths[i]=Math.max(minimum[i],Math.min(maximum,value));
   draw();
  }
  grip.onpointerdown=e=>{
   if(drag||!e.isPrimary||e.button!==0)return;
   grip.setPointerCapture(e.pointerId);
   drag={id:e.pointerId,x:e.clientX,base:measure(),before:widths};
   grip.classList.add('dragging');
  };
  grip.onpointermove=e=>{
   if(e.pointerId===drag?.id&&grip.hasPointerCapture(e.pointerId))
    change(drag.base,drag.base[i]+e.clientX-drag.x);
  };
  grip.onlostpointercapture=e=>{
   if(e.pointerId!==drag?.id)return;
   drag=null;grip.classList.remove('dragging');save();
  };
  grip.onpointercancel=()=>{if(drag){widths=drag.before;draw()}};
  grip.ondblclick=reset;
  grip.onkeydown=e=>{
   if(drag)return;
   if(e.key==='Home'){e.preventDefault();reset();return}
   if(!['ArrowLeft','ArrowRight'].includes(e.key))return;
   e.preventDefault();
   const base=measure();
   change(base,base[i]+(e.key==='ArrowLeft'?-10:10));
   save();
   grip.scrollIntoView({block:'nearest',inline:'nearest'});
  };
 });
}
