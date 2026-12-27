import {concepts} from '../discovery/concepts.js';
import type {Db} from '../db.js';

// Access is inherited at every step; never trust a leaf's shared flag alone.
export function descendants(root:string){
 return `SELECT d.id,d.asset_id,d.shared AS inherited FROM asset_documents d
 WHERE d.parent IS NULL AND ${root}
 UNION ALL SELECT d.id,d.asset_id,(p.inherited AND d.shared)
 FROM paths p JOIN asset_documents d ON d.asset_id=p.asset_id AND d.parent=p.id`;
}

// A revision with canonical refs can also contain pasted Markdown, including
// an auto-linked destination that is visible only in its HTML.
const suspect=(body:string,html:string,legacy:string)=>
 `(${body} ~* '/(assets|workspace)/' OR
 ((${legacy} OR strpos(${body},'](')>0) AND ${html} ~* '/(assets|workspace)/'))`;
export const legacyBody=suspect("r.content->>'body'","r.content->>'bodyHtml'","NOT (r.content ? 'refs')");
export const legacyDoc=suspect('d.body','d.html','cardinality(d.refs)=0');
export const docVersion="('d:'||d.id||':'||d.version)";

// If a legacy revision was not projected (e.g. a concurrent publish), never
// fall back to matching its untrusted plain-text link labels.
export function assetMatches(word:string,ownerCheck:string,legacy:string,extra="''",viewer='$1',labels="r.content->>'tags'",fulltext=false){
 const body=`CASE WHEN ${legacyBody} THEN coalesce((${legacy}::jsonb->r.id::text) ? ${word},false)
  ELSE strpos(lower(coalesce(r.content->>'body','')),${word})>0 END`;
 if(fulltext)return `(strpos(lower(coalesce(r.content->>'title','')),${word})>0 OR ${body})`;
 return `(strpos(lower(concat_ws(' ',r.content->>'title',r.content->>'summary',${labels},${extra})),${word})>0
 OR ${body}
 OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.content->'materials') m
 WHERE m->>'kind'='url' AND (m->>'access'='follow' OR (${ownerCheck})) AND strpos(lower(m->>'name'),${word})>0)
 OR EXISTS (SELECT 1 FROM jsonb_array_elements(r.content->'materials') m
 JOIN assets target ON target.id=(m->>'id')::uuid
 JOIN users author ON author.id=target.owner_id
 JOIN asset_revisions current_target ON current_target.asset_id=target.id AND current_target.id=
  CASE WHEN target.owner_id=${viewer}::uuid THEN target.working_revision_id ELSE target.published_revision_id END
 WHERE m->>'kind'='asset' AND (m->>'access'='follow' OR (${ownerCheck}))
 AND author.disabled_at IS NULL AND target.deleted_at IS NULL AND (target.hidden_at IS NULL OR target.owner_id=${viewer}::uuid)
 AND strpos(lower(current_target.content->>'title'),${word})>0)
 OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(r.content->'attachments',jsonb_build_array(r.content->'attachment'))) f
 JOIN knowledge_files i ON i.asset_id=a.id AND i.file_id::text=f->>'id'
 WHERE (coalesce(f->>'access','')<>'private' OR (${ownerCheck})) AND strpos(lower(i.body),${word})>0)
 OR EXISTS (WITH RECURSIVE paths AS (${descendants('d.asset_id=a.id')})
 SELECT 1 FROM paths p JOIN asset_documents d ON p.id=d.id
 WHERE (p.inherited OR (${ownerCheck})) AND (strpos(lower(d.title),${word})>0 OR
  CASE WHEN ${legacyDoc} THEN coalesce((${legacy}::jsonb->${docVersion}) ? ${word},false)
  ELSE strpos(lower(d.body),${word})>0 END)))`;
}

export type Hit={key:string;asset:string;title:string;kind:string;mine:boolean;published:boolean};
export const docURL=(id:string,doc:string)=>'/assets/'+id+'/docs/'+doc;
export const href=(h:Hit,edit=false)=>h.kind==='document'?docURL(h.asset,h.key.slice(2)):
 !edit&&h.mine?'/workspace/'+h.asset+'?read=1':'/assets/'+h.asset;

// $1 is the viewer; assetScope can further restrict graph results to the discovery page.
// Store only canonical keys, never destination titles, in a revision's reference list.
export function visible(assetScope='true',publicRoot=false){
 return visibleNodes(`SELECT ${rootFields('$1')}
  FROM assets a JOIN users u ON u.id=a.owner_id
  JOIN asset_revisions r ON r.asset_id=a.id AND r.id=CASE WHEN a.owner_id=$1::uuid ${publicRoot?'AND a.id<>$3::uuid':''} THEN a.working_revision_id ELSE a.published_revision_id END
  WHERE a.deleted_at IS NULL AND u.disabled_at IS NULL AND (a.owner_id=$1 OR a.hidden_at IS NULL) AND ${assetScope}`);
}
export const rootFields=(viewer:string)=>`a.id AS asset,coalesce(nullif(r.content->>'title',''),'未命名资产') title,a.type kind,
   (a.owner_id=${viewer}::uuid) IS TRUE mine,(a.published_revision_id IS NOT NULL AND a.hidden_at IS NULL) published,
   ARRAY(SELECT jsonb_array_elements_text(r.content->'refs')) AS refs,
   ARRAY(SELECT 'a:'||(m->>'id') FROM jsonb_array_elements(r.content->'materials') m
    WHERE m->>'kind'='asset' AND (m->>'access'='follow' OR a.owner_id=${viewer}::uuid)) AS materials,a.updated_at`;
export function visibleNodes(authorizedRoots:string){
 return `WITH RECURSIVE roots AS (${authorizedRoots}), paths AS (${descendants('d.asset_id IN (SELECT asset FROM roots)')}),
 allowed AS (
  SELECT 'a:'||asset AS key,asset,title,kind,mine,published,refs,updated_at FROM roots
  UNION ALL SELECT 'd:'||d.id,d.asset_id,d.title,'document',r.mine,r.published AND p.inherited,d.refs,d.updated_at
  FROM paths p JOIN roots r ON r.asset=p.asset_id JOIN asset_documents d ON p.id=d.id
  WHERE r.mine OR p.inherited
 )`;
}
export const columns='key,asset,title,kind,mine,published';
export async function lookup(db:Db,viewer:string,q:string,assetsOnly=false){
 const terms=q.toLowerCase().split(/\s+/).filter(Boolean);
 const {rows}=await db.query<Hit>(`${visible()} SELECT ${columns} FROM allowed
 WHERE ${assetsOnly?"kind<>'document' AND":''} NOT EXISTS (SELECT 1 FROM unnest($2::text[]) w WHERE strpos(lower(title),w)=0)
 ORDER BY mine DESC,updated_at DESC,key LIMIT 30`,[viewer,terms]);
 return rows.map(h=>({...h,href:href(h,true)}));
}
export async function matches(db:Db,viewer:string|null,keys:string[],titles:string[]=[]){
 if(!keys.length&&!titles.length)return [];
 return (await db.query<Hit>(`${visible()} SELECT ${columns} FROM allowed
 WHERE key=ANY($2::text[]) OR title=ANY($3::text[])`,[viewer,keys,titles])).rows;
}

export function titleBodyMatches(legacy:string){
 return assetMatches('word','false',legacy,undefined,undefined,undefined,true);
}

export function conceptMatch(legacy:string,matches:string){
 const dimensions="jsonb_array_elements("+legacy+"::jsonb->'concepts') AS features(aliases)";
 const aliases="jsonb_array_elements_text(aliases) AS terms(word)";
 const expanded=`NOT EXISTS(SELECT 1 FROM ${dimensions} WHERE NOT EXISTS(
   SELECT 1 FROM ${aliases} WHERE ${matches}))`;
 return {dimensions,aliases,expanded};
}

// Web catalogs preserve their broad literal search and expand known concepts
// in the title and body only. A model outage leaves literal results intact.
export function catalogConcepts(query:string){
 if(!query||process.env.ADS_SEMANTIC==='off')return [];
 try{
  const groups=concepts(query);
  return groups.some(group=>group.length>1)?groups:[];
 }catch{return [];}
}
