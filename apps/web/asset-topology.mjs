// Canvas 3D projection adapted from the user's local knowledge-engine reference.
// Only real assets and configured themes are nodes. Focus is a projection of
// the same sky, leaving its camera and rotation preferences unchanged.
export function mountGraph(canvas,{assets,themes,state,onSelect,onTopic,onType,onCameraChange}){
 const host=canvas.parentElement,ctx=canvas.getContext('2d'),labels=host.querySelector('#graph-labels');
 const abort=new AbortController(),signal=abort.signal,reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let items=assets,topics=themes,s=state,w=0,h=0,frame=0,visible=true,drag=null,moved=false,hover=null,last=0;
 let {rx=-.12,ry=.22,zoom=1,paused=reduced.matches}=state.camera;
 let points=[],nodes=[],edges=[],tagLinks=[],extent=180,cloud=[],threads=[],focusNodes=[];
 const glow=document.createElement('canvas');glow.width=64;glow.height=64;
 const gc=glow.getContext('2d'),gr=gc.createRadialGradient(32,32,0,32,32,32);
 gr.addColorStop(0,'rgba(255,197,150,.65)');gr.addColorStop(.15,'rgba(255,123,88,.24)');gr.addColorStop(1,'rgba(255,100,65,0)');
 gc.fillStyle=gr;gc.fillRect(0,0,64,64);
 const hud=document.createElement('div');hud.className='topology-hud';
 const heading=document.createElement('span'),count=document.createElement('span');
 heading.textContent='ASSET UNIVERSE / 资产关系图';hud.append(heading,count);host.append(hud);
 const legend=document.createElement('div');legend.className='topology-legend';
 const typeColors={Prompt:'#f4917a',Skill:'#ecd2b0',Tool:'#9fbdc6',Agent:'#decf85','AI App':'#a6bca1'};
 legend.setAttribute('role','group');legend.setAttribute('aria-label','按资产类型筛选');hud.append(legend);
 function syncTypes(){
  legend.replaceChildren();
  const hint=document.createElement('small');hint.textContent='主题聚类 / 类型着色';legend.append(hint);
  for(const type of ['',...Object.keys(typeColors)]){
   const n=items.filter(a=>a.type===type).length;
   const b=button(type?(type==='AI App'?'App':type)+' '+n:'全部类型',()=>onType?.(type));
   b.setAttribute('aria-pressed',String((s.query?.type||'')===type));
   b.setAttribute('aria-label',type?'筛选 '+type:'显示全部资产类型');
   b.style.color=typeColors[type]||'#dedbbb';legend.append(b);
  }
 }
 const pause=document.createElement('button');pause.type='button';host.querySelector('.map-tools').append(pause);
 function syncMotion(){
  const moving=!paused&&!focusNodes.length;
  pause.textContent=paused?'继续旋转':'暂停旋转';pause.setAttribute('aria-pressed',String(moving));canvas.dataset.rotating=String(moving);schedule();
 }
 pause.onclick=()=>{paused=!paused;syncMotion();};
 reduced.addEventListener('change',()=>{paused=reduced.matches;syncMotion();},{signal});syncMotion();
 document.addEventListener('visibilitychange',()=>{if(document.hidden){cancelAnimationFrame(frame);frame=0;}else{last=0;schedule();}},{signal});
 function button(text,fn,cls=''){const b=document.createElement('button');b.textContent=text;b.className=cls;b.type='button';b.onclick=fn;return b;}
 const keys=document.createElement('div');
 keys.className='star-keys';keys.setAttribute('role','toolbar');keys.setAttribute('aria-label','选择星点，方向键切换，回车探索');host.append(keys);
 keys.onkeydown=e=>{
  const shift={ArrowRight:1,ArrowDown:1,ArrowLeft:-1,ArrowUp:-1}[e.key];
  if(!shift)return;
  e.preventDefault();
  const buttons=[...keys.children],i=buttons.indexOf(e.target);
  buttons[(i+shift+buttons.length)%buttons.length].focus({preventScroll:true});
 };
 function starKey(item,i){
  const b=button(item.title,()=>onSelect(item));
  b.dataset.star=item.id;b.tabIndex=i?-1:0;
  b.onfocus=()=>{
   keys.querySelector('[tabindex="0"]')?.setAttribute('tabindex','-1');
   b.tabIndex=0;hover=item.id;schedule();
  };
  b.onblur=()=>{hover=null;schedule();};
  return b;
 }
 function rebuild(){
  keys.replaceChildren(...items.map(starKey));
  nodes=[];edges=[];tagLinks=[];cloud=[];threads=[];labels.replaceChildren();
  let seed=42;const rand=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
  const centers=[[-125,-80,30],[-210,30,-20],[-170,135,40],[150,-15,10],[210,105,-25],[-35,205,10],[90,-190,10],[235,185,35],[-5,-50,-85],[5,85,90],[135,255,-20],[-120,-220,-20]];
  const group=topics.map((t,i)=>{const p=centers[i]||[Math.cos(i*2.4)*290,Math.sin(i*2.4)*270,Math.sin(i)*70];return{...t,x:p[0],y:p[1],z:p[2]};});
  for(const t of group){
   const index=nodes.length;nodes.push({...t,kind:'topic',title:t.name});
   const b=button(t.name+' · '+items.filter(a=>a.topic===t.name).length,()=>onTopic(t.name),'topic-label');b.dataset.topic=t.id;labels.append(b);nodes[index].label=b;
   // Decorative filaments are atmosphere, not additional asset records or click targets.
   const start=cloud.length,amount=Math.min(180,Math.floor(2200/Math.max(1,group.length)));
   for(let k=0;k<amount;k++){const a=rand()*Math.PI*2,b=Math.acos(2*rand()-1),r=Math.pow(rand(),.6)*92;
    cloud.push({x:t.x+Math.sin(b)*Math.cos(a)*r,y:t.y+Math.cos(b)*r,z:t.z+Math.sin(b)*Math.sin(a)*r,r:.65+rand()*1.5,white:rand()<.18});
    if(k)threads.push([start+k,start+Math.floor(rand()*k)]);
   }
   const members=items.filter(a=>a.topic===t.name);
   members.forEach((a,i)=>{const angle=i*2.39996,r=members.length===1?35:25+Math.sqrt(i+1)*14;nodes.push({...a,kind:'asset',x:t.x+Math.cos(angle)*r,y:t.y+Math.sin(angle)*r*.75,z:t.z+Math.sin(i*2.1)*50});edges.push([index,nodes.length-1]);});
  }
  const buckets=new Map();
  nodes.forEach((n,i)=>{if(n.kind!=='asset')return;for(const tag of new Set((n.tags||[]).filter(t=>t!==n.topic))){const bucket=buckets.get(tag)||[];if(bucket.length<12)bucket.push(i);buckets.set(tag,bucket);}});
  const pairs=new Set();
  for(const bucket of buckets.values())for(let i=1;i<bucket.length;i++){const a=bucket[i-1],b=bucket[i],key=a+':'+b;if(!pairs.has(key)&&tagLinks.length<1800){pairs.add(key);tagLinks.push([a,b]);}}
  extent=Math.max(160,...nodes.map(n=>Math.hypot(n.x,n.y)));
  count.textContent=items.length+' 条资产 · '+group.length+' 个主题 · '+(edges.length+tagLinks.length)+' 条连接';
  syncTypes();
  schedule();
 }
 function project(n){
  const cy=Math.cos(ry),sy=Math.sin(ry),cx=Math.cos(rx),sx=Math.sin(rx),x=n.x*cy+n.z*sy,z0=-n.x*sy+n.z*cy,y=n.y*cx-z0*sx,z=n.y*sx+z0*cx,p=850/(850+z);
  const scale=Math.min(w*.38,h*.37)/extent*zoom;
  return{x:w*.52+x*scale*p*(w>760?1.45:1),y:h*.51+y*scale*p,z,p,r:(n.kind==='topic'?4.5:3.4)*p*Math.sqrt(zoom)};
 }
 function schedule(){if(!frame&&visible&&!document.hidden)frame=requestAnimationFrame(draw);}
 const layer=document.createElement('div');layer.className='focus-stars';host.append(layer);
 function focus(current){
  focusNodes=current?[current.center,...current.groups]:[];
  canvas.dataset.neighbors=String(current?.groups.length??0);
  hover=drag=null;
  layer.replaceChildren(...focusNodes.map((item,i)=>{
   const node=i?button('',()=>onSelect(item)):document.createElement('strong');
   const name=document.createElement('span');name.textContent=item.title;node.append(name);
   if(i)node.setAttribute('aria-label','探索 '+item.title);
   return node;
  }));
  syncMotion();
 }
 function drawFocus(palette,ink){
  const n=focusNodes.length-1,cx=w/2,cy=h/2;
  const dx=Math.max(48,Math.min(w*.34,h*.58)),dy=Math.max(36,h*.3);
  ctx.strokeStyle=ctx.fillStyle=ink;ctx.lineWidth=1.5;
  function arrow(x,y,a){
   ctx.beginPath();ctx.moveTo(x,y);
   for(const t of [a+.42,a-.42])ctx.lineTo(x-Math.cos(t)*10,y-Math.sin(t)*10);
   ctx.closePath();ctx.fill();
  }
  focusNodes.forEach((item,i)=>{
   const angle=(i-1)*Math.PI*2/n;
   const x=i?cx+Math.cos(angle)*dx:cx,y=i?cy+Math.sin(angle)*dy:cy;
   if(i){
    const a=Math.atan2(y-cy,x-cx),vx=Math.cos(a),vy=Math.sin(a);
    const x0=cx+vx*22,y0=cy+vy*22,x1=x-vx*15,y1=y-vy*15;
    ctx.beginPath();ctx.moveTo(x0,y0);ctx.lineTo(x1,y1);ctx.stroke();
    if(item.edges.some(e=>e.direction==='in'))arrow(x0,y0,a+Math.PI);
    if(item.edges.some(e=>e.direction==='out'))arrow(x1,y1,a);
   }
   const el=layer.children[i];
   el.style.left=x+'px';el.style.top=y+'px';el.style.setProperty('--star',palette[item.type]);
   el.classList.toggle('dense',i>0&&n>(w<500?4:10));
  });
 }
 function draw(now){
  frame=0;
  const focused=focusNodes.length>0;
  if(!paused&&!focused&&!drag)ry+=Math.min(50,now-last||16)*.000027;last=now;
  const light=document.documentElement.dataset.theme==='light';
  const ink=light?'#243f5a':'#edeed8',accent=light?'#b87526':'#e7db93';
  const palette=light?{Prompt:'#416dab',Skill:'#34818b',Tool:'#6c659c',Agent:'#ac792d','AI App':'#4c8b6c'}:typeColors;
  ctx.clearRect(0,0,w,h);points=nodes.map(project);
  ctx.globalAlpha=focused?.2:1;
  const dust=cloud.map(project);
  ctx.lineWidth=.5;ctx.strokeStyle=light?'#4d76983c':'#d4b59a25';ctx.beginPath();for(const [a,b]of threads){ctx.moveTo(dust[a].x,dust[a].y);ctx.lineTo(dust[b].x,dust[b].y);}ctx.stroke();
  cloud.forEach((n,i)=>{const p=dust[i],r=n.r*p.p*Math.sqrt(zoom);ctx.globalAlpha=Math.max(.2,Math.min(.85,p.p*.7))*(focused?.25:1);
   if(n.r>1.7&&!light){const size=Math.max(8,r*9);ctx.drawImage(glow,p.x-size/2,p.y-size/2,size,size);}
   ctx.fillStyle=light?(n.white?'#668a94':'#6484af'):(n.white?'#e8e5c7':'#f4917a');ctx.beginPath();ctx.arc(p.x,p.y,Math.max(.4,r),0,Math.PI*2);ctx.fill();});ctx.globalAlpha=1;
  if(focused){
   ctx.globalAlpha=.18;
   const direct=new Set(focusNodes.map(item=>item.id));
   nodes.forEach((n,i)=>{
    if(n.kind!=='asset'||direct.has(n.id))return;
    const p=points[i];ctx.fillStyle=palette[n.type];ctx.beginPath();ctx.arc(p.x,p.y,Math.max(2,p.r),0,Math.PI*2);ctx.fill();
   });
   ctx.globalAlpha=1;drawFocus(palette,ink);return;
  }
  ctx.lineWidth=.65;ctx.strokeStyle=light?'#4a6a9273':'#d8c19b38';ctx.beginPath();for(const [a,b] of edges){ctx.moveTo(points[a].x,points[a].y);ctx.lineTo(points[b].x,points[b].y);}ctx.stroke();
  ctx.setLineDash([2,4]);ctx.strokeStyle=light?'#6e7b9366':'#ff93754d';ctx.beginPath();for(const [a,b]of tagLinks){ctx.moveTo(points[a].x,points[a].y);ctx.lineTo(points[b].x,points[b].y);}ctx.stroke();ctx.setLineDash([]);
  const used=[];
  const order=nodes.map((_,i)=>i).sort((a,b)=>points[b].z-points[a].z);
  for(const i of order){
   const n=nodes[i],p=points[i],selected=n.id===s.selectedId,hot=n.id===hover;
   ctx.fillStyle=n.kind==='topic'?ink:n.visibility==='deleted'?accent:(palette[n.type]||palette.Prompt);
   ctx.shadowColor=ctx.fillStyle;ctx.shadowBlur=selected||hot?18:7;ctx.beginPath();ctx.arc(p.x,p.y,Math.max(2,p.r),0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;
   if(selected||hot){ctx.strokeStyle=accent;ctx.beginPath();ctx.arc(p.x,p.y,p.r+5,0,Math.PI*2);ctx.stroke();}
   if(n.kind==='topic'){const tw=n.label.offsetWidth;n.label.style.transform='translate('+Math.round(Math.max(6,Math.min(w-tw-6,p.x+12)))+'px,'+Math.round(Math.max(5,Math.min(h-65,p.y-24)))+'px)';continue;}
   if(zoom<1.25&&items.length>20&&!n.featured&&!selected&&!hot)continue;
   ctx.font=(selected?'bold ':'')+'12px ui-monospace,monospace';const text=n.title.length>26?n.title.slice(0,25)+'…':n.title;
   const bw=ctx.measureText(text).width+12,bh=23,x=Math.max(4,Math.min(w-bw-4,p.x+10)),y=p.y+8;
   if(y+bh>h-70||y<70||(!selected&&!hot&&used.some(b=>x<b.x+b.w&&x+bw>b.x&&Math.abs(y-b.y)<24)))continue;
   used.push({x,y,w:bw});ctx.fillStyle=light?'#fffffff0':'#090a07eb';ctx.fillRect(x,y,bw,bh);ctx.fillStyle=selected?accent:ink;ctx.fillText(text,x+6,y+16);
  }
  host.querySelector('#zoom-value').value=Math.round(zoom*100)+'%';
  if(!paused)schedule();
 }
 function setZoom(v){zoom=Math.max(.4,Math.min(4,v));schedule();}
 const pos=e=>{const r=canvas.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};};
 function hit(p){let best=null,d=24;points.forEach((q,i)=>{if(nodes[i].kind!=='asset')return;const v=Math.hypot(q.x-p.x,q.y-p.y);if(v<d){d=v;best=nodes[i];}});return best;}
 canvas.addEventListener('pointerdown',e=>{if(focusNodes.length)return;canvas.setPointerCapture(e.pointerId);drag=pos(e);moved=false;},{signal});
 canvas.addEventListener('pointermove',e=>{if(focusNodes.length)return;const p=pos(e);if(drag){const dx=p.x-drag.x,dy=p.y-drag.y;if(Math.abs(dx)+Math.abs(dy)>2)moved=true;ry+=dx*.006;rx=Math.max(-1.2,Math.min(1.2,rx+dy*.006));drag=p;}else hover=hit(p)?.id;canvas.style.cursor=hover?'pointer':'grab';schedule();},{signal});
 canvas.addEventListener('pointerup',e=>{if(!focusNodes.length&&!moved){const n=hit(pos(e));if(n)onSelect(n);}drag=null;schedule();},{signal});
 canvas.addEventListener('pointercancel',()=>{drag=null;},{signal});
 canvas.addEventListener('wheel',e=>{if(focusNodes.length)return;e.preventDefault();setZoom(zoom*Math.exp(-Math.max(-400,Math.min(400,e.deltaY))*.001));},{passive:false,signal});
 window.addEventListener('app-theme-change',()=>schedule(),{signal});
 const resize=new ResizeObserver(()=>{const r=canvas.getBoundingClientRect();w=r.width;h=r.height;const d=Math.min(devicePixelRatio||1,2);canvas.width=w*d;canvas.height=h*d;ctx.setTransform(d,0,0,d,0,0);schedule();});resize.observe(canvas);
 const io=new IntersectionObserver(([e])=>{visible=e.isIntersecting;if(visible)schedule();else{cancelAnimationFrame(frame);frame=0;}});io.observe(canvas);
 rebuild();
 return{update(next){const changed=items!==next.assets||topics!==next.themes;items=next.assets;topics=next.themes;s=next.state;if(changed)rebuild();else schedule();},fit(){rx=-.12;ry=.22;setZoom(1);},zoom(f){setZoom(zoom*f);},focus,destroy(){abort.abort();resize.disconnect();io.disconnect();cancelAnimationFrame(frame);labels.replaceChildren();hud.remove();pause.remove();keys.remove();layer.remove();onCameraChange({rx,ry,zoom,paused});}};
}
