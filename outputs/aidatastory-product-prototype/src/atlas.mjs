export const MAX_TOPICS=20;
export const ATLAS_GROUND=Object.freeze({x:-100,y:-15,w:1200,h:557});
const colors=['#7780c4','#489fbd','#6ca895','#be9569','#a879a8'];
const columns=[490,278,716,72,932],stagger=[0,13,-12,3,-7];
const slots=Array.from({length:MAX_TOPICS-5},(_,i)=>({
 slot:i+5,x:columns[i%5],y:626+Math.floor(i/5)*144+stagger[i%5],rx:104,ry:53,color:colors[i%colors.length],custom:true
}));
export function customTopicSlot(index){return slots[index];}
export function atlasBounds(themes){
 const ground=ATLAS_GROUND;
 return {...ground,h:Math.max(ground.h,...themes.filter(t=>t.custom).map(t=>t.y+t.ry+55-ground.y))};
}
export function atlasTopics(themes,assets,{browse=false,topic=''}={}){
 const populated=new Set(assets.map(a=>a.topic));
 return themes.filter(t=>(!topic||t.name===topic)&&(browse||populated.has(t.name)));
}
