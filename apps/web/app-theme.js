(()=>{
 const root=document.documentElement;let mode='auto';
 function apply(){
  // UTC+8 is fixed for Beijing; do not use the browser/server local timezone.
  const hour=Math.floor((Date.now()/3600000+8)%24);
  const theme=mode==='auto'?(hour>=7&&hour<19?'light':'dark'):mode;
  const changed=root.dataset.theme!==theme;
  root.dataset.theme=theme;root.dataset.themeMode=mode;
  document.querySelectorAll('[data-theme-choice]').forEach(b=>b.setAttribute('aria-pressed',String(b.dataset.themeChoice===theme)));
  if(changed)window.dispatchEvent(new Event('app-theme-change'));
 }
 function set(value){mode=['light','dark'].includes(value)?value:'auto';apply();}
 set('auto');
 document.addEventListener('DOMContentLoaded',()=>{
  const target=document.querySelector('.header .identity');if(!target)return;
  const group=document.createElement('div');group.className='theme-switch';group.setAttribute('role','group');group.setAttribute('aria-label','外观主题');
  group.title='默认按北京时间自动配色；手动切换仅限当前页面，刷新后恢复自动';
  for(const [theme,name] of [['light','亮色'],['dark','暗色']]){
   const b=document.createElement('button');b.type='button';b.textContent=name;b.dataset.themeChoice=theme;b.title='临时切换为'+name+'；刷新或进入其他页面后恢复北京时间自动配色';b.onclick=()=>set(theme);group.append(b);
  }
  target.before(group);apply();
 });
 setInterval(()=>{if(mode==='auto')apply();},15000);
 window.addEventListener('focus',apply);
 document.addEventListener('visibilitychange',apply);
})();
