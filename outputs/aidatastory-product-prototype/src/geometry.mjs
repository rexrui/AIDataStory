export const worldToScreen=(p,c)=>({x:p.x*c.scale+c.x,y:p.y*c.scale+c.y});
export const screenToWorld=(p,c)=>({x:(p.x-c.x)/c.scale,y:(p.y-c.y)/c.scale});
export function interpolateCamera(from,to,progress){
 if(progress>=1)return to;
 const t=1-(1-Math.max(0,progress))**3;
 return {x:from.x+(to.x-from.x)*t,y:from.y+(to.y-from.y)*t,scale:from.scale+(to.scale-from.scale)*t};
}
export function zoomAt(c,p,factor) {const w=screenToWorld(p,c),scale=Math.max(.2,Math.min(4,c.scale*factor));return {x:p.x-w.x*scale,y:p.y-w.y*scale,scale};}
export function fitCamera(items,w,h){if(!items.length)return {x:0,y:0,scale:1};const xs=items.map(a=>a.x),ys=items.map(a=>a.y),minX=Math.min(...xs),maxX=Math.max(...xs),minY=Math.min(...ys),maxY=Math.max(...ys);const scale=Math.max(.2,Math.min(2.5,w/(maxX-minX+260),h/(maxY-minY+220)))*.92;return {scale,x:w/2-(maxX+minX)/2*scale,y:h/2-(maxY+minY)/2*scale};}
