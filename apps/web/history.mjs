import {mountPages} from '/page-list.mjs';
function bind(root){
 for(const dialog of root.querySelectorAll('dialog')){
  const trigger=dialog.previousElementSibling;
  trigger.addEventListener('click',()=>dialog.showModal());
  dialog.querySelector('[data-close]').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>trigger.focus());
 }
 for(const form of root.querySelectorAll('form')){
  form.addEventListener('submit',event=>{
    if(form.dataset.pending){event.preventDefault();return;}
    form.dataset.pending='true';
    const button=form.querySelector('.primary');
    button.disabled=true;
    button.textContent='正在恢复…';
  });
 }
}
bind(document.querySelector('.history'));
mountPages('.revision-list','.history-row',{prepare:bind});
