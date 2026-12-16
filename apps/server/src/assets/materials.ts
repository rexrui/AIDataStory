import type {Db} from '../db.js';
import {matches,href,type Hit} from '../knowledge/search.js';
import {types,isType,uuid,type Material,type MaterialView} from './model.js';

function external(name:unknown,url:unknown,origins?:ReadonlySet<string>){
 if(typeof name!=='string'||!name.trim()||name.length>120||typeof url!=='string'||url.length>2048||
   !/^https?:\/\//i.test(url)||/[\s\\]/.test(url)||!URL.canParse(url))return;
 const u=new URL(url);
 if(u.href.length>2048||u.username||u.password)return;
 if(origins?.has(u.origin)&&/^\/+((api\/v1\/)?assets|workspace)(?:\/|$)/i.test(decodeURIPath(u.pathname)))return;
 return {name:name.trim(),url:u.href};
}
function decodeURIPath(path:string){
 try{return decodeURIComponent(path);}catch{return path;}
}
export const assetKeys=(items:Material[])=>items.flatMap(m=>m.kind==='asset'?['a:'+m.id]:[]);
export async function resolveMaterials(db:Db,viewer:string,id:string,input:unknown,prior:Material[]=[],origins?:ReadonlySet<string>):Promise<Material[]|undefined>{
 // Pre-material clients omit this field. Only an explicit empty list removes visible items.
 if(input===undefined)return prior;
 let items=input;
 if(typeof input==='string')try{items=JSON.parse(input);}catch{return;}
 if(!Array.isArray(items)||items.length>50)return;
 const clean:Material[]=[],seen=new Set<string>();
 for(const item of items){
  if(!item||typeof item!=='object')return;
  const {kind,access='private'}=item;
  if(access!=='private'&&access!=='follow')return;
  if(kind==='asset'&&typeof item.id==='string'&&uuid.test(item.id)&&item.id!==id){
   if(seen.has(item.id))return;
   clean.push({kind,id:item.id,access});seen.add(item.id);
  }else if(kind==='url'){
   const value=external(item.name,item.url,origins);
   if(!value||seen.has(value.url))return;
   clean.push({kind,...value,access});seen.add(value.url);
  }else return;
 }
 const keys=assetKeys(clean);
 const live=new Set((await matches(db,viewer,[...keys,...assetKeys(prior)])).map(h=>h.key));
 if(keys.some(key=>!live.has(key)))return;
 // Don't silently delete an inaccessible reference when the author edits other fields.
 for(const item of prior)if(item.kind==='asset'&&!live.has('a:'+item.id))clean.push(item);
 return clean.length<=50?clean:undefined;
}
// Dynamic labels exist only on the read side. Rebuild the form value from
// authorized IDs, never from the incoming form or unprojected revision.
export function materialViews(items:Material[],hits:Map<string,Hit>,origins?:ReadonlySet<string>){
 const result:MaterialView[]=[];
 for(const item of items){
  const {kind,access}=item;
  if(kind==='asset'){
   const hit=hits.get('a:'+item.id);
   if(hit&&isType(hit.kind))result.push({kind,id:item.id,access,title:hit.title,href:href(hit),type:types[hit.kind]});
  }else if(kind==='url'){
   const value=external(item.name,item.url,origins);
   if(value)result.push({kind,access,...value,title:value.name,href:value.url,type:'外部链接'});
  }
 }
 return result;
}
export const storedItems=(items:MaterialView[])=>items.map(({title,href,type,...item})=>item);
