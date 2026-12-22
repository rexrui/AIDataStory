for(const reader of document.querySelectorAll('[data-document-reader]')){
 const body=reader.querySelector('[data-document-body]');
 const start=reader.querySelector('a[href="#document-body"]');
 if(start&&body){
  const nested=document.createDocumentFragment();
  body.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h,i)=>{
   if(!h.textContent.trim())return;
   h.id='document-heading-'+i;
   const a=document.createElement('a');
   a.href='#'+h.id;
   a.textContent=h.textContent;
   a.className='document-outline-child';
   a.dataset.level=h.tagName;
   nested.append(a);
  });
  start.after(nested);
 }
 const items=[...reader.querySelectorAll('.document-outline a')].map(a=>[a,reader.querySelector(a.hash)]).filter(([,node])=>node);
 let current,queued=false;
 function sync(){
  queued=false;
  const top=Math.min(160,innerHeight*0.25);
  let active=items[0]?.[0];
  for(const [link,node] of items)if(node.getBoundingClientRect().top<=top)active=link;
  if(scrollY>0&&scrollY+innerHeight>=document.documentElement.scrollHeight-2)active=items.at(-1)?.[0];
  if(active&&current!==active){
   for(const [a] of items)a.removeAttribute('aria-current');
   active.setAttribute('aria-current','location');
   current=active;
   const nav=active.parentElement;
   if(nav.scrollHeight>nav.clientHeight)nav.scrollTop=active.offsetTop-nav.clientHeight/2;
  }
 }
 function schedule(){if(!queued){queued=true;requestAnimationFrame(sync);}}
 addEventListener('scroll',schedule,{passive:true});
 addEventListener('resize',schedule);
 sync();
 const copy=reader.querySelector('[data-document-copy]'),status=reader.querySelector('[data-document-copy-status]');
 copy?.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(reader.querySelector('[data-markdown-source]')?.content.textContent??body?.innerText??'');status.textContent='正文已复制';}catch{status.textContent='浏览器未授权复制，可以选中文字后复制。';}});
}
