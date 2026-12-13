import {links} from './data.mjs';
import {ATLAS_GROUND} from './atlas.mjs';
import {nebulaRaster} from './nebula.mjs';
import {worldToScreen,zoomAt,fitCamera,interpolateCamera} from './geometry.mjs?v=semantic-zoom-1';
export function visibleAssetLabels(items,selectedId,hoveredId){
 return [...new Set([selectedId,hoveredId])].filter(Boolean).map(id=>items.find(a=>a.id===id)).filter(Boolean);
}
export function layoutAssetNames(stars,{ratio,width,height,measure,skip=new Set(),reserved=[]}){
 if(ratio<1.2)return [];
 const names=[],occupied=[...reserved],limit=ratio<1.65?12:ratio<2.4?26:52;
 const candidates=[...stars.filter(a=>a.featured),...(ratio>=1.65?stars.filter(a=>!a.featured):[])];
 const collides=(a,b)=>a.x<b.x+b.w+5&&a.x+a.w+5>b.x&&a.y<b.y+b.h+4&&a.y+a.h+4>b.y;
 for(const a of candidates){
  if(names.length===limit)break;
  if(skip.has(a.id)||a.x<0||a.x>width||a.y<0||a.y>height)continue;
  const w=Math.min(170,Math.ceil(measure(a))+12),h=20;
  const box=[a.x+10,a.x-10-w].map(x=>({x,y:a.y-h/2,w,h})).find(b=>
   b.x>=5&&b.x+b.w<=width-5&&b.y>=5&&b.y+b.h<=height-5&&!occupied.some(other=>collides(b,other)));
  if(box){occupied.push(box);names.push({...box,asset:a});}
 }
 return names;
}
export function mountGraph(canvas,{assets,themes,state,onSelect,onCameraChange,onTopic,bounds=ATLAS_GROUND,overview=assets.length===300}) {
 const ctx=canvas.getContext('2d'); if(!ctx)throw new Error('Canvas unavailable');
 const host=canvas.parentElement,labelHost=host.querySelector('#graph-labels'),abort=new AbortController(),signal=abort.signal;
 let items=assets,topics=themes,s=state,c={...state.camera},w=0,h=0,frame=0,visible=true,initialized=false,hover=null,commitFrame=0,wheelCommit=0;
 const topicCenters=new Map();
 function rebuildTopics(){
  topicCenters.clear();
  for(const a of items){
   const p=topicCenters.get(a.topic)??{x:0,minY:Infinity,count:0};
   p.x+=a.x;p.minY=Math.min(p.minY,a.y);p.count++;topicCenters.set(a.topic,p);
  }
 }
 rebuildTopics();
 const pointers=new Map(); let start=null,pinch=null,moved=false,flight=null;
 const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
 const xy=e=>{const r=canvas.getBoundingClientRect();return{x:e.clientX-r.left,y:e.clientY-r.top};};
 const schedule=()=>{if(!frame&&visible)frame=requestAnimationFrame(draw);};
 const position=a=>worldToScreen(a,c);
 const labelNodes=new Map();
 const zoomOutput=host.querySelector('#zoom-value'),widths=new Map();
 let nebulaLayer=null,nebulaKey='';
 function getNebula(){
  const key=[bounds.x,bounds.y,bounds.w,bounds.h].join(':');
  if(nebulaKey===key)return nebulaLayer;
  const layer=document.createElement('canvas');
  const {width,height,pixels}=nebulaRaster(bounds);
  layer.width=width;layer.height=height;
  const paint=layer.getContext('2d'),image=paint.createImageData(width,height);
  image.data.set(pixels);paint.putImageData(image,0,0);
  nebulaKey=key;nebulaLayer=layer;return layer;
 }
 function commitCamera(){commitFrame=0;onCameraChange(c);}
 function cancelWheelCommit(){clearTimeout(wheelCommit);wheelCommit=0;}
 function setCamera(n){cancelWheelCommit();flight=null;c={...n,fitted:true};if(!commitFrame)commitFrame=requestAnimationFrame(commitCamera);schedule();}
 function flyTo(n,duration=200){
  if(reducedMotion.matches||!visible){setCamera(n);return;}
  if(n.x===c.x&&n.y===c.y&&n.scale===c.scale){if(flight)setCamera(n);return;}
  cancelWheelCommit();
  flight={from:c,to:{...n,fitted:true},start:performance.now(),duration};schedule();
 }
 function overviewScale(){return Math.min(w/bounds.w,h/bounds.h);}
 function fit(animate=true){
  let next;
  if(overview){
   const scale=overviewScale();
   next={scale,x:(w-bounds.w*scale)/2-bounds.x*scale,y:(h-bounds.h*scale)/2-bounds.y*scale};
  }else{
   const extents=topics.filter(t=>t.custom).flatMap(t=>[{x:t.x-t.rx,y:t.y-t.ry},{x:t.x+t.rx,y:t.y+t.ry}]);
   next=fitCamera([...items,...extents],w,h);
  }
  if(animate)flyTo(next,280);else setCamera(next);
 }
 function hit(p){let found=null,min=15;for(const a of items){const q=position(a),d=Math.hypot(q.x-p.x,q.y-p.y);if(d<min){min=d;found=a;}}return found;}
 function labels(screenItems){
  const keys=new Set(),compact=w<620,reserved=[],hostRect=host.getBoundingClientRect();
  for(const el of [host.querySelector('.map-intro'),host.querySelector('.map-tools'),host.querySelector('.map-caption'),document.querySelector('#inspector')]){
   if(!el||el.hidden)continue;
   const r=el.getBoundingClientRect();if(!r.width||!r.height)continue;
   reserved.push({x:r.left-hostRect.left-8,y:r.top-hostRect.top-8,w:r.width+16,h:r.height+16});
  }
  function place(key,cls,text,x,y,click,color,count){
   keys.add(key);let b=labelNodes.get(key);
   if(!b){b=document.createElement(click?'button':'span');if(click){b.type='button';b.onclick=click;}else b.setAttribute('aria-hidden','true');labelHost.append(b);labelNodes.set(key,b);}
   b.className=cls;b.style.left=x+'px';b.style.top=y+'px';b.style.setProperty('--theme',color);
   if(b.dataset.text!==text+count){
    b.textContent=click?'':text;b.dataset.text=text+count;
    if(click){
     const name=document.createElement('span'),small=document.createElement('small');
     name.textContent=text;small.textContent=count;b.append(name,small);
    }
   }
   if(click){
    b.setAttribute('aria-label','筛选主题：'+text+'，'+count+' 个资产');
    b.setAttribute('aria-pressed',String(s.query?.topic===text));
    b.title=text+' · '+count+' 个资产';
   }
  }
  const current=visibleAssetLabels(items,s.selectedId,hover),screenById=new Map(screenItems.map(a=>[a.id,a]));
  current.forEach((a,i)=>{
   const p=screenById.get(a.id);if(!p||p.x<0||p.x>w||p.y<0||p.y>h) return;
   const x=Math.max(94,Math.min(w-94,p.x)),offset=i===1?25:0;
   const y=Math.max(30,Math.min(h-23,p.y-25-offset));
   place('asset:'+a.id,'node-label '+(a.id===s.selectedId?'selected':'hovered'),a.title,x,y,null,a.color,'');
   reserved.push({x:x-110,y:y-16,w:220,h:32});
  });
  for(const t of topics){
   const members=topicCenters.get(t.name);
   const p=position(t.custom||!members?{x:t.x,y:t.y-(t.ry??40)*.85}:{x:members.x/members.count,y:members.minY-13/c.scale});
   if(p.x<20||p.x>w-20||p.y<14||p.y>h-44)continue;
   const labelWidth=Math.min(compact?112:160,t.name.length*(compact?12:15)+(compact?21:37));
   const overlaps=(a,b)=>a.x<b.x+b.w&&a.x+a.w>b.x&&a.y<b.y+b.h&&a.y+a.h>b.y;
   const n=compact?14:17;
   const options=[[0,-9],[0,-42],[-labelWidth*.65,-16],[labelWidth*.65,-16],[0,35]];
   const fit=options.map(([dx,dy])=>({x:p.x+dx-labelWidth/2,y:p.y+dy-n,w:labelWidth,h:n*2})).find(box=>
    box.x>=5&&box.x+box.w<=w-5&&box.y>=5&&box.y+box.h<=h-5&&
    !reserved.some(b=>overlaps(box,b))&&!screenItems.some(a=>a.x>box.x-5&&a.x<box.x+box.w+5&&a.y>box.y-5&&a.y<box.y+box.h+5));
   if(!fit)continue;
   place('topic:'+t.name,'topic-label'+(t.custom?' topic-label-custom':''),t.name,fit.x+fit.w/2,fit.y+n,()=>onTopic(t.name),t.color,String(members?.count??0));
   reserved.push(fit);
  }
  const ratio=c.scale/overviewScale();
  if(ratio>=1.2){
   ctx.font='12px system-ui, sans-serif';
   const names=layoutAssetNames(screenItems,{
    ratio,width:w,height:h,reserved,skip:new Set(current.map(a=>a.id)),
    measure:a=>{if(!widths.has(a.title))widths.set(a.title,ctx.measureText(a.title).width);return widths.get(a.title);}
   });
   for(const {asset,x,y,w:width} of names){
    const key='name:'+asset.id;
    place(key,'asset-name'+(asset.featured?' landmark':''),asset.title,x,y,null,'','');
    labelNodes.get(key).style.width=width+'px';
   }
  }
  for(const [key,el] of labelNodes)if(!keys.has(key)){el.remove();labelNodes.delete(key);}
 }
 function draw(time){frame=0;if(!visible||!w||!h)return;
  if(flight){
   const progress=(time-flight.start)/flight.duration;
   c=interpolateCamera(flight.from,flight.to,progress);
   if(progress>=1){flight=null;onCameraChange(c);}else schedule();
  }
  const percent=`${Math.round(c.scale/overviewScale()*100)}%`;
  if(zoomOutput&&zoomOutput.textContent!==percent)zoomOutput.textContent=percent;
  ctx.clearRect(0,0,w,h);
  const screenItems=items.map(a=>({asset:a,id:a.id,title:a.title,featured:a.featured,color:a.color,...position(a)}));
  if(topics.length||items.length){
   const p=position(bounds);ctx.drawImage(getNebula(),p.x,p.y,bounds.w*c.scale,bounds.h*c.scale);
  }
  if(s.selectedId){for(const [aId,bId] of links){if(aId!==s.selectedId&&bId!==s.selectedId)continue;const a=items.find(x=>x.id===aId),b=items.find(x=>x.id===bId);if(!a||!b)continue;const p=position(a),q=position(b);ctx.strokeStyle='#389bd77a';ctx.lineWidth=1.2;ctx.beginPath();ctx.moveTo(p.x,p.y);ctx.bezierCurveTo(p.x+90,p.y-65,q.x-90,q.y-65,q.x,q.y);ctx.stroke();}}
  for(const a of screenItems){const p=a;if(p.x<-20||p.x>w+20||p.y<-20||p.y>h+20)continue;const selected=a.id===s.selectedId,hot=a.id===hover;
   const deleted=a.asset.visibility==='deleted';
   const accent=selected||hot||a.featured||deleted,r=selected?8:hot?7:deleted?Math.max(3,5*Math.min(1,c.scale)):a.featured?Math.max(2.5,5*Math.min(1,c.scale)):Math.max(.65,1.3*Math.min(1,c.scale));
   ctx.fillStyle=deleted?'#a64f2b':selected?'#0759ac':'#25384e';
   if(!deleted&&!selected&&a.asset.mine&&a.asset.visibility!=='public')ctx.fillStyle='#704296';
   ctx.globalAlpha=accent?1:.55;ctx.beginPath();
   if(accent){ctx.moveTo(p.x,p.y-r);ctx.quadraticCurveTo(p.x+r*.2,p.y-r*.2,p.x+r,p.y);ctx.quadraticCurveTo(p.x+r*.2,p.y+r*.2,p.x,p.y+r);ctx.quadraticCurveTo(p.x-r*.2,p.y+r*.2,p.x-r,p.y);ctx.quadraticCurveTo(p.x-r*.2,p.y-r*.2,p.x,p.y-r);}
   else ctx.arc(p.x,p.y,r,0,Math.PI*2);
   ctx.fill();ctx.globalAlpha=1;
   if(!deleted&&(selected||hot)){ctx.beginPath();ctx.arc(p.x,p.y,r+5,0,Math.PI*2);ctx.strokeStyle=selected?'#0969c3':'#6686a5';ctx.lineWidth=1;ctx.stroke();}
  }
  labels(screenItems);
 }
 let pendingFocus=null;
 const observer=new ResizeObserver(entries=>{const r=entries[0].contentRect;if(!r.width||!r.height)return;
  const oldW=w,oldH=h,wasOverview=initialized&&overview&&Math.abs((flight?.to??c).scale-overviewScale())<.001;
  w=r.width;h=r.height;const dpr=Math.min(devicePixelRatio||1,2);canvas.width=w*dpr;canvas.height=h*dpr;ctx.setTransform(dpr,0,0,dpr,0,0);
  if(!initialized){initialized=true;if(!c.fitted)fit(false);else schedule();}
  else if(wasOverview)fit(false);
  else if(oldW!==w||oldH!==h)setCamera({...c,x:c.x+(w-oldW)/2,y:c.y+(h-oldH)/2});
  else schedule();
  if(pendingFocus){const id=pendingFocus;pendingFocus=null;focus(id);}
 });observer.observe(host);
 canvas.addEventListener('wheel',e=>{e.preventDefault();
  const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?h:1);
  const next=zoomAt(c,xy(e),Math.exp(Math.max(-.5,Math.min(.5,-delta*.0016))));
  if(next.scale===c.scale)return;
  flight=null;c={...next,fitted:true};
  if(commitFrame){cancelAnimationFrame(commitFrame);commitFrame=0;}
  // Repaint at the next frame, but only persist once the wheel gesture settles.
  cancelWheelCommit();
  wheelCommit=setTimeout(()=>{wheelCommit=0;onCameraChange(c);},120);
  schedule();
 },{passive:false,signal});
 canvas.addEventListener('pointerleave',()=>{hover=null;schedule();},{signal});
 canvas.addEventListener('pointerdown',e=>{if(flight)setCamera(c);canvas.setPointerCapture(e.pointerId);pointers.set(e.pointerId,xy(e));start={p:xy(e),c:{...c}};moved=false;if(pointers.size===2){const [a,b]=[...pointers.values()];pinch={distance:Math.hypot(a.x-b.x,a.y-b.y),center:{x:(a.x+b.x)/2,y:(a.y+b.y)/2},c:{...c}};}},{signal});
 canvas.addEventListener('pointermove',e=>{const p=xy(e);if(!pointers.has(e.pointerId)){const a=hit(p),id=a?.id||null;if(id!==hover){hover=id;canvas.style.cursor=id?'pointer':'grab';schedule();}return;}
  pointers.set(e.pointerId,p);if(pointers.size===2&&pinch){const [a,b]=[...pointers.values()],center={x:(a.x+b.x)/2,y:(a.y+b.y)/2};const z=zoomAt(pinch.c,pinch.center,Math.hypot(a.x-b.x,a.y-b.y)/Math.max(1,pinch.distance));setCamera({...z,x:z.x+center.x-pinch.center.x,y:z.y+center.y-pinch.center.y});moved=true;}
  else if(start){const dx=p.x-start.p.x,dy=p.y-start.p.y;if(Math.hypot(dx,dy)>4)moved=true;setCamera({...start.c,x:start.c.x+dx,y:start.c.y+dy});}
 },{signal});
 const end=e=>{const wasPinch=!!pinch,p=xy(e);pointers.delete(e.pointerId);if(!moved&&!wasPinch){const a=hit(p);if(a)onSelect(a.id);}pinch=null;start=null;if(pointers.size){const a=[...pointers.values()][0];start={p:a,c:{...c}};moved=true;}};
 canvas.addEventListener('pointerup',end,{signal});canvas.addEventListener('pointercancel',()=>{pointers.clear();start=null;pinch=null;moved=true;},{signal});
 const io=new IntersectionObserver(([e])=>{visible=e.isIntersecting;if(visible)schedule();else if(frame){cancelAnimationFrame(frame);frame=0;}});io.observe(canvas);
 function focus(id){
  if(!w||!h){pendingFocus=id;return;}
  const a=items.find(x=>x.id===id);if(!a)return;
  const scale=Math.min(4,Math.max(c.scale,overviewScale()*1.68));
  flyTo({scale,x:w*.4-a.x*scale,y:h*.48-a.y*scale},260);
 }
 return {update(next){if(items!==next.assets){items=next.assets;rebuildTopics();}topics=next.themes;s=next.state;bounds=next.bounds??ATLAS_GROUND;overview=next.overview??items.length===300;if(!flight&&!wheelCommit)c={...s.camera};schedule();},fit,zoom(f){flyTo(zoomAt(flight?.to??c,{x:w/2,y:h/2},f),120);},focus,destroy(){if(commitFrame||wheelCommit||flight)onCameraChange({...c,fitted:true});if(commitFrame)cancelAnimationFrame(commitFrame);cancelWheelCommit();abort.abort();observer.disconnect();io.disconnect();cancelAnimationFrame(frame);labelHost.replaceChildren();}};
}
