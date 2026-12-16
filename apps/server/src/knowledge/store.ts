import {randomUUID} from 'node:crypto';
import {decodeHTML} from 'entities';
import type {Db} from '../db.js';
import {field,type Form} from '../assets/model.js';
import {cleanRich,richText,escapeText} from '../assets/rich-content.js';
import {visible,docURL,href,legacyBody,matches,type Hit} from './search.js';

export const labels={ref:'引用',depends:'依赖',calls:'调用',contains:'包含',derived:'衍生',alternative:'替代',collaborates:'协作'};
export const fail=(statusCode:number,message:string):never=>{throw Object.assign(Error(message),{statusCode,knowledge:true});};
const missing=()=>fail(404,'内容不存在或已不可访问。');
const conflict=()=>fail(409,'内容已变化，请保留修改后刷新。');
export type Entry={id:string;parent:string|null;title:string;version:number;shared:boolean;published:boolean};
export async function tree(db:Db,viewer:string|null,asset:string){
 return (await db.query<Entry>(`${visible('a.id=$2')} SELECT d.id,d.parent,d.title,d.version,d.shared,h.published
 FROM asset_documents d JOIN allowed h ON h.key='d:'||d.id WHERE d.asset_id=$2 ORDER BY d.title,d.id`,[viewer,asset])).rows;
}
export function lineage(rows:Entry[],id?:string|null){
 const path:Entry[]=[];
 while(id){
  const row=rows.find(n=>n.id===id);
  if(!row||path.includes(row))return conflict();
  path.unshift(row);id=row.parent;
 }
 return path;
}
const refPattern=/\[\[([^\[\]\n]{1,120})\]\]/g;
const anchor=/<a href="\/assets\/([0-9a-f-]{36})(?:\/docs\/([0-9a-f-]{36}))?"[^>]*>[\s\S]*?<\/a>/g;
const keyFor=(asset:string,doc?:string)=>doc?'d:'+doc:'a:'+asset;
const unavailable='[引用不可用]';
type Body={body:string;bodyHtml?:string;refs?:string[]};
type Origins=ReadonlySet<string>;
export const referenceLimit='每篇正文最多插入 50 个引用。';

// The input is sanitized HTML. Never substitute inside tag attributes, an
// existing link's label, or a literal wiki example in <code>/<pre>.
function textParts(html:string,replace:(text:string,code:boolean)=>string){
 let depth=0;
 return html.replace(/<a\b[^>]*>[\s\S]*?<\/a>|<[^>]+>|[^<]+/gi,part=>{
  if(/^<(?:code|pre)>/.test(part))depth++;
  if(/^<\/(?:code|pre)>/.test(part))depth--;
  return part.startsWith('<')?part:replace(part,depth>0);
 });
}
function internalLink(raw:string,origins?:Origins){
 const value=decodeHTML(raw).trim();
 let path=value;
 if(!/^\/(?!\/)/.test(value)){
  if(!origins||!/^https?:\/\//i.test(value)||!URL.canParse(value))return;
  const url=new URL(value);
  if(!origins.has(url.origin))return;
  path=url.pathname;
 }
 const found=path.match(/^\/(?:assets|workspace)\/([\da-f-]{36})(?:\/docs\/([\da-f-]{36}))?\/?(?:[?#]|$)/i);
 if(!found)return;
 const [,asset,doc]=found;
 return '<a href="/assets/'+asset.toLowerCase()+(doc?'/docs/'+doc.toLowerCase():'')+'">引用</a>';
}
// Also recognize Markdown copied as literal text (including auto-linked
// destinations). Do not retain a client-supplied label in the stored body.
export function prepareBody<T extends Body>(c:T,origins?:Origins){
 const raw=c.bodyHtml||c.body;
 if(!/\/(?:assets|workspace)\//i.test(raw)&&!raw.includes('[['))return {content:c,overflow:false};
 const initial=cleanRich(c.bodyHtml||'<p>'+escapeText(c.body).replace(/\n/g,'<br>')+'</p>');
 let html=initial.replace(/<a href="([^"]*)"[^>]*>[\s\S]*?<\/a>/g,(tag,url)=>internalLink(url,origins)??tag);
 html=html.replace(/!?\[(?:\\.|[^\]\\\n]){0,512}\]\((<a href="\/assets\/[^"]+">引用<\/a>)\)/g,'$1');
 let count=0;
 html=textParts(html,(part,code)=>{
  if(!code)count+=(part.match(refPattern)||[]).length;
  if(!/\/(?:assets|workspace)\//i.test(part))return part;
  // Match the exact route before optional query/fragment text. Punctuation
  // belongs to the surrounding prose, even without intervening whitespace.
  const literal=/(?:!?\[(?:\\.|[^\]\\\n]){0,512}\]\()?(?:(?:https?:\/\/[^/\s<>()]+)?\/(?:assets|workspace)\/[\da-f-]{36}(?:\/docs\/[\da-f-]{36})?\/?(?!\/)(?:[?#](?:&amp;|[^\s<>()，。；：！？、（）《》【】“”‘’,;!"])+)?|https?:\/\/[^\s<>()，。；：！？、（）]*)(?:\))?/gi;
  return part.replace(literal,text=>{
   const md=text.match(/^!?\[(?:\\.|[^\]\\\n])*\]\((.+)\)$/);
   const suffix=md?'':text.match(/[.)?:]+$/)?.[0]??'';
   const link=internalLink(md?.[1]??text.slice(0,text.length-suffix.length),origins);
   if(!link)return text;
   return (code?unavailable:link)+suffix;
  });
 });
 count+=(html.match(anchor)||[]).length;
 const content=html===initial?c:{...c,bodyHtml:html,body:richText(html)};
 return {content,overflow:count>50};
}

// Project only possible body hits within the caller's visibility and filters.
// Bound the rich text in memory and send back just matching terms per revision.
export async function legacyHits(db:Db,where:string,args:unknown[],words:string[],origins?:Origins){
 if(!words.length)return '{}';
 const hits:Record<string,string[]>={};
 const batch=32,terms='$'+(args.length+1),after='$'+(args.length+2);
 const sql=`SELECT r.id,r.content->>'body' AS body,r.content->>'bodyHtml' AS "bodyHtml" ${where}
  AND ${legacyBody}
  AND EXISTS (SELECT 1 FROM unnest(${terms}::text[]) word WHERE strpos(lower(r.content->>'body'),word)>0)
  AND (${after}::uuid IS NULL OR r.id>${after}) ORDER BY r.id LIMIT ${batch}`;
 const page=(cursor:string|null)=>db.query<Body&{id:string}>(sql,[...args,words,cursor]);
 let {rows}=await page(null);
 for(;;){
  for(const row of rows){
   const body=prepareBody(row,origins).content.body.toLowerCase();
   const found=words.filter(word=>body.includes(word));
   if(found.length)hits[row.id]=found;
  }
  if(rows.length<batch)return JSON.stringify(hits);
  rows=(await page(rows.at(-1)!.id)).rows;
 }
}

// Canonicalize on every write (including drafts). A label sent by a client is never trusted.
export async function normalizeRefs<T extends Body>(db:Db,owner:string,input:T,origins?:Origins):Promise<T>{
 const {content:c,overflow}=prepareBody(input,origins);
 if(overflow)fail(400,referenceLimit);
 if(!c.bodyHtml&&!c.body.includes('[['))return {...c,refs:undefined};
 let html=cleanRich(c.bodyHtml||'<p>'+escapeText(c.body).replace(/\n/g,'<br>')+'</p>');
 const names=new Set<string>();
 textParts(html,(part,code)=>{
  if(!code)for(const m of part.matchAll(refPattern))names.add(decodeHTML(m[1]).trim());
  return part;
 });
 const keys=Array.from(html.matchAll(anchor),m=>keyFor(m[1],m[2]));
 if(!keys.length&&!names.size)return {...c,refs:undefined};
 const hits=await matches(db,owner,keys,[...names]);
 const refs=new Set<string>();
 const canonical=(hit:Hit)=>{
  refs.add(hit.key);
  return '<a href="'+href(hit,true)+'">引用</a>';
 };
 html=html.replace(anchor,(_,asset,doc)=>{
  const h=hits.find(n=>n.key===keyFor(asset,doc)&&n.asset===asset);
  return h?canonical(h):unavailable;
 });
 html=textParts(html,(part,code)=>code?part:part.replace(refPattern,(text,name)=>{
  const exact=hits.filter(h=>h.title===decodeHTML(name).trim());
  return exact.length===1?canonical(exact[0]):text;
 }));
 return {...c,bodyHtml:html,body:richText(html),refs:[...refs]};
}

// Resolve independently of paged backlink lists. Sanitize before expanding long labels.
export async function hydrate<T extends Body>(db:Db,viewer:string|null,input:T,edit=false,origins?:Origins):Promise<T>{
 const {content:c}=prepareBody(input,origins);
 if(!c.bodyHtml?.includes('/assets/'))return c;
 const html=cleanRich(c.bodyHtml);
 const keys=Array.from(html.matchAll(anchor),m=>keyFor(m[1],m[2]));
 const hits=await matches(db,viewer,keys);
 const bodyHtml=html.replace(anchor,(_,asset,doc)=>{
  const hit=hits.find(h=>h.key===keyFor(asset,doc)&&h.asset===asset);
  return hit?'<a href="'+href(hit,edit)+'" target="_blank" rel="noopener noreferrer">'+escapeText(hit.title)+'</a>':unavailable;
 });
 return {...c,bodyHtml};
}

export async function mutate(db:Db,owner:string,asset:string,f:Form,origins?:Origins){
 const value=(k:string)=>field(f,k);
 const action=value('action'),id=value('document'),parent=value('parent'),kind=value('kind'),title=value('title');
 const shared=value('shared')==='1';
 const [root]=await matches(db,owner,['a:'+asset]);
 if(!root?.mine)return missing();
 const back='/workspace/'+asset+'?read=1';
 if(action==='link'||action==='unlink'){
  const src=id?'d:'+id:root.key,dst=value('to');
  if(src===dst||!Object.hasOwn(labels,kind))return fail(400,'请选择不同的内容和有效关系。');
  const ends=await matches(db,owner,[src,dst]);
  const a=ends.find(h=>h.key===src&&h.asset===asset),b=ends.find(h=>h.key===dst);
  if(!a?.mine||!b)return missing();
  if(action==='unlink')await db.query('DELETE FROM asset_links WHERE owner_id=$1 AND src=$2 AND dst=$3 AND kind=$4',[owner,src,dst,kind]);
  else{
   if(shared&&(!a.published||!b.published))return fail(409,'只有两端均已公开才能共享关系。');
   await db.query(`INSERT INTO asset_links(owner_id,src,dst,kind,shared) VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(src,dst,kind) DO UPDATE SET shared=excluded.shared`,[owner,src,dst,kind,shared]);
  }
  return id?docURL(asset,id):back;
 }
 const rows=await tree(db,owner,asset),current=rows.find(n=>n.id===id);
 if(action!=='create'){
  if(!current)return missing();
  if(current.version!==Number(f.version))return conflict();
 }
 if(action==='remove'){
  if(rows.some(n=>n.parent===id))return fail(409,'请先移出子文档。');
  await db.query('DELETE FROM asset_links WHERE src=$1 OR dst=$1',['d:'+id]);
  await db.query('DELETE FROM asset_documents WHERE asset_id=$1 AND id=$2',[asset,id]);
  return back;
 }
 if(action!=='save'&&action!=='create')return fail(400,'操作无效。');
 if(!title||title.length>120)return fail(400,'请填写 1–120 个字符的文档标题。');
 if(action==='create'&&rows.length>=500)return fail(409,'每项资产最多保存 500 篇子文档。');
 if(parent&&!rows.some(n=>n.id===parent))return missing();
 const path=lineage(rows,parent);
 if(path.some(n=>n.id===id))return fail(409,'不能移入自身或下级文档。');
 const depth=action==='save'?Math.max(0,...rows.map(n=>lineage(rows,n.id).reverse().findIndex(v=>v.id===id))):0;
 if(path.length+depth>=12)return fail(409,'文档层级最多 12 层。');
 const raw=cleanRich(value('bodyHtml')).replace(/<img\b[^>]*>/gi,'');
 const c:Body=await normalizeRefs(db,owner,{body:raw?richText(raw):value('body'),bodyHtml:raw},origins);
 if(c.body.length>40000)return fail(413,'文档正文最多 40,000 字符。');
 const key=action==='create'?randomUUID():id;
 const args=[key,asset,parent||null,title,c.body,c.bodyHtml||'',shared,c.refs??[]];
 if(action==='create')await db.query('INSERT INTO asset_documents(id,asset_id,parent,title,body,html,shared,refs) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',args);
 else{
  const saved=await db.query(`UPDATE asset_documents SET parent=$3,title=$4,body=$5,html=$6,shared=$7,refs=$8,
   version=version+1,updated_at=now() WHERE id=$1 AND asset_id=$2 AND version=$9 RETURNING id`,[...args,current!.version]);
  if(!saved.rows.length)return conflict();
 }
 return docURL(asset,key);
}
