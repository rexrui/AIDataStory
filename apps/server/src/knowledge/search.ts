import type {Db} from '../db.js';

// Access is inherited at every step; never trust a leaf's shared flag alone.
function descendants(root:string){
 return `SELECT d.id,d.asset_id,d.shared AS inherited FROM asset_documents d
 WHERE d.parent IS NULL AND ${root}
 UNION ALL SELECT d.id,d.asset_id,(p.inherited AND d.shared)
 FROM paths p JOIN asset_documents d ON d.asset_id=p.asset_id AND d.parent=p.id`;
}

// Bind the pattern as a value; an unrelated site's /assets/... route is not ours.
export function legacyPattern(origins?:ReadonlySet<string>){
 const known=Array.from(origins??[],url=>url.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&'));
 const prefix=known.length?'(^|[^a-z0-9._/:-]|'+known.join('|')+')':'';
 return prefix+'/(assets|workspace)/[a-f0-9-]{36}';
}

// Legacy rich text may contain a copied private link label in its plain
// text projection. Do not search that field until a normal save canonicalizes
// it. Other metadata, current attachments and canonical bodies still match.
export function assetMatches(word:string,ownerCheck:string,legacy:string,extra="''"){
 const body=`CASE WHEN NOT (r.content ? 'refs')
  AND concat_ws(' ',r.content->>'body',r.content->>'bodyHtml') ~* ${legacy}
  THEN '' ELSE r.content->>'body' END`;
 return `(strpos(lower(concat_ws(' ',r.content->>'title',r.content->>'summary',${body},r.content->>'tags',${extra})),${word})>0
 OR EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(r.content->'attachments',jsonb_build_array(r.content->'attachment'))) f
 JOIN knowledge_files i ON i.asset_id=a.id AND i.file_id::text=f->>'id'
 WHERE (coalesce(f->>'access','')<>'private' OR (${ownerCheck})) AND strpos(lower(i.body),${word})>0)
 OR EXISTS (WITH RECURSIVE paths AS (${descendants('d.asset_id=a.id')})
 SELECT 1 FROM paths p JOIN asset_documents d ON p.id=d.id
 WHERE (p.inherited OR (${ownerCheck})) AND strpos(lower(d.title||' '||d.body),${word})>0))`;
}

export type Hit={key:string;asset:string;title:string;kind:string;mine:boolean;published:boolean};
export const docURL=(id:string,doc:string)=>'/assets/'+id+'/docs/'+doc;
export const href=(h:Hit,edit=false)=>h.kind==='document'?docURL(h.asset,h.key.slice(2)):
 !edit&&h.mine?'/workspace/'+h.asset+'?read=1':'/assets/'+h.asset;

// $1 is the viewer; assetScope can further restrict graph results to the discovery page.
// Store only canonical keys, never destination titles, in a revision's reference list.
export function visible(assetScope='true',publicRoot=false){
 return `WITH RECURSIVE roots AS (
  SELECT a.id AS asset,coalesce(nullif(r.content->>'title',''),'未命名资产') title,a.type kind,
   (a.owner_id=$1::uuid) IS TRUE mine,(a.published_revision_id IS NOT NULL AND a.hidden_at IS NULL) published,
   ARRAY(SELECT jsonb_array_elements_text(r.content->'refs')) AS refs,a.updated_at
  FROM assets a JOIN users u ON u.id=a.owner_id
  JOIN asset_revisions r ON r.asset_id=a.id AND r.id=CASE WHEN a.owner_id=$1::uuid ${publicRoot?'AND a.id<>$3::uuid':''} THEN a.working_revision_id ELSE a.published_revision_id END
  WHERE a.deleted_at IS NULL AND u.disabled_at IS NULL AND (a.owner_id=$1 OR a.hidden_at IS NULL) AND ${assetScope}
 ), paths AS (${descendants('d.asset_id IN (SELECT asset FROM roots)')}),
 allowed AS (
  SELECT 'a:'||asset AS key,roots.* FROM roots
  UNION ALL SELECT 'd:'||d.id,d.asset_id,d.title,'document',r.mine,r.published AND p.inherited,d.refs,d.updated_at
  FROM paths p JOIN roots r ON r.asset=p.asset_id JOIN asset_documents d ON p.id=d.id
  WHERE r.mine OR p.inherited
 )`;
}
export const columns='key,asset,title,kind,mine,published';
export async function lookup(db:Db,viewer:string,q:string){
 const terms=q.toLowerCase().split(/\s+/).filter(Boolean);
 const {rows}=await db.query<Hit>(`${visible()} SELECT ${columns} FROM allowed
 WHERE NOT EXISTS (SELECT 1 FROM unnest($2::text[]) w WHERE strpos(lower(title),w)=0)
 ORDER BY mine DESC,updated_at DESC,key LIMIT 30`,[viewer,terms]);
 return rows.map(h=>({...h,href:href(h,true)}));
}
export async function matches(db:Db,viewer:string|null,keys:string[],titles:string[]=[]){
 if(!keys.length&&!titles.length)return [];
 return (await db.query<Hit>(`${visible()} SELECT ${columns} FROM allowed
 WHERE key=ANY($2::text[]) OR title=ANY($3::text[])`,[viewer,keys,titles])).rows;
}
