import {protectedAsset} from '../assets/team-access.js';
import {createHmac,randomBytes} from 'node:crypto';
import type {Db} from '../db.js';
import {digest,equalHex} from '../identity/security.js';
import {fileList,type AssetType,type Content} from './model.js';

const secret=randomBytes(32);
export class ReviewUnavailable extends Error {}
const normalize=(s='')=>s.normalize('NFC').trim().replace(/\r\n?/g,'\n');
const name=(s='')=>normalize(s).toLowerCase().replace(/[\p{P}\p{Z}\s]+/gu,'');
const usable=(s:string)=>s&&!['未命名','未命名资产','新建资产','untitled'].includes(s);
const body=(c:Content)=>normalize(c.body);
const long=(s:string)=>Array.from(s.replace(/\s/g,'')).length>=32;
const files=(c:Content,own=true)=>fileList(c).filter(f=>own||f.access!=='private').map(f=>f.sha256).filter((v):v is string=>!!v&&/^[a-f0-9]{64}$/i.test(v));
function urls(c:Content){
 const exact:string[]=[],repos:string[]=[];
 for(const raw of [c.url,c.source]){
  if(!raw||!URL.canParse(raw))continue;
  const u=new URL(raw);
  if(!/^https?:$/.test(u.protocol)||u.username||u.password)continue;
  for(const k of [...u.searchParams.keys()])if(/^utm_|^(gclid|fbclid)$/i.test(k))u.searchParams.delete(k);
  if(u.hostname==='github.com'){
   const [org,repo,kind,ref,...path]=u.pathname.slice(1).split('/');
   if(!org||!repo)continue;
   const root=(org+'/'+repo.replace(/\.git$/i,'')).toLowerCase();
   repos.push(root);
   if(kind==='blob'&&ref&&path.join('/'))exact.push(root+'/'+ref+'/'+path.join('/')+u.search+u.hash);
  }else if(u.pathname!=='/'||u.search||u.hash)exact.push(u.href);
 }
 return {exact,repos};
}
function tokens(s:string){
 const list=normalize(s).toLowerCase().match(/\p{Script=Han}+|[\p{L}\p{N}]+/gu)??[];
 const terms=new Set<string>();
 for(const word of list){
  if(!/\p{Script=Han}/u.test(word)||word.length<2)terms.add(word);
  else for(let i=1;i<word.length;i++)terms.add(word.slice(i-1,i+1));
 }
 return terms;
}
function similar(a:Set<string>,b:Set<string>){
 if(!a.size||!b.size)return 0;
 let common=0;
 for(const s of a)if(b.has(s))common++;
 return 2*common/(a.size+b.size);
}
function keys(c:Content){
 const title=name(c.title),url=urls(c),text=body(c);
 const exact=[...files(c),...url.exact,...url.repos];
 if(text)exact.push(text);
 if(usable(title))exact.push(title);
 const words=tokens([c.title,c.summary,text.slice(0,800)].join(' '));
 return [...new Set([...exact.map(v=>'e'+digest(v)),...[...words].slice(0,128).map(v=>'w'+digest(v).slice(0,16))])];
}
export function compare(c:Content,other:Content,own:boolean){
 const reasons:string[]=[],a=body(c),b=body(other),url=urls(c),ref=urls(other);
 if(a&&a===b&&long(a))reasons.push('正文一致');
 if(files(c).some(f=>files(other,own).includes(f)))reasons.push('附件内容一致');
 if(url.exact.some(x=>ref.exact.includes(x)))reasons.push('来源文件或入口一致');
 if(reasons.length)return {level:'high',reasons} as const;
 const title=name(c.title),same=usable(title)&&title===name(other.title);
 const related=!!same||similar(tokens(c.title),tokens(other.title))>=.6||url.repos.some(x=>ref.repos.includes(x));
 if(a&&a===b)reasons.push('短正文相同');
 else if(long(a)&&long(b)&&similar(tokens(a),tokens(b))>=.78)reasons.push('正文内容相近');
 if(related&&similar(tokens(c.summary),tokens(other.summary))>=.65)reasons.push('名称或仓库相近且用途相似');
 if(same)reasons.push('名称相同');
 if(reasons.length)return {level:reasons.length===1&&same?'name':'possible',reasons} as const;
}

export async function indexRevision(db:Db,revision:string,content:Content){
 await db.query(`WITH indexed AS (
    INSERT INTO duplicate_index(revision,keys) VALUES ($1,$2) ON CONFLICT DO NOTHING
 ) DELETE FROM duplicate_pending WHERE revision=$1`,[revision,keys(content)]);
}

// Each background transaction claims one bounded batch. A request never
// drains a large backlog and never treats an incomplete review as a match-free result.
async function pendingBatch(db:Db,limit:number){
 const result=await db.query<{id:string;content:Content;current:boolean}>(`
   WITH batch AS (SELECT revision FROM duplicate_pending ORDER BY revision
      LIMIT $1 FOR UPDATE SKIP LOCKED)
   SELECT r.id,r.content,r.id IN(a.working_revision_id,a.published_revision_id) AS current
   FROM batch p JOIN asset_revisions r ON r.id=p.revision JOIN assets a ON a.id=r.asset_id`,[limit]);
 if(!result.rows.length)return 0;
 // Hidden current revisions can be restored. Their index keys are never
 // exposed: queries independently restrict visibility and author access.
 const rows=result.rows.map(r=>({id:r.id,keys:r.current?keys(r.content):null}));
 await db.query(`WITH batch AS (SELECT id,keys FROM jsonb_to_recordset($1::jsonb) x(id uuid,keys text[])),
    indexed AS (INSERT INTO duplicate_index(revision,keys) SELECT id,keys FROM batch WHERE keys IS NOT NULL ORDER BY id ON CONFLICT DO NOTHING)
    DELETE FROM duplicate_pending WHERE revision IN (SELECT id FROM batch)`,[JSON.stringify(rows)]);
 return rows.length;
}
const pending=async(db:Db)=>!!(await db.query('SELECT revision FROM duplicate_pending LIMIT 1')).rows.length;
export async function indexMissing(db:Db){
 if(!db.serialized)return ensureIndexed(db);
 while(await db.serialized('duplicate-index',tx=>pendingBatch(tx,512))===512){}
}
async function ensureIndexed(db:Db){
 if(!await pending(db))return;
 if((await db.query('SELECT revision FROM duplicate_pending LIMIT 1 OFFSET 64')).rows.length)throw new ReviewUnavailable();
 await pendingBatch(db,64);
 if(await pending(db))throw new ReviewUnavailable();
}
type Row={id:string;author:string;owner:string;version:number;type:AssetType;topic_name:string|null;content:Content;revision:string;visible:boolean;status:string};
const projection=`a.id,u.nickname AS author,a.owner_id AS owner,a.version,a.type,t.name AS topic_name,r.content,r.id AS revision,
 a.published_revision_id IS NOT DISTINCT FROM r.id AS visible,
 CASE WHEN a.published_revision_id=r.id THEN 'public' ELSE a.working_status END AS status`;
const join=`JOIN users u ON u.id=a.owner_id LEFT JOIN topics t ON t.id=r.content->>'topic'`;
const live='a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL';
function info(r:Row,user:string,admin:boolean){
 const own=r.owner===user;
 return {asset_id:r.id,type:r.type,title:r.content.title||'未命名资产',topic_name:r.topic_name,author:r.author,status:r.status,
  mine:own,...(admin?{version:r.version,revision_id:r.revision}:{}),...(own||r.visible?{summary:r.content.summary,href:(own?'/workspace/':'/assets/')+r.id}:{})};
}
async function candidates(db:Db,owner:string,id:string,c:Content,version:number,admin=false,viewer=owner,revision?:string){
 const terms=keys(c);
 if(!terms.length)return [];
 // Probe the GIN index separately. Multi-key estimates can otherwise turn
 // a rare match into a full revision join. Always recheck access in the join.
 const hits=await db.query<{revision:string}>('SELECT revision FROM duplicate_index WHERE keys && $1::text[]',[terms]);
 if(!hits.rows.length)return [];
 const result=await db.query<Row&{decision?:string;target?:string}>(`SELECT ${projection},d.operation AS decision,d.target
  FROM asset_revisions r JOIN assets a ON a.id=r.asset_id
  ${join}
  LEFT JOIN LATERAL (
    SELECT operation,target FROM duplicate_decisions
    WHERE first_id=least(a.id,$2::uuid) AND second_id=greatest(a.id,$2::uuid)
     AND first_version=CASE WHEN a.id<$2 THEN a.version ELSE $3 END
     AND second_version=CASE WHEN a.id<$2 THEN $3 ELSE a.version END
     AND (CASE WHEN a.id<$2 THEN first_revision ELSE second_revision END)=r.id
     AND (CASE WHEN a.id<$2 THEN second_revision ELSE first_revision END)=
       COALESCE($6::uuid,(SELECT working_revision_id FROM assets WHERE id=$2))
     AND operation IN ('ignore','primary') ORDER BY created_at DESC LIMIT 1
  ) d ON true
  WHERE ${live} AND r.id=ANY($4::uuid[]) AND (r.id=CASE WHEN a.owner_id=$1 OR ($5 AND NOT ${protectedAsset("a")}) THEN a.working_revision_id ELSE a.published_revision_id END
   OR ($5 AND r.id=a.published_revision_id)) AND a.id IS DISTINCT FROM $2::uuid
   AND d.operation IS DISTINCT FROM 'ignore' ORDER BY a.id,r.id`,[owner,id||null,version,hits.rows.map(row=>row.revision),admin,revision??null]);
 return result.rows.flatMap(row=>{
  const match=compare(c,row.content,admin||row.owner===owner);
  return match?[{...info(row,viewer,admin),...match,primary:row.target??null,revision:row.revision}]:[];
 }).sort((a,b)=>rank[a.level]-rank[b.level]);
}
const rank={high:0,possible:1,name:2};
export type Match=Omit<Awaited<ReturnType<typeof candidates>>[number],'revision'>;
export type Review={matches:Match[];confirmation?:string};
const present=({revision,...match}:Match&{revision:string})=>match;

// Lock before scanning so even a concurrent create using a different UUID
// observes the first commit. All callers doing writes run in a transaction.
export async function lockEvidence(db:Db,batch:Content[]){
 const strong=batch.flatMap(c=>[...files(c),...urls(c).exact,...(long(body(c))?[body(c)]:[])]);
 for(const key of [...new Set(strong.map(digest))].sort())
  await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['dup:'+key]);
}

export async function inspect(db:Db,owner:string,id:string,type:AssetType,content:Content,action:string,version:number,confirm='',write=false,actor=owner,docId=id):Promise<Review>{
 let rows;
 try{
  if(write)await lockEvidence(db,[content]);
  await ensureIndexed(db);
  // Decisions apply only to the exact saved versions, never to a new edit.
  let reviewedVersion=version;
  if(id&&action!=='read'){
   const same=await db.query(`SELECT 1 FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id
     WHERE a.id=$1 AND r.content=$2::jsonb`,[id,JSON.stringify(content)]);
   if(!same.rows.length)reviewedVersion=0;
  }
  rows=await candidates(db,owner,id,content,reviewedVersion,false,actor);
 }catch{throw new ReviewUnavailable();}
 const matches=rows.map(present);
 if(!rows.some(r=>r.level==='high'))return {matches};
 const stable={...content,attachment:undefined,attachments:fileList(content).map(({name,size,sha256,access})=>({name,size,sha256,access}))};
 const fingerprint=digest(JSON.stringify([actor,owner,id,docId,type,action,version,stable,rows.map(r=>[r.asset_id,r.revision,r.level,r.reasons])]));
 const sign=(expires:number)=>createHmac('sha256',secret).update(fingerprint+':'+expires).digest('hex');
 const now=Date.now();
 if(/^\d{13}\.[0-9a-f]{64}$/.test(confirm)){
  const expires=Number(confirm.slice(0,13));
  if(expires>now&&equalHex(sign(expires),confirm.slice(14)))return {matches};
 }
 const end=now+5*60000;
 return {matches,confirmation:end+'.'+sign(end)};
}

export async function duplicateGroups(db:Db,user:string,admin:boolean,cursor='',limit=20){
 await ensureIndexed(db);
 const items=[];
 let after=cursor;
 // Page by scanned assets, not by offset. An empty results page can still
 // have a continuation when duplicate groups are sparse.
 const page=await db.query<Row>(`WITH scope AS (
  SELECT a.* FROM assets a JOIN users u ON u.id=a.owner_id
  WHERE ${live} AND (a.owner_id=$1 OR ($2 AND NOT ${protectedAsset("a")})) AND ($3::uuid IS NULL OR a.id>$3)
  ORDER BY a.id LIMIT $4)
  SELECT ${projection} FROM scope a
  JOIN asset_revisions r ON (r.id=a.working_revision_id OR ($2 AND r.id=a.published_revision_id)) AND r.asset_id=a.id ${join}
  ORDER BY a.id,r.id`,[user,admin,cursor||null,limit+1]);
 const extra=[...new Set(page.rows.map(row=>row.id))][limit];
 for(const row of page.rows){
  if(row.id===extra)break;
  after=row.id;
  const matches=(await candidates(db,user,row.id,row.content,row.version,admin,user,row.revision))
   .filter(m=>!admin||m.asset_id>row.id).map(present);
  if(matches.length)items.push({...info(row,user,admin),matches});
 }
 return {items,next_cursor:extra?after:null};
}
