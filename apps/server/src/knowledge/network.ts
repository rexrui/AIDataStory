import {modelVersion} from '../discovery/concepts.js';
import {createHash} from 'node:crypto';
import type {Db} from '../db.js';
import {uuid} from '../assets/model.js';
import {BadQuery,discoveryScope,planSearch,type filters,type Access} from '../discovery/store.js';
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
  SELECT DISTINCT e.*,a.asset AS origin,b.asset AS destination,a.title AS source,b.title AS target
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
 const {rows}=await db.query<{nodes:Hit[];edges:Edge[];owned:Edge[]}>(`${visible('a.hidden_at IS NULL AND '+scope,!!publicRoot)},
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
type FocusEdge={provenance:'manual'|'inline'|'material';kind:Edge['kind'];direction:'in'|'out';source:string;href?:string;target?:string;targetHref?:string;manage?:Edge};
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
  ${visible('a.hidden_at IS NULL',publicRoot)},${direct('$1','$2')}, peers AS (
   SELECT neighbor,bool_or(origin=$2) AS outgoing FROM direct GROUP BY neighbor
  ), page AS (
   SELECT ${starFields},outgoing FROM peers JOIN roots ON asset=neighbor
   ORDER BY outgoing DESC,asset LIMIT ${size} OFFSET ${(page-1)*size}
  )
  SELECT (SELECT count(*)::int FROM peers) AS total,
   (SELECT json_agg(p ORDER BY outgoing DESC,id) FROM page p) AS neighbors,
   (SELECT json_agg(d ORDER BY src,dst,kind) FROM direct d WHERE neighbor IN (SELECT id FROM page)) AS edges`,
   publicRoot?[null,id,id]:[viewer,id]);
 const {total,neighbors,edges}=rows[0];
 return {page,total,more:total>page*size,groups:groupEdges(id,neighbors??[],edges??[],!publicRoot)};
}

export async function focus(db:Db,id:string,f:ReturnType<typeof filters>,access:Access,origins?:ReadonlySet<string>,two=false){
 const {cursor,limit,...filter}=f;
 const binding=[id,filter,access];
 const semantic=f.mode==='semantic';
 const after=cursor?decode(cursor,semantic?2:1):null;
 if(after&&semantic&&!['semantic','fulltext'].includes(after[2]))throw new BadQuery();
 const plan=planSearch(f,after?.[2]==='fulltext');
 if(after&&!uuid.test(after[1]))throw new BadQuery();
 const {source,args,labels}=await discoveryScope(db,f,access,origins,plan.groups);
 // Follow feeds use public revisions even for authenticated readers. Deleted
 // results in an admin list are recoverable records, not graph endpoints.
 const roots=`SELECT ${rootFields('$8')},r.id AS revision_id,r.content->>'topic' AS topic,${labels} AS tags
   ${source} AND (a.owner_id=$8 OR a.published_revision_id IS NOT NULL) AND a.deleted_at IS NULL AND a.hidden_at IS NULL`;
 const star=starFields+',revision_id';
 type Node=Star&{revision_id:string};
 const entry=(n:Node)=>({...n,href:assetHref(n.id,n.mine)});
 // Reuse the authorized endpoints in this snapshot. Never follow an unfiltered ID.
 const second=two?`, (SELECT json_agg(s) FROM (
   SELECT DISTINCT ON (r.asset) r.asset AS id,r.title,r.kind AS type,r.mine,r.revision_id,v.asset AS via,v.title AS via_title
   FROM (SELECT origin AS via,destination AS target FROM authorized UNION ALL SELECT destination,origin FROM authorized) e
   JOIN roots r ON r.asset=e.target JOIN roots v ON v.asset=e.via
   WHERE e.via IN (SELECT neighbor FROM direct) AND e.target<>$9 AND e.target NOT IN (SELECT neighbor FROM direct)
   ORDER BY r.asset,v.asset LIMIT 13
 ) s) AS second`:'';
 const {rows}=await db.query<{total:number;edge_count:number;center:Node;second?:Node[];neighbors:Node[];edges:Link[];similar:(Node&{reason:string})[]}>(`
  ${visibleNodes(roots)}, ${direct('$8','$9',two)}, page AS (
   SELECT ${star} FROM roots WHERE asset IN (SELECT neighbor FROM direct)
    AND ($10::uuid IS NULL OR asset>$10) ORDER BY asset LIMIT $11
  ), suggestions AS (
   SELECT r.asset AS id,r.title,r.kind AS type,r.mine,r.revision_id,
    CASE WHEN r.topic<>'' AND r.topic=c.topic THEN '同主题'
     WHEN EXISTS(SELECT 1 FROM regexp_split_to_table(lower(r.tags),'[,，、]') tag
     JOIN regexp_split_to_table(lower(c.tags),'[,，、]') other ON btrim(tag)=btrim(other) WHERE btrim(tag)<>'')
     THEN '共同标签' END AS reason
   FROM roots r JOIN roots c ON c.asset=$9
   WHERE r.asset<>c.asset AND r.asset NOT IN (SELECT neighbor FROM direct)
  )
  SELECT (SELECT count(DISTINCT neighbor)::int FROM direct) AS total,(SELECT count(*)::int FROM direct) AS edge_count,
   (SELECT row_to_json(x) FROM (SELECT ${star} FROM roots WHERE asset=$9) x) AS center,
   (SELECT json_agg(p ORDER BY id) FROM page p) AS neighbors,
   (SELECT json_agg(d ORDER BY src,dst,kind) FROM direct d
    WHERE neighbor IN (SELECT id FROM page ORDER BY id LIMIT $12)) AS edges,
   (SELECT json_agg(s) FROM (SELECT * FROM suggestions WHERE reason IS NOT NULL ORDER BY id LIMIT 3) s) AS similar${second}`,
  [...args,access.viewer??null,id,plan.metadata.pagination_reset?null:after?.[1]??null,limit+1,limit]);
 const {center,neighbors,edges,similar}=rows[0];
 if(!center)return null;
 const key=(mode?:string)=>signature([...binding,center.revision_id,...(semantic?[modelVersion,mode]:[])]);
 if(after&&after[0]!==key(after[2]))throw new BadQuery();
 const groups=groupEdges(id,(neighbors??[]).slice(0,limit).map(entry),edges??[]);
 return {...plan.metadata,center:entry(center),groups,total:rows[0].total,edge_count:rows[0].edge_count,
   ...(two?{second:(rows[0].second??[]).slice(0,12).map(entry),second_more:(rows[0].second?.length??0)>12}:{}),
   similar:(similar??[]).map(entry),next_cursor:neighbors?.length>limit?encode([key(plan.actual),groups.at(-1)!.id,...(semantic?[plan.actual!]:[])]):null};
}
function groupEdges(id:string,neighbors:Star[],edges:Link[],manage=false){
 const groups:FocusGroup[]=neighbors.map(star=>({...star,edges:[]}));
 const byId=new Map(groups.map(g=>[g.id,g]));
 for(const edge of edges){
  const out=edge.origin===id;
  const link:FocusEdge={provenance:provenance(edge.kind),kind:edge.kind,direction:out?'out':'in',source:edge.kind==='inline'?'正文':edge.kind==='material'?'资料':'手动关联'};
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

const provenance=(kind:Edge['kind'])=>kind==='inline'||kind==='material'?kind:'manual';
const assetHref=(id:string,mine:boolean)=>mine?'/workspace/'+id+'?read=1':'/assets/'+id;
const signature=(parts:unknown[])=>createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const encode=(parts:string[])=>Buffer.from(JSON.stringify(parts)).toString('base64url');
function decode(cursor:string,size:number):string[]{
 try{
   if(cursor.length>1200||!/^[\w-]+$/.test(cursor))throw new BadQuery();
   const parts=JSON.parse(Buffer.from(cursor,'base64url').toString());
   if(!Array.isArray(parts)||parts.length!==size+1||!parts.every(v=>typeof v==='string')||encode(parts)!==cursor)throw new BadQuery();
   return parts;
 }catch{throw new BadQuery();}
}

// Machine reads are narrower than workspace discovery. Select both endpoints
// in the same scope as show, including the working-status restriction on mine.
export async function manifestRelations(db:Db,id:string,revision:string,owner:string|undefined,limit:number,cursor?:string){
 const key=signature(['relations',id,revision,owner??null]);
 const after=cursor===undefined?null:decode(cursor,4);
 if(after&&(after[0]!==key||!uuid.test(after[1])||![after[2],after[3]].every(k=>/^[ad]:/.test(k)&&uuid.test(k.slice(2)))||
   !['inline','material',...Object.keys(labels)].includes(after[4])))throw new BadQuery();
 const roots=`SELECT ${rootFields('$1')},r.id AS revision_id
   FROM assets a JOIN users u ON u.id=a.owner_id
   JOIN asset_revisions r ON r.asset_id=a.id AND r.id=${owner?'a.working_revision_id':'a.published_revision_id'}
   WHERE a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL
   ${owner?"AND a.owner_id=$1 AND a.working_status='private'":''}`;
 type Row=Link&{neighbor:string;revision_id:string;title:string};
 const {rows:[result]}=await db.query<{valid:boolean;total:number;items:Row[]|null}>(`
   ${visibleNodes(roots)},${direct('$1','$2')}, page AS (
     SELECT d.*,r.revision_id,r.title FROM direct d JOIN roots r ON r.asset=d.neighbor
     WHERE $4::uuid IS NULL OR (neighbor,src,dst,d.kind)>($4::uuid,$5::text,$6::text,$7::text)
     ORDER BY neighbor,src,dst,d.kind LIMIT $8
   )
   SELECT EXISTS(SELECT 1 FROM roots WHERE asset=$2 AND revision_id=$3) AS valid,
     (SELECT count(*)::int FROM direct) AS total,
     (SELECT json_agg(p ORDER BY neighbor,src,dst,kind) FROM page p) AS items`,
   [owner??null,id,revision,...(after?.slice(1)??[null,null,null,null]),limit+1]);
 if(!result.valid)return null;
 const rows=result.items??[],last=rows[limit-1];
 const items=rows.slice(0,limit).map(e=>({
   kind:e.kind,direction:e.origin===id?'out':'in',source:provenance(e.kind),
   peer:{asset_id:e.neighbor,revision_id:e.revision_id,title:e.title,href:assetHref(e.neighbor,!!owner)},
   ...(e.src.startsWith('d:')?{source_document:{title:e.source,href:docURL(e.origin,e.src.slice(2))}}:{}),
   ...(e.dst.startsWith('d:')?{target_document:{title:e.target,href:docURL(e.destination,e.dst.slice(2))}}:{})
 }));
 return {items,total:result.total,next_cursor:rows.length>limit?encode([key,last.neighbor,last.src,last.dst,last.kind]):null};
}
