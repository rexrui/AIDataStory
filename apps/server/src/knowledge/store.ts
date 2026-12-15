import {randomUUID} from 'node:crypto';
import type {Db} from '../db.js';
import {uuid,field,type Form} from '../assets/model.js';
import {decodeHTML} from 'entities';
import {cleanRich,richText,escapeText} from '../assets/rich-content.js';
import {visible,type Hit} from './search.js';

export type Entry={id:string;parent:string|null;kind:'book'|'folder'|'note';title:string;version:number;stamp:string};
export type Edge={src:string;dst:string;kind:'ref'|'depends'|'calls'|'inline'|'contains';shared:boolean;mine:boolean};
export type Pin={parent:string;id:string;kind:string;title:string};
export const labels={contains:'包含',ref:'引用',depends:'依赖',calls:'调用',inline:'正文引用'};
export const url=(key:string)=>key.startsWith('a:')?'/knowledge/asset/'+key.slice(2):'/knowledge/'+key.slice(2);
export const fail=(statusCode:number,message:string):never=>{throw Object.assign(Error(message),{statusCode,knowledge:true});};
const missing=()=>fail(404,'内容不存在或已不可访问。');
const conflict=()=>fail(409,'内容已变化，请返回并保留修改后刷新。');
export async function tree(db:Db,owner:string){
 return (await db.query<Entry>(`SELECT id,parent,kind,title,version,to_char(updated_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI:SS') stamp
 FROM knowledge_nodes WHERE owner_id=$1 ORDER BY kind,title,id`,[owner])).rows;
}
export async function pins(db:Db,owner:string){
 return (await db.query<Pin>(`SELECT p.parent,a.id,a.type kind,coalesce(nullif(r.content->>'title',''),'未命名资产') title ${visible('JOIN knowledge_pins p ON p.owner_id=$1 AND p.asset_id=a.id')} ORDER BY title`,[owner])).rows;
}
export async function target(db:Db,owner:string,key:string){
 const id=key.slice(2);
 if(!uuid.test(id))return;
 if(key.startsWith('n:'))return (await db.query<Hit>("SELECT 'n:'||id AS key,title,kind,true AS mine,false AS published FROM knowledge_nodes WHERE id=$2 AND owner_id=$1 AND kind='note'",[owner,id])).rows[0];
 if(key.startsWith('a:'))return (await db.query<Hit>(`SELECT 'a:'||a.id AS key,coalesce(nullif(r.content->>'title',''),'未命名资产') title,a.type kind,
 a.owner_id=$1 AS mine,(r.id=a.published_revision_id AND a.hidden_at IS NULL) IS TRUE published ${visible()} AND a.id=$2`,[owner,id])).rows[0];
}
export function lineage(items:Entry[],id?:string|null){
 const out:Entry[]=[];
 while(id){
  const row=items.find(n=>n.id===id);
  if(!row||out.includes(row))return conflict();
  out.unshift(row);id=row.parent;
 }
 return out;
}
const refPattern=/\[\[([^\[\]\n]{1,120})\]\]/g;
export const anchor=/<a href="\/knowledge\/(asset\/)?([0-9a-f-]{36})"[^>]*>[\s\S]*?<\/a>/g;
// The author's document contains stable destinations, never a copy of another
// author's title. Resolve each label again with the reading user's access.
async function normalizeRefs(db:Db,owner:string,raw:string,plain:string){
 if(!raw&&!plain.includes('[['))return {body:plain,html:''};
 let html=cleanRich(raw||'<p>'+escapeText(plain).replace(/\n/g,'<br>')+'</p>').replace(/<img\b[^>]*>/gi,'');
 const canonical=(key:string)=>'<a href="'+url(key)+'">引用</a>';
 html=html.replace(anchor,(_,asset,id)=>canonical((asset?'a:':'n:')+id));
 const parts=/<a\b[^>]*>[\s\S]*?<\/a>|<[^>]+>|[^<]+/gi;
 const names=new Set<string>();
 for(const [part] of html.matchAll(parts)){
  if(!part.startsWith('<'))for(const m of part.matchAll(refPattern))names.add(decodeHTML(m[1]).trim());
 }
 if(names.size>50)fail(400,'每篇文档最多插入 50 个引用。');
 if(names.size){
  const matches=await db.query<{key:string;title:string}>(`SELECT min(key) AS key,title FROM (
   SELECT 'a:'||a.id AS key,r.content->>'title' AS title ${visible()} AND r.content->>'title'=ANY($2::text[])
   UNION ALL SELECT 'n:'||id,title FROM knowledge_nodes WHERE owner_id=$1 AND kind='note' AND title=ANY($2::text[])
  ) exact GROUP BY title HAVING count(*)=1`,[owner,[...names]]);
  const byName=new Map(matches.rows.map(r=>[r.title,r.key]));
  html=html.replace(parts,part=>part.startsWith('<')?part:part.replace(refPattern,(text,name)=>{
   const key=byName.get(decodeHTML(name).trim());
   return key?canonical(key):text;
  }));
 }
 return {html,body:richText(html)};
}
async function saveRefs(db:Db,owner:string,id:string,html:string){
 const source='n:'+id,seen=new Set<string>();
 const tokens=Array.from(html.matchAll(anchor),m=>(m[1]?'a:':'n:')+m[2]);
 if(tokens.length>50)fail(400,'每篇文档最多插入 50 个引用。');
 for(const key of new Set(tokens))if(await target(db,owner,key))seen.add(key);
 seen.delete(source);
 await db.query("DELETE FROM knowledge_edges WHERE owner_id=$1 AND src=$2 AND kind='inline'",[owner,source]);
 if(seen.size)await db.query("INSERT INTO knowledge_edges(owner_id,src,dst,kind) SELECT $1,$2,dst,'inline' FROM unnest($3::text[]) dst",[owner,source,[...seen]]);
}
export async function mutate(db:Db,owner:string,f:Form){
 const value=(k:string)=>field(f,k);
 const action=value('action'),id=value('id'),parent=value('parent'),kind=value('kind'),title=value('title');
 if(action==='link'||action==='unlink'){
  const src=value('from'),dst=value('to'),shared=value('shared')==='1';
  const a=await target(db,owner,src),b=await target(db,owner,dst);
  if(!a?.mine||!b)return missing();
  if(src===dst||!['ref','depends','calls'].includes(kind))return fail(400,'请选择不同的内容和有效关系。');
  if(action==='unlink')await db.query('DELETE FROM knowledge_edges WHERE owner_id=$1 AND src=$2 AND dst=$3 AND kind=$4',[owner,src,dst,kind]);
  else{
   if(shared&&(!a.published||!b.published))return fail(409,'只有两个当前均已公开的资产可以公开关系。');
   await db.query(`INSERT INTO knowledge_edges(owner_id,src,dst,kind,shared) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(owner_id,src,dst,kind) DO UPDATE SET shared=excluded.shared`,[owner,src,dst,kind,shared]);
  }
  return url(src);
 }
 const rows=await tree(db,owner),current=rows.find(n=>n.id===id),dest=rows.find(n=>n.id===parent);
 if(action==='pin'||action==='unpin'){
  if(!dest||dest.kind==='note'||!uuid.test(id))return missing();
  if(action==='pin'){
   if(!await target(db,owner,'a:'+id))return missing();
   await db.query('INSERT INTO knowledge_pins(owner_id,parent,asset_id) VALUES($1,$2,$3) ON CONFLICT DO NOTHING',[owner,parent,id]);
  }else await db.query('DELETE FROM knowledge_pins WHERE owner_id=$1 AND parent=$2 AND asset_id=$3',[owner,parent,id]);
  return '/knowledge/'+parent;
 }
 if(action==='create'||action==='move'){
  if(!(action==='create'&&kind==='book'&&!parent)){
   if(!dest||dest.kind==='note')return missing();
   const path=lineage(rows,parent);
   if(path.some(n=>n.id===id))return fail(409,'不能移入自身或子目录。');
   const depth=action==='move'?Math.max(0,...rows.map(n=>lineage(rows,n.id).reverse().findIndex(v=>v.id===id))):0;
   if(path.length+depth>=12)return fail(409,'目录层级最多 12 层。');
  }
 }
 if(action==='create'||action==='save'){
  if(!title||title.length>120)return fail(400,'名称请填写 1–120 个字符。');
  if(action==='create'&&(!['book','folder','note'].includes(kind)||(kind==='book'&&parent)))return fail(400,'请选择有效位置。');
  if(action==='create'&&rows.length>=500)return fail(409,'每位作者最多保存 500 个知识库条目。');
  const isNote=(action==='create'?kind:current?.kind)==='note';
  const raw=isNote?value('bodyHtml'):'';
  if(raw.length>120000)return fail(413,'格式内容超过 120,000 字符。');
  const {html,body}=await normalizeRefs(db,owner,raw,isNote&&typeof f.body==='string'?f.body:'');
  if(body.length>40000)return fail(413,'文档正文最多 40,000 字符。');
  const key=action==='create'?randomUUID():id;
  if(action==='create')await db.query('INSERT INTO knowledge_nodes(id,owner_id,parent,kind,title,body,html) VALUES($1,$2,$3,$4,$5,$6,$7)',[key,owner,parent||null,kind,title,body,html]);
  else{
   if(!current)return missing();
   if(current.version!==Number(f.version))return conflict();
   const saved=await db.query('UPDATE knowledge_nodes SET title=$3,body=$4,html=$5,version=version+1,updated_at=now() WHERE owner_id=$1 AND id=$2 AND version=$6 RETURNING id',[owner,id,title,body,html,current.version]);
   if(!saved.rows.length)return conflict();
  }
  if(isNote)await saveRefs(db,owner,key,html);
  return '/knowledge/'+key;
 }
 if(!current)return missing();
 if(current.version!==Number(f.version))return conflict();
 if(action==='move'&&current.kind!=='book'){
  await db.query('UPDATE knowledge_nodes SET parent=$3,version=version+1,updated_at=now() WHERE owner_id=$1 AND id=$2',[owner,id,parent]);
  return '/knowledge/'+id;
 }
 if(action==='remove'){
  if(rows.some(n=>n.parent===id))return fail(409,'请先移出子目录和文档。');
  if((await pins(db,owner)).some(p=>p.parent===id))return fail(409,'请先移除目录里的资产引用。');
  await db.query('DELETE FROM knowledge_pins WHERE owner_id=$1 AND parent=$2',[owner,id]);
  await db.query('DELETE FROM knowledge_edges WHERE owner_id=$1 AND (src=$2 OR dst=$2)',[owner,'n:'+id]);
  await db.query('DELETE FROM knowledge_nodes WHERE owner_id=$1 AND id=$2',[owner,id]);
  return '/knowledge'+(current.parent?'/'+current.parent:'');
 }
 return fail(400,'操作无效。');
}
