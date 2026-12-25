import type {Db} from '../db.js';
import {uuid} from '../assets/model.js';
import {BadQuery,discoveryScope,type filters,type Access} from '../discovery/store.js';
import {visible,visibleNodes,rootFields,columns,href,docURL,type Hit} from './search.js';
import {labels} from './store.js';

type Edge={src:string;dst:string;kind:keyof typeof labels|'inline'|'material';shared:boolean;mine:boolean};
export type Network={nodes:(Hit&{href:string})[];edges:Edge[];truncated:boolean;manual?:{page:number;more:boolean;edges:Edge[]}};

// Keep document ancestry, ownership and opt-in sharing identical across all
// consumers. Only project provenance from endpoints which passed both joins.
function authorizedEdges(viewer:string,condition:string){
 return `links AS (
  SELECT src,dst,kind,shared,(owner_id=${viewer}) IS TRUE AS mine FROM asset_links
  UNION ALL SELECT key,unnest(refs),'inline',true,mine FROM allowed
  UNION ALL SELECT 'a:'||asset,unnest(materials),'material',true,mine FROM roots
 ), authorized AS (
  SELECT e.*,a.asset AS origin,b.asset AS destination,a.title AS source,b.title AS target
  FROM links e JOIN allowed a ON a.key=e.src JOIN allowed b ON b.key=e.dst
  WHERE e.src<>e.dst AND (e.kind IN ('inline','material') OR e.mine OR (e.shared AND a.published AND b.published))
  AND (${condition})
 )`;
}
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
 const manual=manage?`(e.src=$2 OR (e.dst=$2 AND e.src='a:'||e.destination))
  AND e.mine AND e.kind NOT IN ('inline','material')`:'false';
 const {rows}=await db.query<{nodes:Hit[];edges:Edge[];owned:Edge[]}>(`${visible(scope,!!publicRoot)},
 ${authorizedEdges('$1',"$2::text='' OR e.src=$2 OR e.dst=$2")}, owned AS (
  SELECT src,dst,kind,shared,mine FROM authorized e WHERE ${manual}
  ORDER BY e.dst,e.kind LIMIT 301 OFFSET ${(page-1)*300}
 ), edges AS (
  SELECT src,dst,kind,shared,mine FROM authorized e WHERE NOT (${manual})
  ORDER BY CASE WHEN e.src=$2 AND e.kind='inline' THEN 0 ELSE 1 END,e.src,e.dst,e.kind LIMIT 301
 ), nodes AS (
  SELECT ${columns} FROM allowed WHERE key IN (SELECT src FROM edges UNION SELECT dst FROM edges UNION SELECT dst FROM owned UNION SELECT src FROM owned)
  OR ($2='' AND kind<>'document')
 )
 SELECT (SELECT json_agg(n) FROM nodes n) nodes,(SELECT json_agg(e) FROM edges e) edges,
 (SELECT json_agg(e ORDER BY e.dst,e.kind) FROM owned e) owned`,args);
 const {nodes,edges,owned}=rows[0];
 return {nodes:(nodes??[]).map(h=>({...h,href:href(h)})),edges:(edges??[]).slice(0,300),truncated:(edges?.length??0)>300,
  manual:manage?{page,more:(owned?.length??0)>300,edges:(owned??[]).slice(0,300)}:undefined};
}

type Star={id:string;title:string;type:string;mine:boolean};
type FocusEdge={kind:Edge['kind'];direction:'in'|'out';source:string;href?:string;target?:string;targetHref?:string;manage?:Edge};
export type FocusGroup=Star&{edges:FocusEdge[]};
type Link=Edge&{origin:string;destination:string;source:string;target:string};
const direct=(viewer:string,id:string,two=false)=>`${authorizedEdges(viewer,two?'a.asset<>b.asset':`a.asset<>b.asset AND (a.asset=${id} OR b.asset=${id})`)},
  direct AS (
   SELECT *,CASE WHEN origin=${id} THEN destination ELSE origin END AS neighbor FROM authorized WHERE origin=${id} OR destination=${id}
  )`;
const starFields='asset AS id,title,kind AS type,mine';

// Asset detail pages include the whole document tree, and page peers rather than
// individual sources. The author can always reach their outgoing records first.
export async function relations(db:Db,id:string,viewer:string|null,requested?:string,publicRoot=false){
 const page=typeof requested==='string'&&/^[1-9]\d{0,6}$/.test(requested)?Number(requested):1;
 const size=30;
 const {rows}=await db.query<{total:number;neighbors:Star[];edges:Link[]}>(`
  ${visible('true',publicRoot)},${direct('$1','$2')}, peers AS (
   SELECT neighbor,bool_or(origin=$2) AS outgoing FROM direct GROUP BY neighbor
  ), page AS (
   SELECT ${starFields},outgoing FROM peers JOIN roots ON asset=neighbor
   ORDER BY outgoing DESC,asset LIMIT ${size} OFFSET ${(page-1)*size}
  )
  SELECT (SELECT count(*)::int FROM peers) AS total,
   (SELECT json_agg(p ORDER BY outgoing DESC,id) FROM page p) AS neighbors,
   (SELECT json_agg(d ORDER BY src,dst,kind) FROM direct d WHERE neighbor IN (SELECT id FROM page)) AS edges`,
   publicRoot?[viewer,id,id]:[viewer,id]);
 const {total,neighbors,edges}=rows[0];
 return {page,total,more:total>page*size,groups:groupEdges(id,neighbors??[],edges??[],!publicRoot)};
}

export async function focus(db:Db,id:string,f:ReturnType<typeof filters>,access:Access,origins?:ReadonlySet<string>,two=false){
 if(f.cursor&&!uuid.test(f.cursor))throw new BadQuery();
 const {source,args}=await discoveryScope(db,f,access,origins);
 // Follow feeds use public revisions even for authenticated readers. Deleted
 // results in an admin list are recoverable records, not graph endpoints.
 const roots=`SELECT ${rootFields('$8')},r.content->>'topic' AS topic,r.content->>'tags' AS tags
   ${source} AND a.deleted_at IS NULL`;
 const star=starFields;
 // Reuse the authorized endpoints in this snapshot. Never follow an unfiltered ID.
 const second=two?`, (SELECT json_agg(s) FROM (
   SELECT DISTINCT ON (r.asset) r.asset AS id,r.title,r.kind AS type,r.mine,v.asset AS via,v.title AS via_title
   FROM (SELECT origin AS via,destination AS target FROM authorized UNION ALL SELECT destination,origin FROM authorized) e
   JOIN roots r ON r.asset=e.target JOIN roots v ON v.asset=e.via
   WHERE e.via IN (SELECT neighbor FROM direct) AND e.target<>$9 AND e.target NOT IN (SELECT neighbor FROM direct)
   ORDER BY r.asset,v.asset LIMIT 13
 ) s) AS second`:'';
 const {rows}=await db.query<{center:Star;second?:Star[];neighbors:Star[];edges:Link[];similar:(Star&{reason:string})[]}>(`
  ${visibleNodes(roots)}, ${direct('$8','$9',two)}, page AS (
   SELECT ${star} FROM roots WHERE asset IN (SELECT neighbor FROM direct)
    AND ($10::uuid IS NULL OR asset>$10) ORDER BY asset LIMIT $11
  ), suggestions AS (
   SELECT r.asset AS id,r.title,r.kind AS type,r.mine,
    CASE WHEN r.topic<>'' AND r.topic=c.topic THEN '同主题'
     WHEN EXISTS(SELECT 1 FROM regexp_split_to_table(lower(r.tags),'[,，、]') tag
     JOIN regexp_split_to_table(lower(c.tags),'[,，、]') other ON btrim(tag)=btrim(other) WHERE btrim(tag)<>'')
     THEN '共同标签' END AS reason
   FROM roots r JOIN roots c ON c.asset=$9
   WHERE r.asset<>c.asset AND r.asset NOT IN (SELECT neighbor FROM direct)
  )
  SELECT (SELECT row_to_json(x) FROM (SELECT ${star} FROM roots WHERE asset=$9) x) AS center,
   (SELECT json_agg(p ORDER BY id) FROM page p) AS neighbors,
   (SELECT json_agg(d ORDER BY src,dst,kind) FROM direct d
    WHERE neighbor IN (SELECT id FROM page ORDER BY id LIMIT $12)) AS edges,
   (SELECT json_agg(s) FROM (SELECT * FROM suggestions WHERE reason IS NOT NULL ORDER BY id LIMIT 3) s) AS similar${second}`,
  [...args,access.viewer??null,id,f.cursor||null,f.limit+1,f.limit]);
 const {center,neighbors,edges,similar}=rows[0];
 if(!center)return null;
 const groups=groupEdges(id,(neighbors??[]).slice(0,f.limit),edges??[]);
 return {center,groups,...(two?{second:(rows[0].second??[]).slice(0,12),second_more:(rows[0].second?.length??0)>12}:{}),similar:similar??[],next_cursor:neighbors?.length>f.limit?groups.at(-1)!.id:null};
}
function groupEdges(id:string,neighbors:Star[],edges:Link[],manage=false){
 const groups:FocusGroup[]=neighbors.map(star=>({...star,edges:[]}));
 const byId=new Map(groups.map(g=>[g.id,g]));
 for(const edge of edges){
  const out=edge.origin===id;
  const link:FocusEdge={kind:edge.kind,direction:out?'out':'in',source:edge.kind==='inline'?'正文':edge.kind==='material'?'资料':'手动关联'};
  if(manage&&out&&edge.mine&&edge.kind!=='inline'&&edge.kind!=='material')link.manage=edge;
  if(edge.src.startsWith('d:')){
   link.source=edge.source;link.href=docURL(edge.origin,edge.src.slice(2));
  }
  if(edge.dst.startsWith('d:')){
   link.target=edge.target;link.targetHref=docURL(edge.destination,edge.dst.slice(2));
  }
  byId.get(out?edge.destination:edge.origin)!.edges.push(link);
 }
 return groups;
}
