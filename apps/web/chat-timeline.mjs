// Result groups are supplied in document order. An absent result means
// there is no safe placement and the header list should be used instead.
export function previewTop(bounds,groups,desired,height){
 let start=bounds.top,best;
 function consider(end){
  if(end-start<height)return;
  const top=Math.max(start,Math.min(desired,end-height));
  if(best===undefined||Math.abs(top-desired)<Math.abs(best-desired))best=top;
 }
 for(const box of groups){
  if(!box.height||box.bottom<=bounds.top||box.top>=bounds.bottom)continue;
  consider(box.top-8);
  start=Math.max(start,box.bottom+8);
 }
 consider(bounds.bottom);
 return best;
}

// Only mounted messages are indexed. No transcript is written to web storage.
export function mountTimeline({dialog,room,log,latest,jumped}){
 const make=(tag,cls,label='')=>Object.assign(document.createElement(tag),{className:cls,textContent:label});
 const button=(cls,label,onclick)=>Object.assign(make('button',cls,label),{type:'button',onclick});
 const top=dialog.querySelector('.chat-top'),rail=make('nav','turn-rail'),strip=make('div','turn-strip');
 const preview=make('div','turn-preview'),sheet=make('dialog','turn-sheet'),rows=make('div','turn-rows');
 const caption=button('turn-caption','新对话',open),trigger=button('turn-trigger','☷',open);
 const bookmarks=new Set(),expanded=new Set();
 const coarse=matchMedia('(pointer: coarse)');
 let items=[],active=-1,pinned,hover=-1,frame,closing;
 for(const el of [trigger,rail,sheet])el.setAttribute('aria-label','本次对话轮次');
 caption.title='查看本次对话轮次';
 trigger.setAttribute('aria-haspopup','dialog');
 top.querySelector('strong').after(caption,trigger);
 sheet.append(make('strong','','本次对话'),button('turn-dismiss','关闭',()=>sheet.close()),rows);
 sheet.oncancel=e=>e.preventDefault();
 sheet.onkeydown=e=>{
  if(e.key!=='Escape')return;
  e.stopPropagation();e.preventDefault();
  if(!e.repeat&&!e.isComposing&&e.keyCode!==229)sheet.close();
 };
 sheet.onclick=e=>{if(e.target===sheet)sheet.close();};
 rail.append(strip,preview);log.before(rail);room.append(sheet);
 preview.hidden=rail.hidden=trigger.hidden=caption.hidden=true;
 let pointer;
 function close(){
  pointer=undefined;clearTimeout(closing);hover=-1;preview.hidden=true;preview.replaceChildren();
  strip.querySelector('.pointed')?.classList.remove('pointed');
 }
 function jump(i){
  const item=items[i];
  if(!item||!log.contains(item.el))return;
  if(sheet.open)sheet.close();
  close();jumped();pinned=item.id;
  log.scrollTop+=item.el.getBoundingClientRect().top-log.getBoundingClientRect().top-16;
  item.el.focus({preventScroll:true});
  update();
 }
 function actions(i){
  const {id,title}=items[i];
  const go=button('turn-target',title,()=>jump(i));
  const mark=button('turn-mark','',()=>{
   if(bookmarks.has(id))bookmarks.delete(id);else bookmarks.add(id);
   sync();
  });
  function sync(){
   const saved=bookmarks.has(id);
   mark.textContent=saved?'★':'☆';
   mark.setAttribute('aria-label',(saved?'取消书签':'添加书签')+' · 第 '+(i+1)+' 轮');
   mark.setAttribute('aria-pressed',String(saved));
   items[i].tick.classList.toggle('marked',saved);
  }
  sync();return [go,mark];
 }
 function open(){
  if(!items.length||sheet.open)return;
  close();
  rows.replaceChildren(...items.map((item,i)=>{
   const row=make('div','turn-row');
   row.append(...actions(i));
   if(i===active)row.firstChild.setAttribute('aria-current','true');
   return row;
  }));
  sheet.showModal();
  rows.querySelector('[aria-current]')?.focus();
 }
 // Full-width result grids cross the reading margin. Keep a complete
 // preview in the nearest free band, including after a scroll or fold.
 let lastHeight=38;
 function positionPreview(){
  if(rail.hidden||hover<0)return;
  const item=items[hover];
  if(!item)return;
  const bounds=rail.getBoundingClientRect();
  const tick=item.tick.getBoundingClientRect();
  const height=preview.offsetHeight||lastHeight;
  lastHeight=height;
  const desired=tick.top+(tick.height-height)/2;
  const groups=Array.from(log.querySelectorAll('.studio-results,.chat-results,.chat-results + .group-fold'),el=>el.getBoundingClientRect());
  const best=previewTop(bounds,groups,desired,height);
  if(best===undefined){
   trigger.hidden=false;
   // Keep keyboard navigation on the selected tick when only the list fits.
   if(preview.contains(rail.getRootNode().activeElement))item.tick.focus({preventScroll:true});
   preview.hidden=true;
   return;
  }
  trigger.hidden=true;preview.hidden=false;
  preview.style.top=(best-bounds.top)+'px';
 }
 function peek(i){
  if(!items[i])return;
  close();hover=i;
  const tick=items[i].tick;
  tick.classList.add('pointed');
  preview.replaceChildren(...actions(i));preview.hidden=false;
  positionPreview();
 }
 // Follow a diagonal pointer path to a displaced preview. No overlay
 // covers result controls, so they remain directly clickable throughout.
 function leaving(){
  clearTimeout(closing);
  closing=setTimeout(()=>{if(!rail.contains(rail.getRootNode().activeElement))close();},240);
 }
 function approaching(e){
  if(!pointer||preview.hidden||e.clientX<=pointer.x)return false;
  const box=preview.getBoundingClientRect();
  if(e.clientX>box.right)return false;
  const t=Math.min(1,(e.clientX-pointer.x)/Math.max(1,box.left-pointer.x));
  return e.clientY>=pointer.y+Math.min(0,box.top-pointer.y)*t-4&&
   e.clientY<=pointer.y+Math.max(0,box.bottom-pointer.y)*t+4;
 }
 function track(e){
  if(!pointer||preview.hidden)return;
  if(preview.contains(e.target)){pointer=undefined;clearTimeout(closing);}
  else if(!rail.contains(e.target)&&approaching(e))leaving();
 }
 dialog.addEventListener('pointermove',track);
 rail.onpointerleave=leaving;
 rail.onpointerenter=()=>clearTimeout(closing);
 rail.addEventListener('focusout',e=>{if(!rail.contains(e.relatedTarget))close();});
 rail.onkeydown=e=>{
  if(e.isComposing||e.keyCode===229)return;
  const i=hover<0?active:hover;
  if(e.key===' '&&e.target.matches('.turn-tick')){
   e.preventDefault();
   if(!e.repeat){peek(i);preview.querySelector('.turn-mark')?.click();}
   return;
  }
  const key={ArrowDown:i+1,ArrowUp:i-1,Home:0,End:items.length-1}[e.key];
  if(key===undefined)return;
  e.preventDefault();
  const index=Math.max(0,Math.min(items.length-1,key));
  const tick=items[index].tick;
  strip.scrollTop+=tick.getBoundingClientRect().top-strip.getBoundingClientRect().top-strip.clientHeight/2;
  tick.focus({preventScroll:true});
 };
 function layout(){
  const wide=room.clientWidth>=1188&&dialog.classList.contains('large')&&!coarse.matches;
  rail.hidden=!items.length||!wide;
  trigger.hidden=!items.length||wide;
  rail.style.height=log.clientHeight+'px';
  if(rail.hidden)close();
  for(const {el,id} of items){
   const text=el.querySelector('.turn-text');
   if(!text)continue;
   const limit=(room.clientWidth<=600?8:12)*parseFloat(getComputedStyle(text).lineHeight);
   const toggle=text.nextElementSibling;
   if(toggle.hidden!==(text.scrollHeight<=limit+1))toggle.hidden=text.scrollHeight<=limit+1;
   text.style.maxHeight=toggle.hidden||expanded.has(id)?'none':limit+'px';
  }
  update();
 }
 function update(){
  frame=0;
  const gap=log.scrollHeight-log.clientHeight-log.scrollTop;
  latest.hidden=gap<=80;
  if(!items.length)return;
  const y=log.getBoundingClientRect().top+log.clientHeight*.25;
  let index=items.findIndex(item=>item.id===pinned);
  if(index<0)index=gap<=3?items.length-1:Math.max(0,items.findLastIndex(item=>item.el.getBoundingClientRect().top<=y));
  positionPreview();
  if(index===active)return;
  active=index;
  items.forEach(({tick,el},i)=>{
   if(!rail.contains(rail.getRootNode().activeElement))tick.tabIndex=i===index?0:-1;
   if(i===index)tick.setAttribute('aria-current','true');else tick.removeAttribute('aria-current');
   el.classList.toggle('turn-current',i===index);
  });
  if(hover<0&&!rail.hidden)strip.scrollTop=active*9-strip.clientHeight/2;
 }
 function rebuild(){
  const nodes=[...log.querySelectorAll('.chat-user')].filter(el=>!el.closest('[hidden]'));
  close();
  items=nodes.map((el,i)=>{
   el.tabIndex=-1;
   const id=el.dataset.turnId||=crypto.randomUUID();
   let text=el.querySelector('.turn-text');
   if(!text){
    text=make('div','turn-text',el.textContent);
    if(el.attachments?.length){
     const names=el.attachments.join('\n');
     text.replaceChildren(make('span','turn-files',names),el.textContent.slice(names.length).trimStart());
    }
    const fold=button('turn-fold','',()=>{
     const id=el.dataset.turnId,top=el.getBoundingClientRect().top;
     if(expanded.has(id))expanded.delete(id);else expanded.add(id);
     label();layout();
     log.scrollTop+=el.getBoundingClientRect().top-top;
     if(fold.getBoundingClientRect().top<log.getBoundingClientRect().top)jump(items.findIndex(item=>item.el===el));
    });
    function label(){
     const id=el.dataset.turnId;
     fold.textContent=expanded.has(id)?'收起 ↑':'显示更多 ↓';
     fold.setAttribute('aria-expanded',String(expanded.has(id)));
    }
    label();el.replaceChildren(text,fold);
   }
   const brief=(el.turnCaption??text.textContent).trim().replace(/\s+/g,' ').slice(0,72)||'材料处理';
   const title='第 '+(i+1)+' 轮 · '+brief;
   const tick=button('turn-tick','',()=>jump(i));
   tick.setAttribute('aria-label',title);
   tick.classList.toggle('marked',bookmarks.has(id));
   tick.onfocus=()=>{
    // The keyboard cursor and the visible reading position are independent.
    for(const item of items)item.tick.tabIndex=item.tick===tick?0:-1;
    peek(i);
   };
   tick.onpointerenter=e=>{
    if(rail.contains(rail.getRootNode().activeElement)||approaching(e))return;
    peek(i);pointer={x:e.clientX,y:e.clientY};
   };
   return {el,id,tick,title,brief};
  });
  strip.replaceChildren(...items.map(item=>item.tick));
  caption.textContent=items.find(item=>!/^(你好|您好|嗨|你是谁|hello|hi)[！!。？? ]*$/i.test(item.brief))?.brief||'新对话';caption.hidden=!items.length;
  if(sheet.open)sheet.close();
  rows.replaceChildren();
  active=-1;layout();
 }
 const observer=new MutationObserver(changes=>{
  // A confirmed retry may give the same visible turn a fresh request ID.
  for(const change of changes){
   if(change.attributeName!=='data-turn-id')continue;
   const item=items.find(row=>row.el===change.target);
   if(!item||item.id===item.el.dataset.turnId)continue;
   const id=item.el.dataset.turnId;
   if(bookmarks.delete(item.id))bookmarks.add(id);
   if(expanded.delete(item.id))expanded.add(id);
   if(pinned===item.id)pinned=id;
   item.id=id;
  }
  if(changes.some(c=>c.type==='attributes'&&c.target.matches('.studio-feed')||c.target.matches?.('.chat-user')&& !c.target.querySelector('.turn-text')||
    [...c.addedNodes,...c.removedNodes].some(n=>n.matches?.('.chat-user')||n.querySelector?.('.chat-user'))))rebuild();
 });
 observer.observe(log,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','data-turn-id']});
 const resize=new ResizeObserver(layout);resize.observe(log);
 strip.addEventListener('scroll',positionPreview,{passive:true});
 log.addEventListener('toggle',positionPreview,true);
 log.addEventListener('click',()=>{if(hover>=0&&!frame)frame=requestAnimationFrame(update);});
 log.addEventListener('turnstart',()=>{pinned=undefined;});
 log.addEventListener('scroll',()=>{if(!frame)frame=requestAnimationFrame(update);},{passive:true});
 for(const event of ['wheel','touchmove','pointerdown','keydown'])log.addEventListener(event,()=>{pinned=undefined;},{passive:true});
 latest.addEventListener('click',()=>{pinned=undefined;update();});
 return {
  escape(){if(preview.hidden)return false;items[hover]?.tick.focus({preventScroll:true});close();return true;},
  pin(id){pinned=id;update();},
  snapshot(){return {bookmarks:[...bookmarks],expanded:[...expanded],active:items[active]?.id};},
  restore(data){
   if(!data)return;
   for(const id of data.bookmarks)bookmarks.add(id);
   for(const id of data.expanded)expanded.add(id);
   pinned=data.active;
   rebuild();
  },
  reset(){close();pinned=undefined;expanded.clear();bookmarks.clear();},
  destroy(){dialog.removeEventListener('pointermove',track);observer.disconnect();resize.disconnect();cancelAnimationFrame(frame);close();}
 };
}
