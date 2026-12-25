for(const dialog of document.querySelectorAll('.history dialog')){
 const trigger=dialog.previousElementSibling;
 trigger.addEventListener('click',()=>dialog.showModal());
 dialog.querySelector('[data-close]').addEventListener('click',()=>dialog.close());
 dialog.addEventListener('close',()=>trigger.focus());
}
for(const form of document.querySelectorAll('.history form')){
 form.addEventListener('submit',event=>{
   if(form.dataset.pending){event.preventDefault();return;}
   form.dataset.pending='true';
   const button=form.querySelector('.primary');
   button.disabled=true;
   button.textContent='正在恢复…';
 });
}
window.addEventListener('pageshow',event=>{if(event.persisted)location.reload();});
