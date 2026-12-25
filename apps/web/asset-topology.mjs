// Canvas 3D projection adapted from the user's local knowledge-engine reference.
// Only real assets and configured themes are nodes. Focus is a projection of
// the same sky, leaving its camera and rotation preferences unchanged.
export function mountGraph(canvas,{assets,themes,state,onSelect,onTopic,onType,onCameraChange,onHighlight}){
 const host=canvas.parentElement,ctx=canvas.getContext('2d'),labels=host.querySelector('#graph-labels');
 const abort=new AbortController(),signal=abort.signal,reduced=matchMedia('(prefers-reduced-motion: reduce)');
 let items=assets,topics=themes,s=state,w=0,h=0,frame=0,visible=true,drag=null,moved=false,hover=null,last=0;
 let {rx=-.12,ry=.22,roll=0,zoom=1,paused=reduced.matches}=state.camera;
 let points=[],nodes=[],edges=[],tagLinks=[],extent=180,cloud=[],threads=[],focusNodes=[];
 const glow=document.createElement('canvas');glow.width=64;glow.height=64;
 const gc=glow.getContext('2d'),gr=gc.createRadialGradient(32,32,0,32,32,32);
 gr.addColorStop(0,'rgba(255,197,150,.65)');gr.addColorStop(.15,'rgba(255,123,88,.24)');gr.addColorStop(1,'rgba(255,100,65,0)');
 gc.fillStyle=gr;gc.fillRect(0,0,64,64);
 const hud=document.createElement('div');hud.className='topology-hud';
 const heading=document.createElement('span'),count=document.createElement('button');
 const indexMenu=document.createElement('div');
 indexMenu.id='sky-topic-index';indexMenu.className='topic-index';indexMenu.popover='auto';
 indexMenu.setAttribute('role','group');indexMenu.setAttribute('aria-label','定位主题');
 count.type='button';count.className='topic-index-toggle';count.popoverTargetElement=indexMenu;
 host.append(indexMenu);
 const intro=host.querySelector('.map-intro');
 heading.textContent='ASSET UNIVERSE';hud.append(count);intro.prepend(heading);host.append(hud);
 const legend=document.createElement('div');legend.className='topology-legend';
 const typeColors={Prompt:'#ff9783',Skill:'#76e0ce',Tool:'#91c4ff',Agent:'#ffcf79','AI App':'#cab6ff'};
 const dayColors={Prompt:'#3266ad',Skill:'#08776f',Tool:'#714da8',Agent:'#aa580e','AI App':'#97618b'};
 legend.setAttribute('role','group');legend.setAttribute('aria-label','按资产类型筛选');hud.append(legend);
 function syncTypes(){
  legend.replaceChildren();

  for(const type of ['',...Object.keys(typeColors)]){
   const n=items.filter(a=>a.type===type).length;
   const b=button(type==='AI App'?'App':type||'全部',()=>onType?.(type));
   b.setAttribute('aria-pressed',String((s.query?.type||'')===type));
   b.setAttribute('aria-label',type?'筛选 '+type:'显示全部资产类型');
   if(type){
    b.style.setProperty('--day',dayColors[type]);b.style.setProperty('--night',typeColors[type]);
    b.dataset.type=type;
    const amount=document.createElement('span');amount.textContent=n;b.append(amount);
    b.title=type+' · '+n+' 条资产';
   }
   legend.append(b);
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
  const b=button(item.title,()=>onSelect(item));b.title=item.title;
  b.dataset.star=item.id;b.tabIndex=i?-1:0;
  b.onfocus=()=>{
   keys.querySelector('[tabindex="0"]')?.setAttribute('tabindex','-1');
   b.tabIndex=0;schedule();
  };
  b.onblur=schedule;
  return b;
 }
 function rebuild(){
  const triggers=new Map(items.map((item,i)=>[item.id,starKey(item,i)]));
  keys.replaceChildren(...triggers.values());
  nodes=[];edges=[];tagLinks=[];cloud=[];threads=[];labels.replaceChildren();indexMenu.replaceChildren();
  let seed=42;const rand=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
  // One open spiral in depth. Rotate around the line of sight, not only
  // around the vertical axis: a thin sheet would turn edge-on twice a turn.
  const group=topics.map((t,i)=>{
   const angle=2.4*i-.9,r=topics.length===1?0:Math.sqrt((i+.22)/topics.length)*216;
   return {...t,x:Math.cos(angle)*r,y:Math.sin(angle)*r,z:Math.sin(i*3.7)*58};
  });
  const radius=group.length<4?110:Math.max(54,99-Math.max(0,group.length-6)*3);
  for(const t of group){
   const index=nodes.length;nodes.push({...t,kind:'topic',title:t.name});
   const members=items.filter(a=>a.topic===t.name);
   const pick=()=>{indexMenu.hidePopover();onTopic(t.name);};
   const link=button(t.name,pick);link.dataset.topic=t.id;indexMenu.append(link);
   const b=button('',pick,'topic-label');
   const name=document.createElement('span');name.textContent=t.name;b.append(name);
   const total=document.createElement('small');total.textContent=members.length;
   b.title=t.name;b.dataset.topic=t.id;b.append(total);labels.append(b);nodes[index].label=b;
   // Decorative filaments are atmosphere, not additional asset records or click targets.
   const start=cloud.length,amount=Math.min(280,Math.floor(1950/group.length));
   for(let k=0;k<amount;k++){const a=rand()*Math.PI*2,b=Math.acos(2*rand()-1),r=Math.pow(rand(),.63)*radius;
    cloud.push({x:t.x+Math.sin(b)*Math.cos(a)*r,y:t.y+Math.cos(b)*r,z:t.z+Math.sin(b)*Math.sin(a)*r,r:.65+rand()*1.5,white:rand()<.18});
    if(k){
     // A few long filaments, mostly short connections through the dust.
     const d=cloud[start+k];let match=start,best=Infinity;
     for(let j=0;j<(k%5?5:1);j++){
      const candidate=start+Math.floor(rand()*k),q=cloud[candidate];
      const distance=(q.x-d.x)**2+(q.y-d.y)**2+(q.z-d.z)**2;
      if(distance<best){best=distance;match=candidate;}
     }
     threads.push([start+k,match]);
    }
   }
   if(s.aggregate&&!s.query.topic&&members.length>8)continue;
   members.forEach((a,i)=>{
    const angle=i*2.39996+index*.67,r=radius*Math.sqrt((i+2)/(members.length+5));
    nodes.push({...a,kind:'asset',label:triggers.get(a.id),x:t.x+Math.cos(angle)*r,y:t.y+Math.sin(angle)*r,z:t.z+Math.sin(i*2.1)*35});
    edges.push([index,nodes.length-1]);
   });
  }
  const buckets=new Map();
  nodes.forEach((n,i)=>{if(n.kind!=='asset')return;for(const tag of new Set((n.tags||[]).filter(t=>t!==n.topic))){const bucket=buckets.get(tag)||[];if(bucket.length<12)bucket.push(i);buckets.set(tag,bucket);}});
  const pairs=new Set();
  for(const bucket of buckets.values())for(let i=1;i<bucket.length;i++){const a=bucket[i-1],b=bucket[i],key=a+':'+b;if(!pairs.has(key)&&tagLinks.length<1800){pairs.add(key);tagLinks.push([a,b]);}}
  extent=Math.max(138,...group.map(t=>Math.hypot(t.x,t.y)+radius*.79));
  count.textContent=items.length+' 条资产 · '+group.length+' 个主题';
  count.setAttribute('aria-label',count.textContent+'，打开主题索引');
  hover=null;onLabel=false;measure=true;syncTypes();
  schedule();
 }
 // Compute the camera once per frame. Depth changes gently as the whole
 // sky turns; the horizontal field of view expands on wider screens.
 function camera(focused){
  const cy=Math.cos(ry),sy=Math.sin(ry),cx=Math.cos(rx),sx=Math.sin(rx);
  const cr=Math.cos(roll),sr=Math.sin(roll);
  const top=focused?0:w<768?78:14,bottom=focused?0:w<768?60:48;
  const height=Math.max(80,h-top-bottom),k=(focused?1:zoom)/extent;
  const dx=Math.min(w*.46,height*.86)*k,dy=Math.min(height*.48,w*.61)*k;
  return n=>{
   const u=n.x*cr-n.y*sr,v=n.y*cr+n.x*sr;
   const x=u*cy+n.z*sy,depth=-u*sy+n.z*cy;
   const y=v*cx-depth*sx,z=v*sx+depth*cx,p=1300/(1300+z);
   return {x:w*.52+x*dx*p,y:top+height*.5+y*dy*p,z,p,r:(n.kind==='topic'?5:4)*p*Math.sqrt(zoom)};
  };
 }

 // Share a collision map across both layers. Measure DOM only on layout
 // changes, never between transform writes while the sky is spinning.
 const tools=host.querySelector('.map-tools'),caption=host.querySelector('.map-caption');
 function positionIndex(){
  const r=host.getBoundingClientRect(),top=hud.getBoundingClientRect().top;
  const y=w<768?legend.getBoundingClientRect().bottom+5:top;
  indexMenu.style.top=y+'px';
  indexMenu.style.left=(w<768?r.left+10:hud.getBoundingClientRect().right+8)+'px';
  indexMenu.style.maxHeight=Math.max(0,tools.getBoundingClientRect().top-y-8)+'px';
 }
 indexMenu.addEventListener('beforetoggle',e=>{if(e.newState==='open')positionIndex();});
 let obstacles=[],measure=true;
 function measureLabels(){
  for(const n of nodes)if(n.kind==='topic')n.label.classList.remove('compact');
  if(indexMenu.matches(':popover-open'))positionIndex();
  const bounds=host.getBoundingClientRect();
  obstacles=[intro,hud,tools,caption].map(el=>{
   const r=el.getBoundingClientRect();
   return {x:r.x-bounds.x,y:r.y-bounds.y,w:r.width,h:r.height};
  }).filter(r=>r.w&&r.h);
  for(const n of nodes){
   n.width=n.label.offsetWidth;n.height=n.label.offsetHeight;
   if(n.kind==='topic'){
    const name=n.label.firstChild,total=n.label.lastChild;
    const gap=parseFloat(getComputedStyle(n.label).columnGap);
    n.compactWidth=Math.min(n.width,n.width-total.offsetWidth-gap+name.scrollWidth-name.offsetWidth);
    n.truncated=name.scrollWidth>name.offsetWidth;
   }
  }
  measure=false;
 }
 const directions=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,1],[1,-1],[-1,-1]];
 const topicSteps=[[false,13],[true,13],[true,37],[true,66],[true,98]],assetSteps=[[false,13]];
 function layoutLabels(ink){
  if(measure)measureLabels();
  const used=obstacles.slice(),active=hover||document.activeElement?.dataset.star||s.selectedId;
  const order=nodes.map((n,i)=>({n,i,priority:n.kind==='topic'?0:n.id===active?1:n.featured?2:3}))
   .sort((a,b)=>a.priority-b.priority);
  const overlaps=({x,y,w:width,h:height},rects)=>
   rects.some(r=>x<r.x+r.w+4&&x+width+4>r.x&&y<r.y+r.h+3&&y+height+3>r.y);
  // Place topics before reserving space for asset names. The generous
  // pointer hit radius is deliberately independent of the text layout.
  const dot=p=>({x:p.x-5,y:p.y-5,w:10,h:10});
  const stars=[];
  for(const {i,priority} of order){
   if(!priority)used.push(dot(points[i]));
   else if(priority<3||items.length<=24)stars.push(dot(points[i]));
  }
  let budget=Math.min(85,Math.ceil((w<600?5:18)*zoom**1.6));
  let placingTopics=true;
  for(const {n,i,priority} of order){
   const topic=n.kind==='topic',el=n.label,p=points[i];
   if(placingTopics&&!topic){used.push(...stars);placingTopics=false;}
   let place=null;
   if((priority<2||budget>0)&&(priority<3||items.length<=20||zoom>=1.23)
      &&p.x>0&&p.x<w&&p.y>0&&p.y<h){
    const height=n.height;
    let fallback=null;
    function trySlot({compact,offset,side}){
     const width=compact?n.compactWidth:n.width;
     const [dx,dy]=directions[side];
     const rect={x:Math.round(p.x+dx*offset+(dx-1)*width/2),y:Math.round(p.y+dy*offset+(dy-1)*height/2),w:width,h:height};
     if(rect.x<5||rect.y<4||rect.x+width>w-5||rect.y+height>h-4||overlaps(rect,used))return;
     rect.slot={compact,offset,side};
     // Avoid covering a dot when another nearby slot fits. A dot alone
     // must never force its topic off the sky.
     if(topic&&overlaps(rect,stars))fallback??=rect;
     else place=rect;
    }
    if(n.labelSlot)trySlot(n.labelSlot);
    if(!place){
     for(const [compact,offset] of topic?topicSteps:assetSteps){
      if(!compact&&n.truncated)continue;
      for(let side=0;side<8&&!place;side++)trySlot({compact,offset,side});
      if(place||fallback&&compact)break;
     }
    }
    place??=fallback;
    if(place){n.labelSlot=place.slot;used.push(place);}
   }
   if(topic){
    el.style.visibility=place?'':'hidden';
    el.classList.toggle('compact',!!place&&n.labelSlot.compact);
    if(place&&n.labelSlot.offset>13){
     ctx.strokeStyle=ink;ctx.globalAlpha=.6;ctx.lineWidth=1;
     ctx.beginPath();ctx.moveTo(p.x,p.y);
     ctx.lineTo(Math.max(place.x,Math.min(p.x,place.x+place.w)),Math.max(place.y,Math.min(p.y,place.y+place.h)));
     ctx.stroke();ctx.globalAlpha=1;
    }
   }
   else el.classList.toggle('sky-name',!!place);
   if(place){
    if(!topic)budget--;
    el.style.transform='translate('+place.x+'px,'+place.y+'px)';
   }else el.style.transform='';
  }
 }
 let onLabel=false;
 for(const container of [keys,labels]){
  container.addEventListener('pointerover',e=>{if(e.pointerType==='mouse')onLabel=true;},{signal});
  container.addEventListener('pointerleave',()=>{onLabel=false;schedule();},{signal});
 }
 canvas.addEventListener('pointerleave',()=>{hover=null;schedule();},{signal});
 function schedule(){if(!frame&&visible&&!document.hidden)frame=requestAnimationFrame(draw);}
 const layer=document.createElement('div');layer.className='focus-stars';host.append(layer);
 let highlighted;
 function highlight(id,direction,kind){
  highlighted=id?{id,direction,kind}:null;
  for(const node of layer.children)node.classList.toggle('is-path',!!id&&node.dataset.peer===id);
  schedule();
 }
 layer.onpointerover=e=>onHighlight(e.target.closest('[data-peer]')?.dataset.peer);
 layer.onpointerleave=()=>onHighlight(layer.contains(document.activeElement)?document.activeElement.dataset.peer:undefined);
 layer.onfocusin=e=>onHighlight(e.target.dataset.peer);
 layer.onfocusout=()=>onHighlight();
 function focus(current){
  highlighted=null;
  focusNodes=current?[current.center,...current.groups]:[];
  canvas.dataset.neighbors=String(current?.groups.length??0);
  hover=drag=null;pointers.clear();onLabel=false;measure=true;canvas.style.cursor='';
  layer.replaceChildren(...focusNodes.map((item,i)=>{
   const node=i?button('',()=>onSelect(item)):document.createElement('strong');
   const name=document.createElement('span');name.textContent=item.title;node.append(name);
   if(i){
    node.dataset.peer=item.id;
    node.setAttribute('aria-label','探索 '+item.title);
    node.title=item.title;
   }
   return node;
  }));
  syncMotion();
 }
 function drawFocus(palette,ink){
  const byId=new Map(nodes.map((n,i)=>[n.id,points[i]]));
  const anchor=byId.get(focusNodes[0].id)??{x:w/2,y:h/2};
  const compact=w<540,small=h<270;
  const cx=Math.min(w*.62,Math.max(w*.38,anchor.x)),cy=Math.min(h*.6,Math.max(h*.36,anchor.y));
  const spots=[{x:cx,y:cy}],dense=focusNodes.length>(compact?4:9);
  const mx=Math.min(w*.2,compact?51:106),my=small?32:65;
  // Prefer the neighbor's projected location. Only fan out crowded stars
  // or off-screen neighbors not yet loaded into this page of the panorama.
  function locate(item,i){
   if(!i)return spots[0];
   const point=byId.get(item.id);
   let best,score=-Infinity;
   for(let j=0;j<60;j++){
    const angle=(j+i)*2.4;
    const x=j===0&&point?point.x:w/2+Math.cos(angle)*(w/2-mx)*(1-(j%4)*.15);
    const y=j===0&&point?point.y:h/2+Math.sin(angle)*(h/2-my)*(1-(j%5)*.13);
    if(x<mx||x>w-mx||y<24||y>h-(small?40:58)||(y<67&&x>w-120))continue;
    const distance=Math.min(...spots.map(p=>Math.hypot((x-p.x)/(dense?1:1.6),y-p.y)));
    if(distance>score){best={x,y};score=distance;}
    if(!j&&point&&distance>Math.min(h*.25,115))break;
   }
   const spot=best??{x:mx,y:h/2};
   spots.push(spot);return spot;
  }
  function arrow(x,y,a){
   ctx.beginPath();ctx.moveTo(x,y);
   for(const t of [a+.44,a-.44])ctx.lineTo(x-Math.cos(t)*9,y-Math.sin(t)*9);
   ctx.closePath();ctx.fill();
  }
  ctx.lineWidth=1.35;
  focusNodes.forEach((item,i)=>{
   const {x,y}=locate(item,i);
   if(i){
    const a=Math.atan2(y-cy,x-cx),vx=Math.cos(a),vy=Math.sin(a);
    const x0=cx+vx*19,y0=cy+vy*19,x1=x-vx*13,y1=y-vy*13;
    const midX=(x0+x1)/2-vy*14,midY=(y0+y1)/2+vx*14;
    const chosen=highlighted?.id===item.id;
    ctx.globalAlpha=!highlighted||chosen?1:.2;
    ctx.lineWidth=chosen?2.8:1.5;
    ctx.strokeStyle=ctx.fillStyle=chosen?ink:palette[item.type]||ink;
    const directions=item.edges.filter(e=>!chosen||!highlighted.direction||
      (e.direction===highlighted.direction&&e.kind===highlighted.kind));
    ctx.beginPath();ctx.moveTo(x0,y0);ctx.quadraticCurveTo(midX,midY,x1,y1);ctx.stroke();
    if(directions.some(e=>e.direction==='in'))arrow(x0,y0,Math.atan2(y0-midY,x0-midX));
    if(directions.some(e=>e.direction==='out'))arrow(x1,y1,Math.atan2(y1-midY,x1-midX));
   }
   ctx.globalAlpha=1;
   const el=layer.children[i];
   el.style.left=x+'px';el.style.top=y+'px';el.style.setProperty('--star',palette[item.type]||ink);
   el.classList.toggle('dense',i>0&&dense);
  });
 }
 function draw(now){
  frame=0;
  const focused=focusNodes.length>0;
  if(!paused&&!focused&&!drag&&!hover&&!onLabel)roll+=Math.min(50,now-last||16)*.000048;
  last=now;
  const light=document.documentElement.dataset.theme==='light';
  const ink=light?'#243f5a':'#edeed8',accent=light?'#b87526':'#e7db93';
  const palette=light?dayColors:typeColors;
  const project=camera(focused);
  ctx.clearRect(0,0,w,h);points=nodes.map(project);
  const dust=cloud.map(project);
  if(focused){
   // Pan the constellation itself with the selection rather than lifting
   // the selected asset into an unrelated diagram.
   const a=points[nodes.findIndex(n=>n.id===focusNodes[0].id)];
   if(a){
    const dx=Math.min(w*.62,Math.max(w*.38,a.x))-a.x;
    const dy=Math.min(h*.6,Math.max(h*.36,a.y))-a.y;
    for(const p of [...points,...dust]){p.x+=dx;p.y+=dy;}
   }
  }
  ctx.globalAlpha=focused?.72:1;
  ctx.lineWidth=.5;ctx.strokeStyle=light?'#4d76983c':'#d4b59a25';ctx.beginPath();for(const [a,b]of threads){ctx.moveTo(dust[a].x,dust[a].y);ctx.lineTo(dust[b].x,dust[b].y);}ctx.stroke();
  cloud.forEach((n,i)=>{const p=dust[i],r=n.r*p.p*Math.sqrt(focused?1:zoom)*(w<540?.72:1);ctx.globalAlpha=Math.max(.2,Math.min(.85,p.p*.7))*(focused?.74:1);
   if(n.r>1.7&&!light){const size=Math.max(8,r*9);ctx.drawImage(glow,p.x-size/2,p.y-size/2,size,size);}
   ctx.fillStyle=light?(n.white?'#668a94':'#6484af'):(n.white?'#e8e5c7':'#f4917a');ctx.beginPath();ctx.arc(p.x,p.y,Math.max(.4,r),0,Math.PI*2);ctx.fill();});ctx.globalAlpha=1;
  if(focused){
   ctx.globalAlpha=.45;
   const direct=new Set(focusNodes.map(item=>item.id));
   nodes.forEach((n,i)=>{
    if(direct.has(n.id))return;
    const p=points[i];ctx.fillStyle=palette[n.type]||ink;ctx.beginPath();ctx.arc(p.x,p.y,Math.max(2,p.r),0,Math.PI*2);ctx.fill();
   });
   ctx.globalAlpha=1;drawFocus(palette,ink);return;
  }
  ctx.lineWidth=.85;ctx.strokeStyle=light?'#4a6a9273':'#d8c19b38';ctx.beginPath();for(const [a,b] of edges){ctx.moveTo(points[a].x,points[a].y);ctx.lineTo(points[b].x,points[b].y);}ctx.stroke();
  ctx.setLineDash([2,4]);ctx.strokeStyle=light?'#6e7b9366':'#ff93754d';ctx.beginPath();for(const [a,b]of tagLinks){ctx.moveTo(points[a].x,points[a].y);ctx.lineTo(points[b].x,points[b].y);}ctx.stroke();ctx.setLineDash([]);
  const order=nodes.map((_,i)=>i).sort((a,b)=>points[b].z-points[a].z);
  const hotId=hover||document.activeElement?.dataset.star;
  for(const i of order){
   const n=nodes[i],p=points[i],selected=n.id===s.selectedId,hot=n.id===hotId;
   if(p.x<-20||p.x>w+20||p.y<-20||p.y>h+20)continue;
   ctx.fillStyle=n.kind==='topic'?ink:n.visibility==='deleted'?accent:(palette[n.type]||palette.Prompt);
   ctx.shadowColor=ctx.fillStyle;ctx.shadowBlur=selected||hot?18:6;ctx.beginPath();ctx.arc(p.x,p.y,n.visibility==='deleted'?Math.max(5,p.r):Math.max(2,p.r),0,Math.PI*2);ctx.fill();ctx.shadowBlur=0;
   if(selected||hot){ctx.strokeStyle=accent;ctx.beginPath();ctx.arc(p.x,p.y,p.r+5,0,Math.PI*2);ctx.stroke();}
   if(n.kind==='asset'&&n.visibility!=='deleted'){
    ctx.lineWidth=1.5;ctx.strokeStyle=light?'#ffffff':'#1b2023';ctx.stroke();
    ctx.fillStyle=light?'#fff':'#151b1f';ctx.beginPath();ctx.arc(p.x,p.y,1.3,0,Math.PI*2);ctx.fill();
   }
  }
  layoutLabels(ink);
  host.querySelector('#zoom-value').value=Math.round(zoom*100)+'%';
  if(!paused&&!drag&&!hover&&!onLabel)schedule();
 }
 function setZoom(v){zoom=Math.max(.4,Math.min(4,v));schedule();}
 const pointers=new Map();
 const pos=e=>{const r=canvas.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};};
 const distance=(a,b)=>Math.hypot(a.x-b.x,a.y-b.y);
 const span=()=>Math.max(5,distance(...pointers.values()));
 function hit(p){
  let best=null,d=18;
  points.forEach((q,i)=>{
   const v=distance(q,p);
   if(nodes[i].kind==='asset'&&v<d){d=v;best=nodes[i];}
  });
  return best;
 }
 const inSky=e=>e.target===canvas||e.target.closest('.sky-name,.topic-label');
 host.addEventListener('pointerdown',e=>{
  if(focusNodes.length||!inSky(e)||e.button!==0||pointers.size>=2)return;
  const p=pos(e);pointers.set(e.pointerId,p);
  hover=null;drag=p;moved=pointers.size===2;
  e.target.setPointerCapture(e.pointerId);
 },{signal});
 host.addEventListener('pointermove',e=>{
  if(focusNodes.length)return;
  const lastPoint=pointers.get(e.pointerId);
  if(!lastPoint&&e.target!==canvas)return;
  const p=pos(e);
  if(pointers.size===2&&lastPoint){
   const previous=span();pointers.set(e.pointerId,p);
   setZoom(zoom*span()/previous);return;
  }
  if(lastPoint){
   if(!moved&&distance(p,drag)<4)return;
   moved=true;
   roll+=(p.x-lastPoint.x)*.004;
   ry=Math.max(-.85,Math.min(.85,ry+(p.x-lastPoint.x)*.003));
   rx=Math.max(-.95,Math.min(.95,rx+(p.y-lastPoint.y)*.005));
   pointers.set(e.pointerId,p);
  }else if(!drag&&e.pointerType==='mouse'){
   const id=hit(p)?.id;
   if(hover===id)return;
   hover=id;canvas.style.cursor=id?'pointer':'grab';
  }
  schedule();
 },{signal});
 function release(e){
  if(!pointers.delete(e.pointerId))return;
  if(!pointers.size)drag=null;
  if(!focusNodes.length&&!moved&&e.type==='pointerup'&&e.target===canvas){
   const n=hit(pos(e));if(n)onSelect(n);
  }
  schedule();
 }
 for(const type of ['pointerup','pointercancel','lostpointercapture'])host.addEventListener(type,release,{signal});
 host.addEventListener('click',e=>{
  if(moved&&e.detail&&inSky(e)){e.preventDefault();e.stopPropagation();}
 },{signal,capture:true});
 host.addEventListener('wheel',e=>{
  if(focusNodes.length||!inSky(e))return;
  e.preventDefault();hover=null;
  setZoom(zoom*Math.exp(-Math.max(-400,Math.min(400,e.deltaY*(e.deltaMode?16:1)))*.001));
 },{passive:false,signal});
 window.addEventListener('app-theme-change',()=>schedule(),{signal});
 const resize=new ResizeObserver(()=>{measure=true;const r=canvas.getBoundingClientRect();w=r.width;h=r.height;const d=Math.min(devicePixelRatio||1,2);canvas.width=w*d;canvas.height=h*d;ctx.setTransform(d,0,0,d,0,0);schedule();});resize.observe(canvas);
 const layout=new ResizeObserver(()=>{measure=true;schedule();});
 for(const el of [hud,intro,tools,caption])layout.observe(el);
 const io=new IntersectionObserver(([e])=>{visible=e.isIntersecting;if(visible)schedule();else{cancelAnimationFrame(frame);frame=0;}});io.observe(canvas);
 rebuild();
 return{update(next){const changed=items!==next.assets||topics!==next.themes;items=next.assets;topics=next.themes;s=next.state;if(changed)rebuild();else schedule();},fit(){rx=-.12;ry=.22;roll=0;for(const n of nodes)n.labelSlot=null;setZoom(1);},zoom(f){setZoom(zoom*f);},focus,highlight,snapshot:()=>({rx,ry,roll,zoom,paused}),destroy(){abort.abort();resize.disconnect();layout.disconnect();io.disconnect();cancelAnimationFrame(frame);labels.replaceChildren();hud.remove();indexMenu.remove();heading.remove();pause.remove();keys.remove();layer.remove();onCameraChange({rx,ry,roll,zoom,paused});}};
}
