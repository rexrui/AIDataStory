import type {Db} from '../db.js';

// Callers choose a visible revision r before matching. An old index alone can
// never grant visibility, even when a file becomes private without changing id.
export function indexedFiles(ownerCheck:string){
 return `SELECT i.body, f->>'name' AS filename
 FROM jsonb_array_elements(COALESCE(r.content->'attachments', jsonb_build_array(r.content->'attachment'))) f
 JOIN knowledge_files i ON i.asset_id=a.id AND i.file_id::text=f->>'id'
 WHERE (coalesce(f->>'access','')<>'private' OR (${ownerCheck}))`;
}
export function assetMatches(word:string,ownerCheck:string,extra="''"){
 return `(strpos(lower(concat_ws(' ',r.content->>'title',r.content->>'summary',r.content->>'body',r.content->>'tags',${extra})),${word})>0
 OR EXISTS (SELECT 1 FROM (${indexedFiles(ownerCheck)}) k WHERE strpos(lower(k.body),${word})>0))`;
}
export const visible=(join='')=>`FROM assets a JOIN users u ON u.id=a.owner_id
 JOIN asset_revisions r ON r.asset_id=a.id AND r.id=CASE WHEN a.owner_id=$1::uuid THEN a.working_revision_id ELSE a.published_revision_id END ${join}
 WHERE a.deleted_at IS NULL AND u.disabled_at IS NULL AND (a.owner_id=$1 OR a.hidden_at IS NULL)`;
export type Hit={key:string;title:string;kind:string;fragment?:string;filename?:string;mine:boolean;published:boolean};
export async function lookup(db:Db,owner:string,q:string,onlyAssets=false,full=false,offset=0){
 const terms=q.toLowerCase().split(/\s+/).filter(Boolean);
 const asset=`SELECT 'a:'||a.id AS key, coalesce(nullif(r.content->>'title',''),'未命名资产') AS title,
 a.type AS kind,a.owner_id=$1 AS mine,
 (r.id=a.published_revision_id AND a.hidden_at IS NULL) IS TRUE AS published,
 concat_ws(' ',r.content->>'summary',r.content->>'body',r.content->>'tags') AS body,a.updated_at,
 ${full?'k.filename,k.body AS text':'NULL::text AS filename,NULL::text AS text'}
 ${visible(full?` LEFT JOIN LATERAL (SELECT * FROM (${indexedFiles('a.owner_id=$1')}) x
 WHERE EXISTS (SELECT 1 FROM unnest($2::text[]) w WHERE strpos(lower(x.body),w)>0) LIMIT 1) k ON true`:'')}
 AND NOT EXISTS (SELECT 1 FROM unnest($2::text[]) w WHERE NOT ${full?assetMatches('w','a.owner_id=$1'):"(strpos(lower(r.content->>'title'),w)>0)"})`;
 const notes=`SELECT 'n:'||id,title,kind,true,false,body,updated_at,NULL::text,NULL::text
 FROM knowledge_nodes WHERE owner_id=$1 AND kind='note'
 AND NOT EXISTS (SELECT 1 FROM unnest($2::text[]) w WHERE strpos(lower(${full?"title||' '||body":"title"}),w)=0)`;
 const {rows}=await db.query<Hit & {body:string;text?:string}>(`SELECT * FROM (${asset} ${onlyAssets?'':'UNION ALL '+notes}) hits
 ORDER BY mine DESC,updated_at DESC,key LIMIT 31 OFFSET $3`,[owner,terms,offset]);
 return rows.map(({body,text,...row})=>{
  if(!full)return row;
  const source=text||body;
  const pos=terms.map(w=>source.toLowerCase().indexOf(w)).find(n=>n>=0)??0;
  const start=Math.max(pos-32,0);
  return {...row,fragment:(start?'…':'')+source.slice(start,start+140)+(source.length>start+140?'…':'')};
 });
}
