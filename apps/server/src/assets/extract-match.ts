import type {Db} from '../db.js';

// Never score unpublished changes to another author's asset. Scope before
// ranking so hidden records cannot displace visible suggestions.
export async function similar(db:Db,owner:string,title:string,body:string){
 const terms=[...new Set((title+' '+body.slice(0,500)).toLowerCase().match(/[\p{Script=Han}]{2}|[a-z0-9]{3,}/gu)??[])].slice(0,32);
 if(!title.trim()&&!terms.length)return [];
 const {rows}=await db.query<{id:string;title:string;mine:boolean;exact:boolean}>(`
 WITH visible AS (
  SELECT a.id,a.owner_id=$1 AS mine,r.content->>'title' AS title,
   lower(concat_ws(' ',r.content->>'title',r.content->>'summary',left(r.content->>'body',2500))) AS words
  FROM assets a JOIN users u ON u.id=a.owner_id
  JOIN asset_revisions r ON r.asset_id=a.id AND r.id=CASE WHEN a.owner_id=$1 THEN a.working_revision_id ELSE a.published_revision_id END
  WHERE a.hidden_at IS NULL AND a.deleted_at IS NULL AND u.disabled_at IS NULL
 ), scored AS (
  SELECT id,title,mine,lower(title)=lower($2) AND $2<>'' AS exact,
   (SELECT count(*) FROM unnest($3::text[]) AS t(word) WHERE strpos(words,word)>0) AS hits FROM visible
 )
 SELECT id,title,mine,exact FROM scored WHERE exact OR hits>=greatest(2,cardinality($3::text[])*0.45)
 ORDER BY exact DESC,hits DESC,id LIMIT 5`,[owner,title.trim(),terms]);
 return rows.map(r=>({id:r.id,title:r.title||'未命名',href:(r.mine?'/workspace/':'/assets/')+r.id,reason:r.exact?'标题相同':'方法关键词相近'}));
}
