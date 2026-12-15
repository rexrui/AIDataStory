import type {Db} from '../db.js';
import {visible,type Hit} from './search.js';
import type {Edge} from './store.js';

export type Network={nodes:Hit[];edges:Edge[];truncated:boolean};
export async function network(db:Db,owner:string|null,focus=''):Promise<Network>{
 // Public edges require two live public revisions. Private edges additionally
 // require the viewer to own the edge, even if they can see both endpoints.
 const rows=(await db.query<Edge & {a:Hit;b:Hit}>(`WITH allowed AS (
 SELECT 'a:'||a.id AS key,coalesce(nullif(r.content->>'title',''),'未命名资产') AS title,a.type AS kind,
 (a.owner_id=$1) IS TRUE AS mine,(a.published_revision_id IS NOT NULL AND a.hidden_at IS NULL) AS published
 ${visible()}
 UNION ALL SELECT 'n:'||id,title,kind,true,false FROM knowledge_nodes WHERE kind='note' AND owner_id=$1
 )
 SELECT e.src,e.dst,e.kind,e.shared,(e.owner_id=$1) IS TRUE AS mine,row_to_json(a) AS a,row_to_json(b) AS b
 FROM knowledge_edges e JOIN allowed a ON a.key=e.src JOIN allowed b ON b.key=e.dst
 WHERE (e.owner_id=$1 OR (e.shared AND a.published AND b.published))
 AND (($2::text='' AND ($1::uuid IS NULL OR e.owner_id=$1 OR a.mine OR b.mine)) OR e.src=$2 OR e.dst=$2)
 -- Preserve every outgoing inline ID (max 50) even on documents with many backlinks.
 ORDER BY CASE WHEN e.src=$2 AND e.kind='inline' THEN 0 ELSE 1 END,e.src,e.dst,e.kind LIMIT 301`,[owner,focus])).rows;
 let truncated=rows.length>300;
 const nodes=new Map<string,Hit>();
 const edges=rows.slice(0,300).map(({a,b,...e})=>{nodes.set(a.key,a);nodes.set(b.key,b);return e;});
 if(!focus){
  const extras=(await db.query<Hit>(`SELECT 'a:'||a.id AS key,coalesce(nullif(r.content->>'title',''),'未命名资产') AS title,a.type kind,
   (a.owner_id=$1) IS TRUE AS mine,false AS published ${visible()}
   AND ($1::uuid IS NULL OR a.owner_id=$1 OR EXISTS (SELECT 1 FROM knowledge_pins p WHERE p.owner_id=$1 AND p.asset_id=a.id))
   UNION ALL SELECT 'n:'||id,title,kind,true,false FROM knowledge_nodes WHERE owner_id=$1 ORDER BY key LIMIT 601`,[owner])).rows;
  truncated ||= extras.length>600;
  for(const n of extras.slice(0,600))if(!nodes.has(n.key))nodes.set(n.key,n);
  if(owner){
   const links=await db.query<{src:string;dst:string}>(`SELECT 'n:'||parent src,'n:'||id dst FROM knowledge_nodes WHERE owner_id=$1 AND parent IS NOT NULL
    UNION ALL SELECT 'n:'||parent,'a:'||asset_id FROM knowledge_pins WHERE owner_id=$1 LIMIT 1201`,[owner]);
   truncated ||= links.rows.length>1200;
   for(const l of links.rows.slice(0,1200))if(nodes.has(l.src)&&nodes.has(l.dst))edges.push({...l,kind:'contains',mine:true,shared:false});
  }
 }
 return {nodes:[...nodes.values()],edges,truncated};
}
