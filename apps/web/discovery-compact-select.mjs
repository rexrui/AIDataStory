export function nextOption(i,n,key){
 return key==='Home'?0:key==='End'?n-1:key==='ArrowDown'?(i+1)%n:key==='ArrowUp'?(i+n-1)%n:i;
}
export function enhanceSelect(select){
 if(!('showPopover' in HTMLElement.prototype))return {sync(){}};
 const trigger=document.createElement('button'), menu=document.createElement('div');
 trigger.type='button';trigger.className='compact-trigger';
 menu.id=select.id+'-options';menu.className='compact-options';menu.popover='auto';
 const label=select.getAttribute('aria-label')||'排序';
 menu.setAttribute('role','menu');menu.setAttribute('aria-label',label);
 trigger.setAttribute('aria-haspopup','menu');trigger.setAttribute('aria-controls',menu.id);
 const rows=[];let group=null,signature='';
 function build(){
 rows.length=0;menu.replaceChildren();group=null;
 for(const option of select.options){
  const parent=option.parentElement;
  if(parent.tagName==='OPTGROUP'&&parent!==group){
   group=parent;const caption=document.createElement('div');caption.className='compact-caption';caption.textContent=parent.label;menu.append(caption);
  }
  const row=document.createElement('button');row.type='button';row.tabIndex=-1;
  row.setAttribute('role','menuitemradio');row.textContent=option.textContent;
  row.onclick=()=>{menu.hidePopover();select.value=option.value;select.dispatchEvent(new Event('change',{bubbles:true}));sync();trigger.focus();};
  rows.push(row);menu.append(row);
 }
 signature=[...select.options].map(o=>o.value+'\0'+o.textContent).join('\n');
 }
 build();
 function sync(){
  if(signature!==[...select.options].map(o=>o.value+'\0'+o.textContent).join('\n'))build();
  const value=select.selectedOptions[0]?.textContent||'';
  trigger.textContent=value;trigger.title=value;
  trigger.setAttribute('aria-label',label+'：'+value);
  trigger.setAttribute('aria-expanded',String(menu.matches(':popover-open')));
  rows.forEach((r,i)=>r.setAttribute('aria-checked',String(i===select.selectedIndex)));
 }
 function place(){
  const rect=trigger.getBoundingClientRect(),width=Math.min(select.id==='asset-type'?196:152,innerWidth-24);
  menu.style.width=width+'px';menu.style.left=Math.max(12,Math.min(rect.left,innerWidth-width-12))+'px';
  const below=innerHeight-rect.bottom-18,above=rect.top-18;
  const flip=below<172&&above>below;
  menu.style.maxHeight=Math.max(60,Math.min(280,flip?above:below))+'px';
  menu.style.top=flip?'auto':rect.bottom+6+'px';menu.style.bottom=flip?innerHeight-rect.top+6+'px':'auto';
 }
 function open(){place();menu.showPopover();sync();rows[Math.max(0,select.selectedIndex)]?.focus();}
 trigger.onclick=()=>menu.matches(':popover-open')?menu.hidePopover():open();
 trigger.onkeydown=e=>{if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();open();}};
 menu.onkeydown=e=>{
  if(e.key==='Escape'||e.key==='Tab'){if(e.key==='Escape')e.preventDefault();menu.hidePopover();trigger.focus();return;}
  if(['ArrowDown','ArrowUp','Home','End'].includes(e.key)){e.preventDefault();rows[nextOption(rows.indexOf(document.activeElement),rows.length,e.key)]?.focus();}
 };
 menu.addEventListener('toggle',sync);
 window.addEventListener('resize',()=>{if(menu.matches(':popover-open'))place();});
 window.addEventListener('scroll',()=>{if(menu.matches(':popover-open'))place();},{passive:true});
 select.after(trigger);select.hidden=true;document.body.append(menu);sync();return {sync};
}
