import {teamRevision,teamGrant} from './team-access.js';
import type {Db} from '../db.js';
import {publishedTagsSql} from './catalog.js';
import {types,type AssetType} from './model.js';

export type Ref={team?:string;id:string;revision:string;public:boolean};
export type Row=Ref&{title:string;summary:string;type:AssetType;mine:boolean;body:string;topic?:string;tags?:string};
export type Search={q:string;public:boolean;type?:AssetType;items:Ref[];shown:number;focus?:number[]};
export type Trail={search?:Search;source?:Ref;needsNote?:boolean;addition?:string};
const from=(pub:boolean)=>' FROM assets a JOIN asset_revisions r ON r.id=a.'+(pub?'published':'working')+String.raw`_revision_id AND r.asset_id=a.id
 JOIN users u ON a.owner_id=u.id WHERE a.hidden_at IS NULL AND a.deleted_at IS NULL
 AND u.disabled_at IS NULL AND (`+(pub?'$1::uuid IS NOT NULL':'a.owner_id=$1')+')';
export async function resolve(db:Db,actor:string,ref:Ref,lock=false){
 if(ref.team)return {status:404 as const};
 const row=(await db.query<Row>(`SELECT a.id,r.id AS revision,a.type,a.owner_id=$1 AS mine,
   r.content->>'title' AS title,r.content->>'summary' AS summary,
   CASE WHEN a.owner_id=$1 THEN left(r.content->>'body',30000) ELSE '' END AS body`+
   from(ref.public)+' AND a.id=$2'+(lock?' FOR SHARE OF a,u':''),[actor,ref.id])).rows[0];
 if(!row)return {status:404 as const};
 if(row.revision!==ref.revision)return {status:409 as const};
 return {status:200 as const,row};
}
// Resolve each visible page with at most two reads, even across multi-turn comparisons.
export async function hydrate(db:Db,actor:string,turns:Trail[],publicUsage?:Ref){
 const refs=turns.flatMap(t=>[...(t.search?.items.slice(0,t.search.shown)??[]),...(t.source?[t.source]:[])]);
 const rows=new Map<string,Row>();
 const key=(r:Ref)=>(r.team??String(r.public))+':'+r.id+':'+r.revision;
 for(const pub of [false,true]){
   const ids=[...new Set(refs.filter(r=>!r.team&&r.public===pub).map(r=>r.id))];
   if(!ids.length)continue;
   const result=await db.query<Row>(`SELECT a.id,r.id AS revision,a.type,r.content->>'title' AS title,
      r.content->>'summary' AS summary,a.owner_id=$1 AS mine,
      (SELECT name FROM topics WHERE id=${pub?'a.published_topic_id':"r.content->>'topic'"}) AS topic,
      ${publishedTagsSql} AS tags,
      CASE WHEN a.id=$4 AND r.id=$5 THEN left(coalesce(nullif(r.content->>'workflow',''),r.content->>'body'),1200)
           WHEN a.owner_id=$1 AND a.id=ANY($3::uuid[]) THEN left(r.content->>'body',30000) ELSE '' END AS body`+from(pub)+' AND a.id=ANY($2::uuid[])',[actor,ids,turns.flatMap(t=>t.source?[t.source.id]:[]),pub?publicUsage?.id??null:null,pub?publicUsage?.revision??null:null]);
   for(const row of result.rows)rows.set(key({...row,public:pub}),row);
 }
 const teamIds=refs.filter(r=>r.team).map(r=>r.id);
 if(teamIds.length){
  const result=await db.query<Row>(`SELECT a.id,r.id AS revision,a.type,r.content->>'title' AS title,
   r.content->>'summary' AS summary,false AS mine,true AS public,'' AS body,${teamGrant} AS team
   FROM assets a JOIN asset_revisions r ON r.id=${teamRevision} AND r.asset_id=a.id WHERE a.id=ANY($2::uuid[])`,[actor,teamIds]);
  for(const row of result.rows)rows.set(key(row),row);
 }
 return (ref:Ref)=>rows.get(key(ref));
}
// Render differences only from the current authorized projection. Persist just
// the original selection, so hiding or revising either item also masks this text.
export function resultReply(get:Awaited<ReturnType<typeof hydrate>>,s:Search,reply:string){
 if(s.focus?.length===1&&!get(s.items[s.focus[0]-1]))return '来源已变更或不可用，请重新查询。';
 if(s.focus?.length!==2||!reply.startsWith('以下并列'))return reply;
 const [a,b]=s.focus.map(n=>get(s.items[n-1]));
 if(!a||!b)return '比较结果已失效，请重新查找后再比较。';
 const [x,y]=s.focus.map(n=>'第'+n+'条');
 const lines:string[]=[];
 if(a.type!==b.type)lines.push(x+'是 '+types[a.type]+'，'+y+'是 '+types[b.type]+'。');
 if(a.topic&&b.topic&&a.topic!==b.topic)lines.push(x+'属于「'+a.topic+'」，'+y+'属于「'+b.topic+'」。');
 const unique=(left:string|undefined,right:string|undefined,split:RegExp)=>{
  const parts=(value?:string)=>(value??'').split(split).map(v=>v.trim()).filter(Boolean);
  const common=new Set(parts(right));
  return parts(left).filter(v=>!common.has(v)).slice(0,3).join('、').slice(0,120);
 };
 for(const [one,other,label] of [[a,b,x],[b,a,y]] as const){
  const tags=unique(one.tags,other.tags,/[,，、]/);
  if(tags)lines.push(label+'独有标签为「'+tags+'」。');
  const detail=unique(one.summary,other.summary,/[。；;，,！!?？\n]/);
  if(detail&&other.summary)lines.push(label+'的摘要单独提到「'+detail+'」。');
 }
 return '比较结果：'+(lines.join('')||'现有类型、主题、标签和摘要不足以区分两者的用途，请打开详情核对。');
}
export function visible(get:Awaited<ReturnType<typeof hydrate>>,s:Search){
 return (s.focus??Array.from({length:s.shown},(_,i)=>i+1)).map(n=>{
   const row=get(s.items[n-1]);
   if(!row)return {n,unavailable:true};
   const {id,title,summary,type,revision}=row;
   return {n,title,summary,type:types[type],version:revision.slice(0,8),href:(s.items[n-1].public?'/assets/':'/workspace/')+id};
 });
}
const ordinals='一二三四五六七八九十';
const parseNumbers=(v:string)=>[...v.matchAll(/(\d+|[一二三四五六七八九十①②③④⑤⑥⑦⑧⑨⑩])/g)]
 .map(([k])=>Number(k)||ordinals.indexOf(k)+1||'①②③④⑤⑥⑦⑧⑨⑩'.indexOf(k)+1);
const find=/^(?:请|帮我|请帮我)?(?:在)?(?:我的资产|我的|公开库|公开)?(?:找一找|查找|查询|查查|搜索|搜一下|搜|找找|找一下|找|查一下|查|只看|看|切换到|切到|换成|筛选)/;
export const isSearch=(text:string)=>find.test(text)||/^(公开库|我的资产)$/.test(text);
const kind=/skill|技能|prompt|提示词|agent|智能体|工具|tool|ai[ _]?app|AI应用/i;
const typeFor=(v:string):AssetType=>/技能|skill/i.test(v)?'skill':/提示词|prompt/i.test(v)?'prompt':/智能体|agent/i.test(v)?'agent':/工具|tool/i.test(v)?'tool':'ai_app';
export async function lookup(db:Db,owner:string,input:string,prior?:Search):Promise<(Trail&{reply:string})|undefined>{
 const raw=input.trim();
 const named=raw.match(/^从我的(.+?)另存(?:[，,。 ]*(?:末尾加上|加上|补充)(.+))?[。！]?$/);
 const text=named?'找我的'+named[1]:raw;
 if(prior&&/^(?:它|这个|那个|哪一个|哪条|这条)/.test(text)){
   const n=prior.focus?.length===1?prior.focus[0]:prior.shown===1?1:0;
   if(n)return lookup(db,owner,(/另存/.test(text)?'用第'+n+'个另存':'打开第'+n+'个'),prior);
   return {search:prior,reply:'请说具体编号，例如「打开第一个」。'};
 }
 if(prior&&/^(?:取消来源|取消选择|取消引用|放弃来源)$/.test(text))
   return {search:{...prior,focus:undefined},reply:'已取消选择。'};
 if(/^(?:展开|更多|下一页|再看\s*[5五]\s*条|继续显示|加载更多|显示更多|继续看)/.test(text)){
   if(!prior)return {reply:'请先说想找的标题，例如「找巡检」。'};
   const shown=Math.min(prior.shown+5,prior.items.length);
   return {search:{...prior,shown,focus:undefined},reply:shown===prior.shown?'没有更多结果，请换个关键词。':'已展开到第 '+shown+' 条。'};
 }
 const save=/另存|存为|摘记/.test(text)&&!/[?？]|不要|不想|取消|别|如何|怎么|如果|是否|能否|[吗呢]$/.test(text);
 const focus=[...new Set(parseNumbers(text.split(/另存|摘记|作为来源|补充|做|[，。]/)[0]))];
 const compare=/^(?:比较|对比)/.test(text)||focus.length===2&&/^(第|①)/.test(text);
 if(!/^(记|新建)/.test(text)&&(compare||/^(?:用|选|打开|查看|看看|第|把第|[①-⑩])/.test(text)&&focus.length||prior&&/^(?:另存|摘记|存为)/.test(text))){
   if(!prior||focus.some(n=>n<1||n>prior.shown)||focus.length!==(compare?2:1)||save&&compare)
    return {search:prior,reply:'请用已显示的编号指定来源。比较需要两个不同编号。'};
   const search={...prior,focus};
   if(!save)return {search,reply:compare?'以下并列两条原始摘要，可打开原文核对。':'已选中第'+focus[0]+'条。'};
   const source=prior.items[focus[0]-1];
   if(source.team)return {search,reply:'请在团队详情页核对并复制正文。'};
   return {search,source,reply:'请核对选中的来源。'};
 }
 if(!isSearch(text))return;
 if(/^(?:找|查|搜索|查找)$/.test(text))return {reply:'想找什么？例如「找巡检」或「看公开库」。',search:prior};
 const pub=named?false:/(?:看|找|在|搜|查|到|^)(?:我的资产|我的)/.test(text)?false:
   /(?:公开库|公开资产|^公开(?:查|找|搜)|^(?:找|搜|看)公开)/.test(text)?true:prior?.public??false;
 const match=text.match(kind)?.[0];
 const q=text.replace(find,'').trim().replace(/[，, ]*(?:切到|切换到|改为)(?:公开库|我的资产)[。！]?$/,'').replace(/^(?:看|找|我的资产|我的|公开库|公开|一下|标题包含|标题含|有关|关于|的|[:：\s])+/g,'')
   .replace(kind,'').trim().replace(/(?:相关)?(?:的)?(?:资产|记录|草稿)?[。？? ]*$/,'').replace(/^的|的$/g,'').trim();
 const term=q||prior?.q||'';
 if(term.length>100)return {reply:'请用不超过 100 字的标题关键词查找。'};
 const type=match?typeFor(match):q?undefined:prior?.type;
 // Avoid per-row case conversion for keywords without cased letters.
 const insensitive=term.toLowerCase()!==term.toUpperCase();
 const field=insensitive?"lower(r.content->>'title')":"(r.content->>'title')";
 const hits=await db.query<Ref>('SELECT a.id,r.id AS revision'+from(pub)+`
   ${Array.from(term).length>=3?"AND ads_title_pairs(r.content->>'title') @> ads_title_pairs($2)":""}
   AND strpos(${field},$2)>0 AND ($3::text IS NULL OR a.type=$3)
   ORDER BY ${field}=$2 DESC,r.created_at DESC,a.id LIMIT 10`,[owner,term.toLowerCase(),type??null]);
 const items=hits.rows.map(r=>({...r,public:pub})),shown=Math.min(5,items.length);
 if(named&&items.length===1)return {source:items[0],addition:named[2],search:{q:term,type,public:pub,items,shown,focus:[1]},reply:'请核对来源和补充内容。'};
 if(named&&items.length>1)return {search:{q:term,type,public:pub,items,shown},reply:'找到多个同名或相近资产，请按编号选择一项另存。'};
 const label=(pub?'公开库':'我的资产（含草稿）')+(type?' · '+types[type]:'')+(term?' · 标题含「'+term+'」':'');
 return {search:{q:term,type,public:pub,items,shown},reply:label+(shown?'。显示前 '+shown+' 条，可按编号查看或比较。':'。没有找到，试试其他标题关键词。')};
}
