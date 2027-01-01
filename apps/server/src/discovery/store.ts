import {protectedAsset,teamRevision,teamGrant} from '../assets/team-access.js';
import {concepts,modelVersion} from './concepts.js';
import {publishedTagsSql as published} from '../assets/catalog.js';
import {tooLong,queryHint,recent,periods,sortKey,sorts,stateSql,tagSql} from '../assets/catalog.js';
import {assetMatches,catalogConcepts,conceptMatch,titleBodyMatches} from '../knowledge/search.js';
import {legacyHits,prepareBody} from '../knowledge/store.js';
import { createHash, randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import { isType, subtypes, type AssetType, type Content } from '../assets/model.js';

export type Topic={id:string;name:string;slot:number};
export const readTopics=async(db:Db)=>(await db.query<Topic>('SELECT id,name,slot FROM topics ORDER BY slot')).rows;
export const choices=(topics:Topic[])=>topics.map(t=>[t.id,t.name] as const);
export async function changeTopic(db:Db,action:string,id:string,name:string){
 if(action==='add')return (await db.query(`INSERT INTO topics(id,name,slot) SELECT $1,$2,s FROM generate_series(5,19) s
  WHERE NOT EXISTS(SELECT 1 FROM topics WHERE slot=s) ORDER BY s LIMIT 1 ON CONFLICT DO NOTHING RETURNING id`,[randomUUID(),name])).rows.length>0;
 if(action==='rename')return (await db.query('UPDATE topics SET name=$2 WHERE id=$1 RETURNING id',[id,name])).rows.length>0;
 if(action==='remove')return (await db.query(`DELETE FROM topics t WHERE t.id=$1 AND t.slot>=5
  AND NOT EXISTS(SELECT 1 FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id AND r.asset_id=a.id
  WHERE a.published_topic_id=t.id OR r.content->>'topic'=t.id) RETURNING t.id`,[id])).rows.length>0;
 return false;
}
export type Item={user_code?:string;matched_fields?:('title'|'body')[];snippet?:string;id:string;revision:string;owner:string;type:AssetType;content:Content;author:string;updated:string;topic_name:string|null;key:string;total:number;team_grant?:string;team_revision?:string;visibility?:'team'|'public'|'private'|'draft'|'hidden'|'deleted';mine?:boolean;modified?:boolean;version?:number};
type Filters={blend?:boolean;mode?:string;days:string;status:string;q:string;type:string;subtype:string;topic:string;tag:string;sort:string;limit:number;cursor:string};
export class BadQuery extends Error{}
export function filters(raw:unknown,max=100,defaultLimit=20):Filters{
 const r=(raw??{}) as Record<string,unknown>;
 const s=(k:string)=>{const v=r[k];if(v==null)return '';if(typeof v!=='string')throw new BadQuery();return v;};
 const q=s('q').trim(),type=s('type'),subtype=s('subtype'),topic=s('topic_id'),tag=s('tag').trim().toLowerCase(),sort=s('sort')||'updated',cursor=s('cursor'),v=s('limit'),limit=v?Number(v):defaultLimit;
 const mode=s('mode');
 if(mode&&mode!=='fulltext'&&mode!=='semantic')throw new BadQuery();
 const days=s('days'),status=s('status');
 if(tooLong(q))throw new BadQuery(queryHint);
 if(!periods.includes(days)||!['','draft','private','public','hidden'].includes(status)||type&&!isType(type)||subtype&&(!Object.hasOwn(subtypes,subtype)||type&&type!=='tool')||topic.length>64||tag.length>80||!['recommended',...sorts].includes(sort)||!Number.isInteger(limit)||limit<1||limit>max||cursor.length>1200)throw new BadQuery();
 return {...(mode?{mode}:{}),days,status,q,type,subtype,topic,tag,sort,limit,cursor};
}
export type Access={saved?:string;savedBy?:string;seat?:string;mine?:boolean;owner?:string;viewer?:string;following?:string;interests?:string[];deleted?:'only';managementStatus?:string};
const viewerState=`CASE WHEN a.owner_id<>$1 AND a.published_revision_id IS NULL AND a.deleted_at IS NULL THEN 'team' ELSE ${stateSql} END`;
const parts=(access:Access)=>access.owner&&access.managementStatus!==undefined?{
 rev:'a.working_revision_id',
 scope:"a.owner_id=$1::uuid"+(access.managementStatus==='public'?' AND a.published_revision_id IS NOT NULL':
   access.managementStatus==='draft'?" AND a.published_revision_id IS NULL AND a.working_status='draft'":
   access.managementStatus==='private'?" AND a.published_revision_id IS NULL AND a.working_status='private'":''),
 projection:",a.version,(a.published_revision_id IS NOT NULL AND a.published_revision_id<>a.working_revision_id) AS modified,CASE WHEN a.published_revision_id IS NOT NULL THEN 'public' ELSE a.working_status END AS visibility",
}:access.viewer?{
 rev:`CASE WHEN a.owner_id=$1::uuid ${access.deleted?'OR a.deleted_at IS NOT NULL':''} THEN a.working_revision_id ELSE coalesce(a.published_revision_id,${teamRevision}) END`,
 scope:access.deleted?`NOT ${protectedAsset("a")}`:access.mine?'a.owner_id=$1::uuid':`(a.owner_id=$1::uuid OR a.hidden_at IS NULL ${access.deleted?'OR a.deleted_at IS NOT NULL':''})`,
 projection:`, (a.owner_id=$1::uuid) AS mine, (a.owner_id=$1::uuid AND a.published_revision_id IS NOT NULL AND a.published_revision_id<>a.working_revision_id) AS modified, ${viewerState} AS visibility,
 CASE WHEN a.owner_id=$1 THEN ${teamRevision} END AS team_revision,
 CASE WHEN a.owner_id<>$1 AND a.published_revision_id IS NULL THEN ${teamGrant} END AS team_grant`,
}:access.owner?{rev:'a.working_revision_id',scope:"a.owner_id=$1::uuid AND a.working_status='private'",projection:''}:{rev:'a.published_revision_id',scope:access.following?'EXISTS (SELECT 1 FROM follows f WHERE f.user_id=$1::uuid AND f.author_id=a.owner_id)' :access.saved?'$1::uuid IS NOT NULL':'$1::uuid IS NULL',projection:''};
const fields=`a.id,a.owner_id AS owner,a.type,r.id AS revision,r.content,u.user_code,u.nickname AS author,
 to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS updated,t.name AS topic_name`;
export async function readItem(db:Db,id:string,access:Access={}){
 const {rev,scope}=parts(access);
 return (await db.query<Item>(`SELECT ${fields} FROM assets a JOIN asset_revisions r ON r.id=${rev} AND r.asset_id=a.id
 JOIN users u ON u.id=a.owner_id LEFT JOIN topics t ON t.id=r.content->>'topic'
 WHERE a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL AND ${scope} AND a.id=$2`,[access.owner??access.following??null,id])).rows[0];
}
// Shared by the list and the one-hop graph. Filtering never depends on which
// pages a client has already loaded.
export function planSearch(f:Filters,pinned=false){
 const semantic=f.mode==='semantic';
 let groups:string[][]=f.blend?catalogConcepts(f.q):[];
 let fallback=semantic&&(pinned||process.env.ADS_SEMANTIC==='off');
 if(semantic&&!fallback){
  // Keep the exception boundary around the offline model alone. Permission,
  // cursor, SQL and rendering failures must retain their original semantics.
  try{groups=concepts(f.q);}catch{fallback=true;}
 }
 const actual=fallback?'fulltext':f.mode;
 const metadata=f.mode?{requested_mode:f.mode,effective_mode:actual,fallback_reason:fallback?'unavailable':null,
   pagination_reset:fallback&&!!f.cursor&&!pinned}:{};
 return {groups,actual,metadata};
}
export async function discoveryScope(db:Db,f:Filters,access:Access,origins?:ReadonlySet<string>,groups:string[][]=[]){
 const {rev,scope,projection}=parts(access);
 // A public label can change without creating a new revision. Match the same
 // spelling the reader sees, even when both views share one revision id.
 const team=access.viewer&&!access.deleted?'(a.owner_id<>$1 AND a.published_revision_id IS NULL)':'false';
 const original="r.content->>'tags'";
 const labels=access.owner ? original : access.viewer
   ? `CASE WHEN a.owner_id=$1::uuid OR a.deleted_at IS NOT NULL THEN ${original} WHEN ${team} THEN '' ELSE ${published} END`
   : published;
 const states:Record<string,string>={public:"'public'",draft:"'draft'",private:"'private'",hidden:"'hidden'"};
 const saved=access.saved?`AND a.published_revision_id IS NOT NULL AND a.hidden_at IS NULL AND a.deleted_at IS NULL
 AND EXISTS(SELECT FROM ${access.saved==='star'?'asset_stars':'favorites'} s WHERE s.asset_id=a.id AND s.user_id=$1)`:'';
 const join=access.viewer?`JOIN asset_revisions raw ON raw.id=${rev} AND raw.asset_id=a.id
 CROSS JOIN LATERAL (SELECT raw.id,raw.asset_id,raw.created_at,CASE WHEN ${team} THEN jsonb_build_object(
 'title',raw.content->>'title','body',raw.content->>'body','summary',raw.content->>'summary','tags','','topic','') ELSE raw.content END AS content) r`:
 `JOIN asset_revisions r ON r.id=${rev} AND r.asset_id=a.id`;
 const where=`FROM assets a ${join}
 JOIN users u ON u.id=a.owner_id LEFT JOIN topics t ON t.id=r.content->>'topic'
 WHERE ${access.viewer&&access.deleted==='only'?'a.deleted_at IS NOT NULL':'a.deleted_at IS NULL'} AND ${access.viewer?'TRUE':'a.hidden_at IS NULL'} AND u.disabled_at IS NULL AND ${scope} ${saved}
 AND ($2='' OR a.type=$2) AND ($3='' OR (a.type='tool' AND r.content->>'subtype'=$3))
 AND ($4='' OR r.content->>'topic'=$4${access.viewer||access.managementStatus!==undefined?" OR ($4='__unassigned' AND t.id IS NULL)":''})
 AND ($5='' OR ${tagSql('$5',labels)})
 ${recent(f.days,'r.created_at')}
 ${Object.hasOwn(states,f.status)&&access.managementStatus===undefined?`AND ${access.viewer?viewerState:stateSql}=${states[f.status]}`:''}`;
 const scopeArgs=[access.viewer??access.owner??access.following??access.savedBy??null,f.type,f.subtype,f.topic,f.tag];
 const words=f.q.toLowerCase().split(/\s+/).filter(Boolean);
 const ownerCheck=access.viewer||access.owner?'a.owner_id=$1':'false';
 const terms=[...new Set([...words,...groups.flat()])];
 const hits=await legacyHits(db,where,scopeArgs,terms,origins,ownerCheck,!!f.mode);
 const ordinary=assetMatches('word',ownerCheck,'$7','t.name',access.viewer?'$1':'NULL',labels,!!f.mode);
 const matches=access.viewer?`CASE WHEN ${team} THEN (strpos(lower(concat_ws(' ',r.content->>'title',r.content->>'body'${f.mode?'':",r.content->>'summary'"})),word)>0) ELSE ${ordinary} END`:ordinary;
 const literal=`NOT EXISTS(SELECT 1 FROM unnest($6::text[]) word WHERE NOT ${matches})`;
 if(!groups.length)return {source:where+' AND '+literal,args:[...scopeArgs,words,hits],projection,labels,literal};
 // One binary dimension per query concept. Every dimension must be
 // represented in the visible title/body; aliases never relax other terms.
 const {dimensions,aliases,expanded}=conceptMatch('$7',f.blend?
   titleBodyMatches('$7'):matches);
 return {source:where+' AND ('+literal+' OR '+expanded+')',args:[...scopeArgs,words,JSON.stringify({...JSON.parse(hits),concepts:groups})],
   projection,labels,literal,dimensions,aliases,terms};
}
export async function discover(db:Db,f:Filters,access:Access={},origins?:ReadonlySet<string>){
 const scope=f.mode&&!access.viewer&&!access.owner&&!access.following?{}:access;
 const semantic=f.mode==='semantic';
 const bind=(actual?:string)=>createHash('sha256').update(JSON.stringify([f.q,f.type,f.subtype,f.topic,f.tag,f.sort,f.days,f.status,scope,
   ...(f.blend?['blend',modelVersion,process.env.ADS_SEMANTIC==='off']:[]),...(f.mode?[f.mode]:[]),...(semantic?[modelVersion,actual]:[])])).digest('hex');
 let after:string|null=null,id:string|null=null;
 let pinned=false;
 if(f.cursor){
  try{
   const c=JSON.parse(Buffer.from(f.cursor,'base64url').toString());
   if(!Array.isArray(c)||c.length!==3||typeof c[1]!=='string'||c[1].length>240||typeof c[2]!=='string'||!/^([a-f0-9]{8}-)([a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(c[2]))throw new BadQuery();
   // Validate scope before discarding a cursor on a service transition.
   if(semantic&&c[0]===bind('fulltext'))pinned=true;
   else if(c[0]!==bind(f.mode))throw new BadQuery();
   [,after,id]=c;
  }catch{throw new BadQuery();}
 }
 const {groups,actual,metadata}=planSearch(f,pinned);
 if(metadata.pagination_reset)after=id=null;
 const binding=bind(actual);
 const {source,args:scopeArgs,projection,literal,dimensions,aliases,terms}=await discoveryScope(db,f,access,origins,groups);
 const order=sortKey(f.sort);
 if(access.viewer&&order.key===stateSql)order.key=viewerState;
 const rank=(f.mode||f.blend&&f.sort==='recommended')&&f.q&&['updated','recommended'].includes(f.sort);
 const recommended=f.sort==='recommended'&&!rank;
 const title="lower(coalesce(r.content->>'title',''))";
 // Preserve the full-text top results exactly. In the expansion tier,
 // the title dot product orders binary vectors by covered dimensions.
 const extra=dimensions?`WHEN NOT (${literal}) THEN '0'||(SELECT lpad(count(*)::text,3,'0') FROM ${dimensions}
    WHERE EXISTS(SELECT 1 FROM ${aliases} WHERE strpos(${title},word)>0))`:'';
 const key=rank?`(CASE ${extra} WHEN ${title}=lower($11::text) THEN '3'
   WHEN EXISTS (SELECT 1 FROM unnest($6::text[]) word WHERE strpos(${title},word)>0) THEN '2'
   ELSE '1' END)||${order.key}`:recommended?`(CASE WHEN r.content->>'topic'=ANY($11::text[]) THEN '1' ELSE '0' END)||${order.key}`:order.key;
 const dir=f.sort==='recommended'?'DESC':order.dir, op=dir==='ASC'?'>':'<';
 const args=[...scopeArgs,after,id,f.limit+1,rank?f.q:access.interests??[]];
 const {rows}=await db.query<Item>(`WITH matched AS (SELECT ${fields}${projection},${key} AS key ${source}),
 counted AS (SELECT count(*)::int AS total FROM matched)
 SELECT page.*,counted.total FROM counted LEFT JOIN LATERAL (
 SELECT * FROM matched WHERE ($8::text IS NULL OR (key COLLATE "C",id) ${op} ($8 COLLATE "C",$9::uuid))
 ORDER BY key COLLATE "C" ${dir},id ${dir} LIMIT $10
 ) page ON true ORDER BY page.key COLLATE "C" ${dir},page.id ${dir}`,recommended||rank?args:args.slice(0,10));
 const total=rows[0]?.total??0,items=rows.filter(row=>row.id).slice(0,f.limit),last=items.at(-1);
 if(f.mode){
  const words=f.q.toLowerCase().split(/\s+/).filter(Boolean);
  for(const item of items){
   const {title,body}=prepareBody(item.content,origins).content;
   const lower=body.toLowerCase();
   const offsets=words.map(word=>lower.indexOf(word)).filter(n=>n>=0);
   item.matched_fields=[];
   if(words.some(word=>title.toLowerCase().includes(word)))item.matched_fields.push('title');
   if(offsets.length)item.matched_fields.push('body');
   if(!item.matched_fields.length&&terms){
    const index=terms.map(term=>lower.indexOf(term)).filter(n=>n>=0);
    if(index.length)offsets.push(Math.min(...index));
   }
   const text=offsets.length?body:title;
   const start=offsets.length?Math.max(0,Math.min(...offsets)-40):0;
   item.snippet=words.length?(start?'…':'')+text.slice(start,start+160)+(text.length>start+160?'…':''):'';
  }
 }
 return {...metadata,items,total,next_cursor:rows.length>f.limit&&last?Buffer.from(JSON.stringify([binding,last.key,last.id])).toString('base64url'):null};
}
