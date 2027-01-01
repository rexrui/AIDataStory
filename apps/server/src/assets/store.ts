import {guardName,reserveName} from './default-address.js';
import {protectedAsset,unshared} from './team-access.js';
import {indexRevision} from './duplicates.js';
import {publishedTagsSql,recent,sortKey,tagSql,stateSql} from './catalog.js';
import {legacyHits,normalizeRefs} from '../knowledge/store.js';
import {assetMatches,catalogConcepts,conceptMatch,titleBodyMatches} from '../knowledge/search.js';
import { randomUUID } from 'node:crypto';
import type { Db } from '../db.js';
import type { AssetType, Content } from './model.js';
import type { PlannedTag } from '../tags/store.js';

export async function insertTagBindings(db:Db,revisionId:string,assetId:string,bindings:PlannedTag[]){
  if(!bindings.length)return;
  const values:string[]=[];
  const params:unknown[]=[];
  bindings.forEach((b,i)=>{
    const n=i*7;
    // selected_id preserves the exact id the client chose (may be a pre-016 alias);
    // tag_id is the resolved current primary id.
    values.push(`($${n+1},$${n+2},$${n+3},$${n+4},$${n+5},$${n+6},$${n+7})`);
    params.push(revisionId,assetId,b.tagId,b.selectedId??b.tagId,b.ownerId,b.original,b.position);
  });
  // ON CONFLICT keeps replays and duplicate positions idempotent.
  await db.query(`INSERT INTO asset_revision_tags(revision_id,asset_id,tag_id,selected_id,owner_id,original,position)
    VALUES ${values.join(',')} ON CONFLICT DO NOTHING`,params);
}

const featuredExampleIds=[
  '4ebb77aa-f745-4c54-81a3-692f70c7491e', // 视频同款复刻 | Video Remix
  'aea25d30-041e-47d3-8060-51dc57cd1ace', // 品牌玩伴 | AI Brand Companion
  '5e96e7b0-6716-4280-bd08-5db7e9ac2ec6', // 视频精剪与拼接 | FFmpeg
];

export type Asset={user_code?:string;total?:number;id:string;type:AssetType;version:number;working_status:'draft'|'private';working_revision_id:string;published_revision_id:string|null;hidden_at:string|null;deleted_at?:string|null;content:Content;author?:string;owner?:string;updated?:string;topic_name?:string|null};
const projection='a.id,a.type,a.version,a.working_status,a.working_revision_id,a.published_revision_id,a.hidden_at,r.content';
export function assetStore(db:Db,origins?:ReadonlySet<string>){
  return {
    async deleted(id:string,actor:string){
      return (await db.query<Asset>(`SELECT ${projection},a.owner_id AS owner,u.user_code,u.nickname AS author,t.name AS topic_name,to_char(a.deleted_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS deleted_at
        FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id AND r.asset_id=a.id JOIN users u ON u.id=a.owner_id
        LEFT JOIN topics t ON t.id=r.content->>'topic' WHERE a.id=$1 AND a.deleted_at IS NOT NULL AND NOT ${protectedAsset("a","$2")} AND u.disabled_at IS NULL`,[id,actor])).rows[0];
    },
    async owned(owner:string,id?:string,filter:{blend?:boolean;q:string;status:string;type?:string;topic?:string;sort?:string;tag?:string;days?:string;page?:number;size?:number;includeDeleted?:boolean}={q:'',status:''}){
      const sort=filter.sort==='name'?'title':filter.sort||'updated';
      const {key,dir}=sortKey(sort);
      const order=(['updated','recent','old','updated_desc'].includes(sort)?'a.updated_at':key)+' '+(sort==='recent'?'DESC':dir)+',a.id';
      const where=`FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id AND r.asset_id=a.id
        LEFT JOIN topics t ON t.id=r.content->>'topic'
        WHERE a.owner_id=$1 AND (a.deleted_at IS NULL OR $3::boolean) AND ($2::uuid IS NULL OR a.id=$2)
        AND ($4::text='' OR ${stateSql}=$4)
        AND ($5::text='' OR a.type=$5)
        AND ($6::text='' OR t.id=$6 OR ($6='__unassigned' AND t.id IS NULL)) AND ($7='' OR ${tagSql('$7')}) ${recent(filter.days||'','a.updated_at')}`;
      const args=[owner,id??null,Boolean(filter.includeDeleted),filter.status,filter.type||'',filter.topic||'',filter.tag||''];
      const words=filter.q.toLowerCase().split(/\s+/).filter(Boolean);
      const groups=filter.blend?catalogConcepts(filter.q):[];
      const terms=[...new Set([...words,...groups.flat()])];
      const hits=await legacyHits(db,where,args,terms,origins);
      const literal=`NOT EXISTS (SELECT 1 FROM unnest($8::text[]) word WHERE NOT ${assetMatches('word','a.owner_id=$1','$9')})`;
      const {expanded}=conceptMatch('$9',titleBodyMatches('$9'));
      const match=groups.length?`(${literal} OR ${expanded})`:literal;
      const data=groups.length?JSON.stringify({...JSON.parse(hits),concepts:groups}):hits;
      return (await db.query<Asset>(`SELECT ${projection},(SELECT user_code FROM users WHERE id=a.owner_id) AS user_code,a.owner_id AS owner,count(*) OVER()::int AS total,t.name AS topic_name,a.deleted_at,to_char(a.updated_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') AS updated ${where}
        AND ${match}
        ORDER BY ${order} LIMIT $10 OFFSET $11`,[...args,words,data,filter.size??100,((filter.page??1)-1)*(filter.size??100)])).rows;
    },
    async examples(){
      // Fetch only public card fields, one per type, never editor bodies or attachment metadata.
      return (await db.query<{id:string;type:AssetType;title:string;summary:string;tags:string}>(`
        SELECT DISTINCT ON (a.type) a.id,a.type,r.content->>'title' AS title,
         coalesce(r.content->>'summary','') AS summary,coalesce(${publishedTagsSql},'') AS tags
        FROM assets a JOIN asset_revisions r ON r.id=a.published_revision_id AND r.asset_id=a.id
        JOIN users u ON u.id=a.owner_id
        WHERE a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL
        ORDER BY a.type,(a.id = ANY($1::uuid[])) DESC,r.created_at DESC,a.id`,[featuredExampleIds])).rows;
    },
    async visible(id?:string){
      return (await db.query<Asset>(`SELECT ${projection},a.owner_id AS owner,u.user_code,u.nickname AS author,t.name AS topic_name,to_char(r.created_at,'YYYY-MM-DD') AS updated FROM assets a JOIN asset_revisions r ON r.id=a.published_revision_id AND r.asset_id=a.id JOIN users u ON u.id=a.owner_id LEFT JOIN topics t ON t.id=a.published_topic_id
        WHERE a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL ${id?'AND a.id=$1':''} ORDER BY r.created_at DESC,a.id LIMIT 50`,id?[id]:[])).rows;
    },
    async create(owner:string,type:AssetType,content:Content,status:string,publish:boolean,id:string=randomUUID(),bindings:PlannedTag[]=[],plain=false){
      const rev=randomUUID();
      if(publish||status==='private'||content.experience)await reserveName(db,owner,id,type,content.title,undefined,!publish&&!!content.experience);
      else await guardName(db,owner,id,type,content.title);
      content=plain?{...content,refs:[],materials:[],bodyHtml:undefined}:await normalizeRefs(db,owner,content,origins);
      await db.query(`WITH a AS (INSERT INTO assets(id,owner_id,type,working_revision_id,published_revision_id,working_status,published_topic_id)
        VALUES($1,$2,$3,$4,CASE WHEN $5::boolean THEN $4::uuid ELSE NULL END,$6,CASE WHEN $5 THEN $7::jsonb->>'topic' ELSE NULL END) RETURNING id),
        r AS (INSERT INTO asset_revisions(id,asset_id,content) SELECT $4,id,$7::jsonb FROM a RETURNING id,asset_id)
        INSERT INTO asset_events(id,asset_id,revision_id,kind) SELECT $8,asset_id,id,'publish' FROM r WHERE $5`,[id,owner,type,rev,publish,status,JSON.stringify(content),randomUUID()]);
      await insertTagBindings(db,rev,id,bindings);
      await indexRevision(db,rev,content);
      return id;
    },
    async update(actor:string,id:string,expected:number,content:Content,status:string,publish:boolean,unpublish=false,restore=false,bindings:PlannedTag[]=[],preserveReferences=false){
      const rev=randomUUID();
      // A locked assistant patch retains the original rich text and reference IDs verbatim.
      if(content.experience===undefined&&!preserveReferences){
        const previous=(await db.query<{experience:Content['experience']}>("SELECT r.content->'experience' AS experience FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id WHERE a.id=$1 AND a.version=$2",[id,expected])).rows[0];
        if(previous?.experience)content={...content,experience:previous.experience};
      }
      const target=(await db.query<{type:string;owner_id:string}>(
        `SELECT type,owner_id FROM assets WHERE id=$1 AND (owner_id=$2 OR ($3::boolean AND deleted_at IS NOT NULL AND EXISTS (SELECT FROM users WHERE id=$2 AND role='admin' AND disabled_at IS NULL)))`,
        [id,actor,restore])).rows[0];
      if(target){
        if(publish||status==='private'||content.experience)
          await reserveName(db,target.owner_id,id,target.type,content.title,undefined,!publish&&!!content.experience);
        else await guardName(db,target.owner_id,id,target.type,content.title);
      }
      if(!preserveReferences)content=await normalizeRefs(db,actor,content,origins);
      const result=await db.query(`WITH a AS (UPDATE assets SET working_revision_id=$4,
        published_revision_id=CASE WHEN $5::boolean THEN $4::uuid WHEN $9::boolean THEN NULL ELSE published_revision_id END,
        published_topic_id=CASE WHEN $5 THEN $7::jsonb->>'topic' WHEN $9 THEN NULL ELSE published_topic_id END,
        working_status=$6,updated_at=now(),version=version+1,deleted_at=NULL
        WHERE id=$1 AND version=$3 AND (NOT $5 OR hidden_at IS NULL)
        AND (NOT ($5 OR $9 OR $10) OR ${unshared}) AND (CASE WHEN $10::boolean THEN deleted_at IS NOT NULL AND NOT ${protectedAsset("assets","$2")} AND
          EXISTS(SELECT 1 FROM users WHERE id=$2 AND role='admin' AND disabled_at IS NULL)
          AND EXISTS(SELECT 1 FROM users WHERE id=assets.owner_id AND disabled_at IS NULL)
          ELSE owner_id=$2 AND deleted_at IS NULL END) RETURNING id),
        r AS (INSERT INTO asset_revisions(id,asset_id,content) SELECT $4,id,$7::jsonb FROM a RETURNING id,asset_id),
        e AS (INSERT INTO asset_events(id,asset_id,revision_id,kind) SELECT $8,asset_id,id,CASE WHEN $5 THEN 'publish' ELSE 'withdraw' END FROM r WHERE $5 OR $9)
        SELECT id FROM r`,[id,actor,expected,rev,publish,status,JSON.stringify(content),randomUUID(),unpublish,restore]);
      if(result.rows.length>0){
        await insertTagBindings(db,rev,id,bindings);
        await indexRevision(db,rev,content);
      }
      return result.rows.length>0;
    },
    async removePublic(owner:string,id:string,expected:number,kind:'withdraw'|'delete',target:'draft'|'private'){
      const result=await db.query(`WITH a AS (UPDATE assets SET published_revision_id=NULL,published_topic_id=NULL,working_status=$4,updated_at=now(),
        deleted_at=CASE WHEN $5::text='delete' THEN now() ELSE deleted_at END,version=version+1
        WHERE id=$1 AND owner_id=$2 AND version=$3 AND deleted_at IS NULL AND ${unshared} RETURNING id,working_revision_id)
        INSERT INTO asset_events(id,asset_id,revision_id,kind) SELECT $6,id,working_revision_id,$5 FROM a RETURNING id`,[id,owner,expected,target,kind,randomUUID()]);
      return result.rows.length>0;
    },
  };
}
