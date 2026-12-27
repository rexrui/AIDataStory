import assert from 'node:assert/strict';
export async function auditContrast(page){
 const result=await page.evaluate(()=>{
  const rgb=s=>(s.match(/-?[\d.]+(?:e[+-]?\d+)?/gi)||[]).map((n,i)=>
   s.startsWith('color(srgb ')&&i<3?Number(n)*255:Number(n));
  const composite=(a,b)=>{const alpha=a[3]??1;return [0,1,2].map(i=>a[i]*alpha+b[i]*(1-alpha));};
  const luminance=c=>c.slice(0,3).map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
  const failures=[];
  const elements=[...document.querySelectorAll('#main h1,#main h2,#main h3,#main p,#main span,#main a,#main summary,#main small,#main label,#main button,#main strong,.header .brand-star')];
  for(const el of elements){
   const style=getComputedStyle(el),r=el.getBoundingClientRect();
   if(!el.textContent.trim()||r.width===0||r.height===0||style.visibility==='hidden'||el.disabled||el.children.length)continue;
   const ancestors=[];for(let n=el;n;n=n.parentElement)ancestors.unshift(n);
   let bg=[255,255,255];
   for(const n of ancestors)bg=composite(rgb(getComputedStyle(n).backgroundColor),bg);
   const fg=composite(rgb(style.color),bg),a=luminance(fg),b=luminance(bg),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
   const large=parseFloat(style.fontSize)>=24||(parseFloat(style.fontSize)>=18.66&&parseInt(style.fontWeight)>=700),min=large?3:4.5;
   if(ratio<min-.05)failures.push({text:el.textContent.trim().slice(0,36),selector:el.className,ratio:+ratio.toFixed(2),required:min,fg:style.color,bg:bg.map(Math.round)});
  }
  return failures.sort((a,b)=>a.ratio-b.ratio);
 });
 assert.deepEqual(result,[],JSON.stringify(result.slice(0,16),null,2));
}
