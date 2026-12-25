// Keep sort and interval expressions server-owned. Only use the revision visible to the reader.
export const queryHint='搜索最多 200 个字符、12 个关键词，请缩短后再试。';
export const tooLong=(q:string)=>Array.from(q).length>200||q.trim().split(/\s+/).length>12;
export const stateSql="CASE WHEN a.deleted_at IS NOT NULL THEN 'deleted' WHEN a.hidden_at IS NOT NULL THEN 'hidden' WHEN a.published_revision_id IS NOT NULL THEN 'public' ELSE a.working_status END";
const keys:Record<string,string>={
 title:"lower(coalesce(r.content->>'title',''))",topic:"coalesce(t.name,'')",
 type:'a.type::text',status:stateSql,updated:"to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD HH24:MI:SS.US')"
};
export const sorts=Object.keys(keys).flatMap(k=>[k,k+'_desc']).concat('old');
export function sortKey(sort:string){
 const name=sort==='old'?'updated':sort.replace(/_desc$/,'');
 return {key:Object.hasOwn(keys,name)?keys[name]:keys.updated,dir:sort.endsWith('_desc')||sort==='updated'?'DESC':'ASC'};
}
export const periods=['','7','30','90'];
export function recent(days:string,column:'a.updated_at'|'r.created_at'){
 return days&&periods.includes(days)?" AND "+column+" >= now() - interval '"+days+" days'":'';
}
export const tagSql=(param:'$5'|'$7', labels="r.content->>'tags'")=>
 `EXISTS (SELECT 1 FROM regexp_split_to_table(coalesce(${labels},''),'[,，、]') tag WHERE lower(btrim(tag))=${param})`;

export const publishedTagsSql=`coalesce((SELECT string_agg(tg.display_name, ', ' ORDER BY binding.position)
   FROM asset_revision_tags binding JOIN tags tg ON tg.id=binding.tag_id
   WHERE binding.revision_id=r.id AND binding.asset_id=a.id), r.content->>'tags')`;
