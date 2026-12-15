const toggle=document.querySelector('[data-tree]');
toggle?.addEventListener('click',()=>{
 const open=toggle.closest('.kb-side').classList.toggle('open');
 toggle.setAttribute('aria-expanded',String(open));
 toggle.textContent=open?'收起':'目录';
});

const picker=document.querySelector('.kb-picker');
if(picker){
 const query=picker.querySelector('input'),list=picker.querySelector('[data-options]');
 let accept,assetsOnly,timer,request;
 function load(){
  clearTimeout(timer);
  request?.abort();
  list.textContent='正在查找…';
  timer=setTimeout(async()=>{
   const params=new URLSearchParams({q:query.value,assets:assetsOnly?'1':'0'});
   const controller=request=new AbortController();
   try{
    const response=await fetch('/knowledge/targets?'+params,{signal:controller.signal});
    if(!response.ok)throw Error();
    const hits=await response.json();
    if(controller.signal.aborted)return;
    list.textContent=hits.length?'':'没有匹配内容，试试其他名称。';
    for(const hit of hits){
     const b=document.createElement('button'),meta=document.createElement('small');
     b.type='button';b.textContent=hit.title;
     meta.textContent=(hit.mine?'我的 · ':'公开 · ')+(hit.kind==='note'?'文档':hit.kind);
     b.append(meta);
     b.onclick=()=>{picker.close();accept(hit);};
     list.append(b);
    }
   }catch{if(!controller.signal.aborted)list.textContent='未能载入，请检查登录状态后重试。';}
  },140);
 }
 function show(fn,assets=false){
  accept=fn;assetsOnly=assets;
  picker.querySelector('strong').textContent=assets?'引用已有资产':'选择文档或资产';
  query.value='';picker.showModal();query.focus();load();
 }
 query.oninput=load;
 picker.querySelector('[data-close]').onclick=()=>picker.close();
 picker.onclose=()=>{clearTimeout(timer);request?.abort();};
 for(const b of document.querySelectorAll('[data-choose]')){
  const pin=b.dataset.choose==='assets';
  b.onclick=()=>show(hit=>{
   b.textContent=hit.title;
   b.form.elements.namedItem(pin?'id':'to').value=pin?hit.key.slice(2):hit.key;
   b.form.querySelector('.kb-primary').disabled=false;
  },pin);
 }
 document.addEventListener('knowledge-pick',e=>show(e.detail));
}

// Keep unsaved text on screen if the document was edited in another tab.
const form=document.querySelector('form[data-note]');
if(form)document.addEventListener('submit',async e=>{
 if(e.target!==form||e.defaultPrevented)return;
 e.preventDefault();
 window.__documentSubmitting=false;
 const status=form.querySelector('[data-note-state]'),button=form.querySelector('.kb-primary');
 if(button.disabled)return;
 button.disabled=true;
 status.textContent='正在保存…';
 const snapshot=()=>JSON.stringify(Object.fromEntries(new FormData(form)));
 const body=snapshot();
 try{
  const response=await fetch('/knowledge',{method:'POST',headers:{'content-type':'application/json'},body});
  const next=new URL(response.url);
  if(!response.ok||!response.redirected||!/^\/knowledge\/[a-f0-9-]{36}$/.test(next.pathname)){
   const error=new DOMParser().parseFromString(await response.text(),'text/html');
   status.textContent=error.querySelector('.workbench p')?.textContent||'未能保存，请检查登录状态。';
   return;
  }
  if(body!==snapshot()){
   // A later GET can already include somebody else's edit. Only advance
   // from the exact version accepted by our own successful POST.
   const version=String(Number(JSON.parse(body).version||0)+1);
   form.elements.namedItem('action').value='save';
   history.replaceState(null,'',next.pathname+'?edit=1');
   form.querySelector('.kb-heading a').href=next.pathname;
   for(const [name,value] of [['id',next.pathname.split('/').pop()],['version',version]]){
    const input=form.elements.namedItem(name)||document.createElement('input');
    input.type='hidden';input.name=name;input.value=value;form.append(input);
   }
   status.textContent='有新修改，请再次保存';return;
  }
  window.__documentSubmitting=true;
  location.assign(next.href);
 }catch{status.textContent='保存结果未确认，请检查网络及文档版本。';}
 finally{button.disabled=false;}
});

const payload=document.querySelector('#kb-network');
if(payload){
 const {nodes,edges,labels}=JSON.parse(payload.textContent);
 const svg=document.querySelector('[data-network]'),aside=document.querySelector('[data-node]');
 const byKey=new Map(nodes.map(n=>[n.key,n]));
 const counts=new Map();
 for(const {src,dst} of edges)for(const key of [src,dst])counts.set(key,(counts.get(key)||0)+1);
 nodes.sort((a,b)=>(counts.get(b.key)||0)-(counts.get(a.key)||0));
 const el=(tag,text)=>{const x=document.createElement(tag);x.textContent=text;return x;};
 const shape=(tag,props,parent=svg)=>{
  const x=document.createElementNS(svg.namespaceURI,tag);
  for(const [key,value] of Object.entries(props))x.setAttribute(key,value);
  parent.append(x);return x;
 };
 const detail=el('section',''),search=el('input',''),list=el('div','');
 list.className='kb-index';
 search.type='search';search.placeholder='定位节点';search.setAttribute('aria-label','定位节点');
 let active=nodes[0];
 const choice=(node,text)=>{
  const b=el('button',text);b.onclick=()=>select(node);
  b.setAttribute('aria-pressed',String(node===active));return b;
 };
 function index(){
  list.replaceChildren(...nodes.filter(n=>n.title.toLowerCase().includes(search.value.trim().toLowerCase()))
   .map(n=>choice(n,n.title)));
 }
 function select(node){
  active=node;
  const link=el('a','打开'+node.label+' ↗');
  link.href=node.href;link.className='kb-primary';
  const connections=edges.filter(e=>e.src===node.key||e.dst===node.key);
  detail.replaceChildren(el('small',node.label+' / '+connections.length+' 条关系'),el('h1',node.title),link);
  const adjacent=el('div','');adjacent.className='kb-neighbors';
  for(const edge of connections){
   const out=edge.src===node.key,other=byKey.get(out?edge.dst:edge.src);
   adjacent.append(choice(other,(out?'→ ':'← ')+labels[edge.kind]+' · '+other.title));
  }
  if(!connections.length)adjacent.append(el('p','此节点尚未建立关系。'));
  detail.append(adjacent);index();draw();
 }
 function draw(){
  const w=svg.clientWidth,h=svg.clientHeight,x=w/2,y=h/2;
  const related=new Set(edges.filter(e=>[e.src,e.dst].includes(active.key)).map(e=>e.src===active.key?e.dst:e.src));
  const compact=w<600,cap=compact?20:68;
  const ordered=nodes.filter(n=>n!==active).sort((a,b)=>Number(related.has(b.key))-Number(related.has(a.key))).slice(0,cap);
  const points=new Map([[active.key,{x,y}]]);
  svg.replaceChildren();
  const limit=Math.min(compact?5:8,ordered.length);
  const dx=Math.max(w*.31,w/2-94),dy=h*.37;
  const rings=ordered.length>limit?[.6,1]:[.88];
  for(const r of rings)shape('ellipse',{cx:x,cy:y,rx:dx*r,ry:dy*r,class:'kb-orbit'});
  ordered.forEach((n,i)=>{
   const first=i<limit,angle=2*Math.PI*(first?i/limit:(i-limit)/(ordered.length-limit))-(first?Math.PI/2:1.28);
   const radius=first?rings[0]:1;
   points.set(n.key,{x:x+dx*radius*Math.cos(angle),y:y+dy*radius*Math.sin(angle)});
  });
  for(const edge of edges){
   const a=points.get(edge.src),b=points.get(edge.dst);
   if(a&&b)shape('line',{x1:a.x,y1:a.y,x2:b.x,y2:b.y,class:([edge.src,edge.dst].includes(active.key)?'direct ':'')+edge.kind});
  }
  const boxes=[];
  for(const [key,p] of points){
   const n=byKey.get(key),main=n===active,near=related.has(key),r=main?12:near?7:5;
   const g=shape('g',{transform:'translate('+p.x+' '+p.y+')',role:'button',tabindex:'0','aria-label':n.title,class:main?'center':near?'near':'outer'});
   shape('title',{},g).textContent=n.label+' · '+n.title;
   shape('circle',{r:Math.max(16,r*2),class:'halo'},g);
   shape('circle',{r},g);
   const max=compact?7:14;
   const label=shape('text',{y:r+22,'text-anchor':'middle'},g);
   label.textContent=n.title.length>max?n.title.slice(0,max)+'…':n.title;
   const half=label.getComputedTextLength()/2+5;
   const cx=Math.min(w-half,Math.max(p.x,half)),cy=p.y+r+18;
   label.setAttribute('x',cx-p.x);
   if(boxes.some(b=>Math.abs(b.cx-cx)<b.half+half&&Math.abs(b.cy-cy)<22))label.remove();
   else boxes.push({cx,cy,half});
   g.onclick=()=>select(n);
   g.onkeydown=e=>{if(['Enter',' '].includes(e.key)){e.preventDefault();select(n);svg.querySelector('.center').focus();}};
  }
 }
 if(active){
  aside.append(detail,search,list);search.oninput=index;
  svg.before(el('small','选择节点查看关系 · 虚线表示包含'+(nodes.length>(svg.clientWidth<600?21:69)?' · 仅展示局部':'')));
  select(active);
  new ResizeObserver(draw).observe(svg);
 }else{
  svg.parentElement.classList.add('empty');
  svg.before(el('p','暂无可见节点。创建文档或加入资产后再来看看。'));
 }
}
