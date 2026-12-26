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
 function attach(container){
  for(const lines of container.querySelectorAll('.tag-lines')){
   if(lines.childElementCount<=2)continue;
   const more=document.createElement('button');
   more.type='button';
   more.className='tag-more';
   more.hidden=true;
   lines.append(more);
   observer.observe(lines);
  }
 }
 attach(track);
 return attach;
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
  const clipped=el=>el.scrollWidth>el.clientWidth+1||el.scrollHeight>el.clientHeight+1;
  if(!cell.querySelector('.tag-more:not([hidden])')&&![cell,...cell.querySelectorAll('a,span,small,.catalog-author')].some(clipped))return;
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
 function bind(container){
  for(const row of container.querySelectorAll('.catalog-entry')){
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
 bind(track);
 return bind;
}
const account=document.querySelector('[data-account]')?.dataset.account||'guest';

export function validSearch(input){
 const text=input.value.trim();
 const bad=Array.from(text).length>200||text.split(/\s+/).length>12;
 input.setCustomValidity(bad?'搜索最多 200 个字符、12 个关键词，请缩短后再试。':'');
 if(bad)input.reportValidity();
 return !bad;
}

export function savedFilters(host,input){
 input.removeAttribute('maxlength');
 input.addEventListener('input',()=>input.setCustomValidity(''));
 const key='aidatastory:queries:'+account+':'+location.pathname;
 const allowed=['mode','saved','limit','q','type','topic','topic_id','status','days','tag','view','sort','scope','feed','page_size'];
 const clean=value=>{
  const params=new URLSearchParams(value);
  return new URLSearchParams(allowed.filter(k=>params.get(k)).map(k=>[k,params.get(k)])).toString();
 };
 let saved=[];
 try{
  const data=JSON.parse(localStorage.getItem(key));
  if(Array.isArray(data))saved=data.filter(s=>typeof s==='string').slice(0,8).map(clean);
 }catch{}
 const box=document.createElement('span');
 box.className='saved-filters';
 const save=document.createElement('button'),menu=document.createElement('select');
 save.type='button';save.textContent='保存筛选';save.title='保存当前已应用的条件到此浏览器';
 menu.setAttribute('aria-label','常用筛选');
 function draw(){
  menu.replaceChildren(new Option('常用筛选',''));
  for(const item of saved){
   const params=new URLSearchParams(item);
   const label=[...params].filter(([k])=>k!=='view').map(([k,v])=>k==='days'?v+' 天':v).join(' · ');
   menu.add(new Option(label||'默认条件',item));
  }
  if(saved.length)menu.add(new Option('清空常用筛选','clear'));
  menu.hidden=!saved.length;
 }
 function persist(){
  try{localStorage.setItem(key,JSON.stringify(saved));draw();save.textContent='已保存';}
  catch{save.textContent='浏览器未允许保存';}
 }
 save.onclick=()=>{
  const item=clean(location.search);
  if(!item){save.textContent='请先应用筛选';return;}
  saved=[item,...saved.filter(x=>x!==item)].slice(0,8);persist();
 };
 menu.onchange=()=>{
  if(menu.value==='clear'){saved=[];persist();save.textContent='保存筛选';}
  else if(menu.value)location.assign(location.pathname+'?'+clean(menu.value));
 };
 box.append(menu,save);host.append(box);draw();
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
 const attach=fitTags(track);
 const bind=previews(track,cells);
 const measure=()=>cells.map((cell,i)=>cell.getBoundingClientRect().width||widths?.[i]||minimum[i]);
 const settingsKey=key+':layout:'+account;
 const layout=document.createElement('details');
 layout.className='catalog-tools';
 layout.innerHTML='<summary>列表设置</summary><div><label>行距 <select aria-label="行距"><option value="normal">标准</option><option value="compact">紧凑</option><option value="loose">宽松</option></select></label><button type="button">恢复默认</button></div>';
 track.before(layout);
 const panel=layout.lastChild,density=panel.querySelector('select');
 const columns=cells.map(cell=>cell.textContent);
 const options=columns.map((name,i)=>{
  if(!i||i===7)return null;
  const label=document.createElement('label'),box=document.createElement('input');
  box.type='checkbox';box.checked=true;
  label.append(box,name);panel.insertBefore(label,panel.lastChild);
  return box;
 });
 let elastic=1;
 try{
  const prefs=JSON.parse(localStorage.getItem(settingsKey));
  if(['loose','compact'].includes(prefs?.density))density.value=prefs.density;
  if(prefs?.elastic===0)elastic=0;
  for(const i of prefs?.hidden??[])if(options[i])options[i].checked=false;
 }catch{}
 function update(){
  const hidden=[];
  for(const [i,box] of options.entries())if(box&&!box.checked)hidden.push(i);
  track.dataset.density=density.value;
  for(const row of track.children)for(const [i,cell] of [...row.children].entries())cell.classList.toggle('omit-column',hidden.includes(i));
  try{localStorage.setItem(settingsKey,JSON.stringify({hidden,density:density.value,elastic}));}catch{}
  draw();
 }
 panel.onchange=update;
 panel.querySelector('button').onclick=()=>{
  options.forEach(box=>{if(box)box.checked=true;});density.value='normal';
  reset();update();layout.open=false;
 };
 const sort=scope==='workspace'?document.querySelector('.atlas-filter [name=sort]'):document.querySelector('#list-sort');
 const sortKeys=['title',null,'topic',null,'type','status','updated',null];
 const active=({name:'title',recent:'updated'})[sort.value]||sort.value;
 cells.forEach((cell,i)=>{
  const id=sortKeys[i];if(!id)return;
  const button=document.createElement('button');
  button.type='button';button.className='catalog-sort';button.textContent=columns[i];
  const asc=active===(id==='updated'?'old':id),desc=active===(id==='updated'?'updated':id+'_desc');
  if(asc||desc)button.dataset.order=asc?'asc':'desc';
  button.setAttribute('aria-label',columns[i]+(asc?'，升序':desc?'，降序':'')+'，点击排序');
  button.onclick=()=>{
   sort.value=id==='updated'?(desc?'old':'updated'):asc?id+'_desc':scope==='workspace'&&id==='title'?'name':id;
   sort.dispatchEvent(new Event('change'));
  };
  cell.replaceChildren(button);
 });
 let widths=null,drag=null;
 try{
  const saved=JSON.parse(localStorage.getItem(key));
  if(Array.isArray(saved)&&saved.length===cells.length&&saved.every((n,i)=>Number.isFinite(n)&&n>=minimum[i]&&n<=maximum))widths=saved;
 }catch{/* Storage can be disabled. */}
 function draw(){
  const visible=cells.map((_,i)=>i).filter(i=>!options[i]||options[i].checked);
  const flex=visible.includes(elastic)?elastic:0;
  const sizes=visible.map(i=>widths?(i===flex?'minmax('+widths[i]+'px,1fr)':widths[i]+'px'):
   ['minmax(110px,1.35fr)','minmax(90px,1.4fr)','minmax(64px,.57fr)','minmax(60px,.85fr)','68px','88px','88px','94px'][i]);
  if(widths||visible.length<8)track.style.setProperty('--catalog-columns',sizes.join(' '));
  else track.style.removeProperty('--catalog-columns');
  const style=getComputedStyle(heading);
  const span=visible.reduce((sum,i)=>sum+(widths?.[i]||0),0)+(visible.length-1)*parseFloat(style.columnGap)+2*parseFloat(style.paddingLeft);
  track.style.setProperty('--catalog-width',widths?span+'px':'0px');
  track.classList.toggle('custom-columns',!!widths);
  track.classList.toggle('pin-edges',!widths||widths[0]+widths[7]<track.clientWidth*.7);
 }
 function save(){
  try{
   if(widths)localStorage.setItem(key,JSON.stringify(widths));
   else localStorage.removeItem(key);
  }catch{/* Retain the session layout. */}
 }
 function reset(){widths=null;elastic=1;draw();save();track.scrollLeft=0}
 update();
 new ResizeObserver(draw).observe(track);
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
   elastic=i===1?0:1;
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
   drag=null;grip.classList.remove('dragging');save();update();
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
   save();update();
   grip.scrollIntoView({block:'nearest',inline:'nearest'});
  };
 });
 return fragment=>{
  const rows=[...fragment.children];
  for(const row of rows)for(const [i,box] of options.entries()){
   if(box&&!box.checked)row.children[i].classList.add('omit-column');
  }
  attach(fragment);bind(fragment);
  track.append(fragment);
  return rows;
 };
}
