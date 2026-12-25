const active=new WeakMap();
export function motionSpec(kind,reduced){
 if(reduced)return null;
 const [duration,x,y]=kind==='detail'?[260,0,10]:kind==='inspector'?[200,8,0]:[220,0,5];
 return {frames:[{opacity:0,transform:`translate(${x}px,${y}px)`},{opacity:1,transform:'none'}],options:{duration,easing:'cubic-bezier(.2,.72,.24,1)'}};
}
export function reveal(element,kind){
 if(!element||element.hidden||!element.animate)return;
 active.get(element)?.cancel();
 const spec=motionSpec(kind,matchMedia('(prefers-reduced-motion: reduce)').matches);
 if(spec)active.set(element,element.animate(spec.frames,spec.options));
}
