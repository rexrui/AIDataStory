// A single world-space watercolor field. It does not depend on result count or
// theme colors, so filtering a star out never cuts a hole in the background.
const clamp=n=>Math.min(1,Math.max(0,n));
const mix=(a,b,t)=>a+(b-a)*t;
function ease(lo,hi,v){const t=clamp((v-lo)/(hi-lo));return t*t*(3-2*t);}
function hash(x,y){
 let n=Math.imul(x,374761393)+Math.imul(y,668265263);
 n=Math.imul(n^(n>>>13),1274126177);
 return ((n^(n>>>16))>>>0)/4294967295;
}
function noise(x,y){
 const ix=Math.floor(x),iy=Math.floor(y),tx=ease(0,1,x-ix),ty=ease(0,1,y-iy);
 return mix(mix(hash(ix,iy),hash(ix+1,iy),tx),mix(hash(ix,iy+1),hash(ix+1,iy+1),tx),ty);
}
export function paintNebula(bounds,width=760){
 const height=Math.max(1,Math.round(width*bounds.h/bounds.w)),pixels=new Uint8ClampedArray(width*height*4);
 for(let py=0;py<height;py++)for(let px=0;px<width;px++){
  const u=px/(width-1),v=py/Math.max(1,height-1),y=v*bounds.h/600;
  const drift=noise(u*3.8+7,y*3+2)-.5;
  const flow=y+u*.25+Math.sin(u*5.5+y*3)*.135+drift*.29;
  const folds=noise(u*5.4+3,flow*9+4),detail=noise(u*17+10,flow*24+5);
  const tail=bounds.h<790?ease(.66,.98,v)*.18:0;
  const xEdge=Math.abs(u-.50+Math.sin(v*7)*.06+drift*.075)/(.53-tail);
  const yEdge=Math.abs(v-.51+(u-.5)*.12+drift*.11)/.54;
  const edge=1-ease(.32,1.20,xEdge**2.25+yEdge**2.4+(folds-.5)*.19);
  const fade=edge*ease(0,.065,u)*ease(0,.065,1-u)*ease(0,.075,v)*ease(0,.075,1-v);
  if(fade<=0)continue;
  const vein=(1-Math.abs(Math.sin(flow*17+folds*4)))**5;
  const vapor=noise(u*11+flow*.8,flow*14+16),granulation=noise(u*61+9,y*57+17);
  const density=.19+.24*folds+.13*detail+.038*vein+.24*ease(.23,.81,vapor)+.085*granulation;
  const hue=ease(.12,.95,u+drift*.28),cool=ease(.27,.74,noise(u*4.8+2,flow*3+8));
  const i=(py*width+px)*4;
  pixels[i]=mix(mix(166,109,hue),109,cool*.24);
  pixels[i+1]=mix(mix(151,195,hue),163,cool*.46);
  pixels[i+2]=mix(mix(222,209,hue),229,cool*.55);
  pixels[i+3]=255*fade*density;
 }
 return {width,height,pixels};
}
const cache=new Map();
export function nebulaRaster(bounds){
 const key=[bounds.x,bounds.y,bounds.w,bounds.h].join(':');
 if(cache.has(key))return cache.get(key);
 const raster=paintNebula(bounds,640);
 if(cache.size>=3)cache.delete(cache.keys().next().value);
 cache.set(key,raster);return raster;
}
