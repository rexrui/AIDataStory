(()=>{
 const root=document.documentElement;
 document.addEventListener('DOMContentLoaded',()=>{
  const edit=document.querySelector('.document-byline .doc-edit');
  const source=document.querySelector('.detail-back');
  if(edit?.pathname&&source&&source.origin===location.origin){
   try{sessionStorage.setItem('catalog:back:'+edit.pathname.split('/').pop(),source.pathname+source.search);}catch{}
  }
  const id=location.pathname.match(/^\/workspace\/([a-f0-9-]{36})$/)?.[1];
  const back=document.querySelector('.editor-back');
  if(!id||!back)return;
  try{
   const key='catalog:back:'+id,from=new URLSearchParams(location.search).get('from');
   if(from&&/^\/(workspace|discover)(\?|$)/.test(from))sessionStorage.setItem(key,from);
   const saved=sessionStorage.getItem(key);
   if(saved&&/^\/(workspace|discover|favorites|community|authors\/[a-f0-9-]{36}|moderation-notices|admin\/reports)(\?|$)/.test(saved)&&!/[\\#\x00-\x1f\x7f]/.test(saved)&&saved.length<=1024){
    back.href=saved;back.textContent='← 返回资产列表';
   }
  }catch{}
 });
 // This script runs before first paint. Keep the server-rendered draft read-only
 // until the format controls, attachment references and submit handlers are ready.
 if(document.currentScript?.hasAttribute('data-editor')){
  root.dataset.editorLoading='';
  const guard=event=>{
   if(event.target.id!=='studio-edit')return;
   if(!root.hasAttribute('data-editor-loading'))return;
   event.preventDefault();
   event.stopImmediatePropagation();
   document.querySelector('[data-editor-preview] [role=status]')?.scrollIntoView({block:'center'});
  };
  document.addEventListener('submit',guard,true);
  document.addEventListener('DOMContentLoaded',()=>{
   if(!root.hasAttribute('data-editor-loading')){
    document.removeEventListener('submit',guard,true);
    return;
   }
   const status=document.querySelector('[data-editor-preview] [role=status]');
   if(status)status.textContent='编辑器加载失败。请刷新页面重试，正文尚未更改。';
  });
 }
})();
