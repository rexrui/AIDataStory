import {enhanceSelect} from '/prototype/src/compact-select.mjs';
import {connectSky} from '/index-rail.mjs';

const filter=document.querySelector('.atlas-filter');
for (const select of filter.querySelectorAll('select')) {
  enhanceSelect(select);
  select.onchange=()=>filter.requestSubmit();
}
// Keep status icons in the enhanced menu as well as the rows.
document.querySelectorAll('#ix-status-options [role="menuitemradio"]').forEach((item,i)=>{
  const state=filter.elements.status.options[i].value;
  if (!state) return;
  const icon=document.querySelector('.ix-rail .ix-icon').cloneNode(true);
  icon.querySelector('use').setAttribute('href','#ix-'+state);
  item.prepend(icon);
});
const railLink=document.querySelector('.ix-rail [aria-current]');
if (railLink) railLink.scrollIntoView({block:'nearest',inline:'nearest'});
const records=document.querySelector('.ix-records');
records.querySelectorAll('.ix-line').forEach((row,i)=>row.dataset.point=i);
connectSky(records);

const note=document.querySelector('#atlas-note'),send=document.querySelector('.ix-capture button');
const update=()=>send.disabled=!note.value.trim();
note.oninput=update;
update();
note.onkeydown=e=>{
  if((e.metaKey||e.ctrlKey)&&e.key==='Enter'&&!e.isComposing&&!send.disabled){
    e.preventDefault();
    note.form.requestSubmit();
  }
};
note.form.onsubmit=()=>{
  send.disabled=true;
  note.form.setAttribute('aria-busy','true');
  send.setAttribute('aria-label','正在整理笔记…');
};
window.addEventListener('pageshow',()=>{
  update();
  note.form.removeAttribute('aria-busy');
  send.setAttribute('aria-label','整理笔记');
});
