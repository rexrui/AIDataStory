/* Real-time star geometry. No image texture or image displacement. */
(() => {
'use strict';
const hero=document.querySelector('.hero'),canvas=document.querySelector('#stars'),ctx=canvas.getContext('2d',{alpha:false});
if (!ctx) return;
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let onScreen=true,w=1,h=1,dpr=1,time=0,last=0,raf=0;
let seed=17;const random=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
const normal=()=>Math.sqrt(-2*Math.log(Math.max(.00001,random())))*Math.cos(6.283185*random());
const pointer={x:-2000,y:-2000,active:false,tiltX:0,tiltY:0};
// A continuous open spiral: luminous center, lower loop, extended upper tail.
const curves=[
[[.53,.60],[.60,.68],[.68,.57],[.60,.51]],
[[.60,.51],[.45,.40],[.37,.65],[.51,.75]],
[[.51,.75],[.72,.92],[.83,.65],[.72,.46]],
[[.72,.46],[.59,.27],[.38,.36],[.33,.55]],
[[.33,.55],[.28,.80],[.18,.51],[.30,.29]],
[[.30,.29],[.39,.12],[.57,.03],[.73,.08]]
];
const path=[];let distance=0,prev;
for(const c of curves)for(let i=0;i<160;i++){const t=i/160,u=1-t;const x=u*u*u*c[0][0]+3*u*u*t*c[1][0]+3*u*t*t*c[2][0]+t*t*t*c[3][0],y=u*u*u*c[0][1]+3*u*u*t*c[1][1]+3*u*t*t*c[2][1]+t*t*t*c[3][1];if(prev)distance+=Math.hypot(x-prev.x,y-prev.y);const q={x,y,d:distance};path.push(q);prev=q;}
const samples=[];let index=0;for(let i=0;i<3000;i++){const d=i/2999*distance;while(index<path.length-2&&path[index+1].d<d)index++;const a=path[index],b=path[index+1],f=(d-a.d)/(b.d-a.d||1);samples.push({x:a.x+(b.x-a.x)*f,y:a.y+(b.y-a.y)*f,tx:(b.x-a.x)/(b.d-a.d||1),ty:(b.y-a.y)/(b.d-a.d||1)});}
const colors=['184,222,255','106,177,233','245,248,255','255,175,112'];
const sprites=colors.map(color=>{const c=document.createElement('canvas');c.width=c.height=64;const g=c.getContext('2d'),r=g.createRadialGradient(32,32,0,32,32,32);r.addColorStop(0,'rgba(255,255,255,1)');r.addColorStop(.08,`rgba(${color},1)`);r.addColorStop(.19,`rgba(${color},.68)`);r.addColorStop(.4,`rgba(${color},.14)`);r.addColorStop(1,`rgba(${color},0)`);g.fillStyle=r;g.fillRect(0,0,64,64);return c;});
const stars=Array.from({length:6000},(_,i)=>({u:random(),off:normal()*(i%3===0?.011:.0035)+(i%2?.007:-.007),z:normal()*.016,r:random()<.055?2+random()*2.8:.25+random()*.85,color:random()<.15?3:Math.floor(random()*3),phase:random()*6.28,speed:.0009+random()*.0009,dx:0,dy:0,vx:0,vy:0}));
const field=Array.from({length:250},()=>({x:random(),y:random(),r:.3+random()*.7,phase:random()*6.28}));
const core=Array.from({length:130},()=>{const angle=random()*Math.PI*2,r=Math.pow(random(),2)*.038;return{x:Math.cos(angle)*r,y:Math.sin(angle)*r,r:.5+random()*2.4,phase:random()*6.28};});
// Measure the copy only on resize; keep the bright core above the text on narrow screens.
let mobileCenter=0;
function resize(){w=hero.clientWidth;h=hero.clientHeight;
mobileCenter=Math.max(76,Math.min(h*.32,hero.querySelector('.hero-copy').offsetTop-84));
dpr=Math.min(devicePixelRatio||1,1.75);canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);draw(0);}
// Shared camera terms are computed once per frame, not once per star.
let viewSize=1,viewX=0,viewY=0,rotationCos=1,rotationSin=0;
const projected={x:0,y:0};
function prepareView(){viewSize=w<=900?Math.min(h*.82,w*1.75):Math.min(h*1.38,w*.92);viewX=w<=900?w*.62:w*.78;viewY=w<=900?mobileCenter:h*.56;const angle=Math.sin(time*.075)*.035+time*.008;rotationCos=Math.cos(angle);rotationSin=Math.sin(angle);}
function project(x,y,z){x-=.53;y-=.60;const rx=x*rotationCos-y*rotationSin,ry=x*rotationSin+y*rotationCos,scale=viewSize*(1+z*.7);projected.x=viewX+(rx+z*pointer.tiltX)*scale;projected.y=viewY+(ry+z*pointer.tiltY)*scale;return projected;}
function sprite(x,y,r,color,alpha){ctx.globalAlpha=Math.min(1,Math.max(0,alpha));ctx.drawImage(sprites[color],x-r*5,y-r*5,r*10,r*10);}
function draw(dt){ctx.globalCompositeOperation='source-over';ctx.globalAlpha=1;ctx.fillStyle='#050a0e';ctx.fillRect(0,0,w,h);ctx.globalCompositeOperation='lighter';
const ease=1-Math.exp(-dt*3);const tx=pointer.active?(pointer.x/w-.5)*1.8:0,ty=pointer.active?(pointer.y/h-.5)*1.8:0;pointer.tiltX+=(tx-pointer.tiltX)*ease;pointer.tiltY+=(ty-pointer.tiltY)*ease;
prepareView();
for(const p of field)sprite(p.x*w+pointer.tiltX*4,p.y*h+pointer.tiltY*4,p.r,0,.22+.13*Math.sin(time*.6+p.phase));
const center=project(.53,.60,0);sprite(center.x,center.y,w<700?16:23,2,.36);
const limit=w<700?3400:6000,range=w<700?95:145,step=Math.min(dt*60,2),friction=Math.pow(.89,step);
for(let i=0;i<limit;i++){const p=stars[i],u=(p.u+time*p.speed)%1,sampleIndex=u*2999,base=Math.floor(sampleIndex),blend=sampleIndex-base,a=samples[base],b=samples[Math.min(base+1,2999)];
// Interpolate subpixel positions and tangents; nearest-sample lookup visibly stutters.
const qx=a.x+(b.x-a.x)*blend,qy=a.y+(b.y-a.y)*blend,qtx=a.tx+(b.tx-a.tx)*blend,qty=a.ty+(b.ty-a.ty)*blend;const wave=Math.sin(time*.5+p.phase)*.0012;const pos=project(qx-qty*(p.off+wave),qy+qtx*(p.off+wave),p.z);const mx=pos.x+p.dx-pointer.x,my=pos.y+p.dy-pointer.y,dist=Math.hypot(mx,my),influence=pointer.active?Math.max(0,1-dist/range):0;
if(step){const force=influence*influence*1.9;p.vx+=(mx/(dist||1)*force-p.dx*.012)*step;p.vy+=(my/(dist||1)*force-p.dy*.012)*step;p.vx*=friction;p.vy*=friction;p.dx+=p.vx*step;p.dy+=p.vy*step;}
const fade=Math.min(1,u*45,(1-u)*45),twinkle=.75+.25*Math.sin(time*(.65+p.speed*200)+p.phase);const r=p.r*(w<700?.8:1)*(1+influence*.8);sprite(pos.x+p.dx,pos.y+p.dy,r,p.color,fade*twinkle*(.65+influence*.6));
if(p.r>4.2){ctx.globalAlpha=.13*fade;ctx.strokeStyle='#daefff';ctx.lineWidth=.6;ctx.beginPath();ctx.moveTo(pos.x+p.dx-r*5,pos.y+p.dy);ctx.lineTo(pos.x+p.dx+r*5,pos.y+p.dy);ctx.moveTo(pos.x+p.dx,pos.y+p.dy-r*7);ctx.lineTo(pos.x+p.dx,pos.y+p.dy+r*7);ctx.stroke();}}
for(const p of core){const a=time*.045,x=p.x*Math.cos(a)-p.y*Math.sin(a),y=p.x*Math.sin(a)+p.y*Math.cos(a),q=project(.53+x,.60+y,0);sprite(q.x,q.y,p.r,2,.6+.2*Math.sin(time+p.phase));}ctx.globalAlpha=1;ctx.globalCompositeOperation='source-over';}
  function frame(now) {
    const dt = last ? Math.min((now-last)/1000, .04) : .016;
    last = now;
    time += dt;
    draw(dt);
    raf = requestAnimationFrame(frame);
  }
  function updateMotion() {
    if (reduced.matches || !onScreen || document.hidden) {
      cancelAnimationFrame(raf);
      raf = last = 0;
    } else if (!raf) {
      raf = requestAnimationFrame(frame);
    }
  }
  hero.addEventListener('pointermove', e => {
    if (reduced.matches) return;
    const r = hero.getBoundingClientRect();
    pointer.x = e.clientX-r.left;
    pointer.y = e.clientY-r.top;
    pointer.active = !e.target.closest('button,a');
  });
  hero.addEventListener('pointerleave', () => { pointer.active = false; });
  hero.addEventListener('pointerup', e => { if (e.pointerType==='touch') pointer.active = false; });
  reduced.addEventListener('change', updateMotion);
  new IntersectionObserver(entries => {
    onScreen = entries[0].isIntersecting;
    updateMotion();
  }).observe(hero);
  document.addEventListener('visibilitychange', updateMotion);
  window.addEventListener('resize', resize);
  resize();
  canvas.dataset.painted = '';
  updateMotion();
})();
