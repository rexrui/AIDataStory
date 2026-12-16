import type {Db} from '../db.js';
import {visible,columns,href,type Hit} from './search.js';
import {labels} from './store.js';

type Edge={src:string;dst:string;kind:keyof typeof labels|'inline';shared:boolean;mine:boolean};
export type Network={nodes:(Hit&{href:string})[];edges:Edge[];truncated:boolean;manual?:{page:number;more:boolean;edges:Edge[]}};

export async function network(db:Db,viewer:string|null,opts:{focus?:string;assets?:string[];publicRoot?:string;relationPage?:string}={}):Promise<Network>{
 // Both endpoints are joined against the same revision/permission snapshot.
 // Project only safe columns: never return the unfiltered array of outgoing IDs.
 const {focus='',assets,publicRoot}=opts;
 const scope=assets?'a.id=ANY($3::uuid[])':'true';
 const args=[viewer,focus,...(assets?[assets]:publicRoot?[publicRoot]:[])];
 // Owner controls have their own page; incoming and inline edges should
 // never displace an unlink action. Discovery retains its single graph cap.
 const manage=!!focus&&!!viewer&&opts.relationPage!==undefined;
 const page=typeof opts.relationPage==='string'&&/^[1-9]\d{0,6}$/.test(opts.relationPage)?Number(opts.relationPage):1;
 const manual=manage?"e.src=$2 AND e.mine AND e.kind<>'inline'":'false';
 const {rows}=await db.query<{nodes:Hit[];edges:Edge[];owned:Edge[]}>(`${visible(scope,!!publicRoot)},
 links AS (
  SELECT src,dst,kind,shared,(owner_id=$1) IS TRUE AS mine FROM asset_links
  UNION ALL SELECT key,unnest(refs),'inline',true,mine FROM allowed
 ), authorized AS (
  SELECT e.* FROM links e JOIN allowed a ON a.key=e.src JOIN allowed b ON b.key=e.dst
  WHERE e.src<>e.dst AND (e.kind='inline' OR e.mine OR (e.shared AND a.published AND b.published))
  AND ($2::text='' OR e.src=$2 OR e.dst=$2)
 ), owned AS (
  SELECT * FROM authorized e WHERE ${manual}
  ORDER BY e.dst,e.kind LIMIT 301 OFFSET ${(page-1)*300}
 ), edges AS (
  SELECT * FROM authorized e WHERE NOT (${manual})
  ORDER BY CASE WHEN e.src=$2 AND e.kind='inline' THEN 0 ELSE 1 END,e.src,e.dst,e.kind LIMIT 301
 ), nodes AS (
  SELECT ${columns} FROM allowed WHERE key IN (SELECT src FROM edges UNION SELECT dst FROM edges UNION SELECT dst FROM owned)
  OR ($2='' AND kind<>'document')
 )
 SELECT (SELECT json_agg(n) FROM nodes n) nodes,(SELECT json_agg(e) FROM edges e) edges,
 (SELECT json_agg(e ORDER BY e.dst,e.kind) FROM owned e) owned`,args);
 const {nodes,edges,owned}=rows[0];
 return {nodes:(nodes??[]).map(h=>({...h,href:href(h)})),edges:(edges??[]).slice(0,300),truncated:(edges?.length??0)>300,
  manual:manage?{page,more:(owned?.length??0)>300,edges:(owned??[]).slice(0,300)}:undefined};
}
