(()=>{
 const root=document.documentElement;
 document.addEventListener('DOMContentLoaded',()=>{
  const id=location.pathname.match(/^\/workspace\/([a-f0-9-]{36})$/)?.[1];
  const back=document.querySelector('.editor-back');
  if(!id||!back)return;
  try{
   const key='catalog:back:'+id,from=new URLSearchParams(location.search).get('from');
   if(from&&/^\/(workspace|discover)(\?|$)/.test(from))sessionStorage.setItem(key,from);
   const saved=sessionStorage.getItem(key);
   if(saved&&/^\/(workspace|discover)(\?|$)/.test(saved)){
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
 // Previous keys may have been written by automatic or obsolete themes.
 const key='aidatastory.manualTheme.v1';
 let current='light';
 function apply(theme){
  const changed=root.dataset.theme!==theme;
  current=theme;
  root.dataset.theme=theme;
  document.querySelectorAll('[data-theme-choice]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.themeChoice===theme)));
  const tint=document.querySelector('meta[name="theme-color"]');
  if(tint)tint.content=theme==='dark'?'#111416':'#f5f8fa';
  if(changed)window.dispatchEvent(new Event('app-theme-change'));
 }
 function restore(){
  let theme=current;
  try{theme=localStorage.getItem(key)==='dark'?'dark':'light';}catch{}
  apply(theme);
 }
 restore();
 function installSwitch(){
  const target=document.querySelector('.header .identity');if(!target)return;
  const group=document.createElement('div');group.className='theme-switch';group.setAttribute('role','group');group.setAttribute('aria-label','外观主题');
  for(const [theme,name] of [['light','亮色'],['dark','暗色']]){
   const b=document.createElement('button');b.type='button';b.textContent=name;b.dataset.themeChoice=theme;b.title='切换为'+name;
   b.onclick=()=>{
    try{localStorage.setItem(key,theme);}catch{}
    apply(theme);
   };
   group.append(b);
  }
  target.before(group);apply(current);
 }
 // Deferred modules may take seconds. Lay out the navigation as soon as HTML is parsed.
 if(document.currentScript?.hasAttribute('data-editor')){
  document.addEventListener('readystatechange',installSwitch,{once:true});
 }else document.addEventListener('DOMContentLoaded',installSwitch);
 window.addEventListener('storage',event=>{if(!event.key||event.key===key)restore();});
 window.addEventListener('pageshow',event=>{if(event.persisted)restore();});
})();
