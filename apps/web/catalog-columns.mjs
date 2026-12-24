// One scroll surface keeps the header and all rows aligned, including after paging.
const minimum=[110,90,64,60,52,60,78,76];
const maximum=960;
export function mountColumns(root,scope){
 const heading=root?.querySelector(':scope > .catalog-heading');
 if(!heading)return;
 const cells=[...heading.children];
 const key='aidatastory:columns:v1:'+scope;
 const track=document.createElement('div');
 track.className='catalog-track';
 heading.before(track);
 track.append(...root.querySelectorAll(':scope > .catalog-grid'));
 // Measure actual wrapped content, including when a saved width is restored.
 const tagObserver=new ResizeObserver(entries=>{
  for(const {target:lines} of entries){
   const button=lines.nextElementSibling;
   button.hidden=lines.scrollHeight<=46;
  }
 });
 for(const lines of track.querySelectorAll('.tag-lines')){
  if(lines.childElementCount<=2)continue;
  const button=document.createElement('button');
  button.type='button';
  button.hidden=true;
  function toggle(open){
   button.setAttribute('aria-expanded',String(open));
   button.textContent=open?'收起':'展开全部';
  }
  toggle(false);
  button.onclick=()=>toggle(button.getAttribute('aria-expanded')!=='true');
  lines.after(button);
  tagObserver.observe(lines);
 }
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
