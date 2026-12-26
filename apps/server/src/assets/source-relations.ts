import type {Db} from '../db.js';
import {uuid,type Form} from './model.js';
import {invalid,only,SourceError} from './source-reader.js';

const verbs={依赖:'depends',调用:'calls',替代:'alternative',depends:'depends',calls:'calls',replaces:'alternative'} as const;
type Kind=typeof verbs[keyof typeof verbs];
type Statement={kind:Kind;name:string;evidence:string};
type Target={target:string;title:string;targetRevision:string;mine:boolean;kind:Kind|null;shared:boolean|null};
const absent=():never=>{throw new SourceError(404,'内容不存在或已不可访问。');};
const stale=():never=>{throw new SourceError(409,'关系依据或访问权限已变化，请重新查看。');};

// Require a complete affirmative statement. Ignore fenced examples, guesses,
// inverse statements and mere mentions; similar() never feeds this matcher.
function statements(body:string){
 const results:Statement[]=[];
 let fence='';
 for(const line of body.split(/\r?\n/)){
  const block=/^\s*(```|~~~)/.exec(line);
  if(block){if(!fence)fence=block[1];else if(fence===block[1])fence='';continue;}
  if(fence||/^ {4}|^\t/.test(line))continue;
  for(const raw of line.split(/[。；;]/u)){
   const evidence=raw.trim().replace(/^[-*+]\s+/,'');
   if(!evidence||evidence.length>160)continue;
   const match=/^(?:本(?:流程|工具|技能|助手)\s*)?(依赖|调用|替代|depends(?= on )|calls\b|replaces\b)(?: on )?\s*[:：]?\s*[《“「]?([\p{L}\p{N}_. +|｜-]{2,120}?)[》”」]?\.?$/iu.exec(evidence);
   if(!match)continue;
   const kind=verbs[match[1].toLowerCase() as keyof typeof verbs];
   results.push({kind,name:match[2].trim().toLowerCase(),evidence});
   if(results.length===100)return results;
  }
 }
 return results;
}

export async function reviewRelations(db:Db,owner:string,form:Form,confirm=false){
 only(form,confirm?['asset','target','kind','revision','targetRevision','confirm']:['asset']);
 const {asset,target,kind,revision,targetRevision}=form;
 if(typeof asset!=='string'||!uuid.test(asset))invalid();
 if(confirm&&(form.confirm!==true||![target,revision,targetRevision].every(x=>typeof x==='string'&&uuid.test(x))
  ||!Object.values(verbs).includes(kind as Kind)))invalid('请明确确认一条当前的关系建议。');
 if(confirm){
  // Acquire locks in a stable order and re-evaluate both endpoints inside this transaction.
  await db.query(`SELECT a.id FROM assets a JOIN users u ON u.id=a.owner_id
   WHERE a.id=ANY($1::uuid[]) AND (a.owner_id=$2 OR a.published_revision_id IS NOT NULL)
   AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL ORDER BY a.id FOR SHARE OF a,u`,[[asset,target],owner]);
 }
 const root=(await db.query<{title:string;revision:string;body:string}>(`SELECT r.content->>'title' title,r.id revision,
  concat_ws(E'\\n',r.content->>'body',r.content->>'dependencies',r.content->>'workflow') body
  FROM assets a JOIN users u ON u.id=a.owner_id JOIN asset_revisions r ON r.asset_id=a.id AND r.id=a.working_revision_id
  WHERE a.id=$1 AND a.owner_id=$2 AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL`,[asset,owner])).rows[0];
 if(!root)return absent();
 const lines=statements(root.body);
 const {rows}=await db.query<Target>(`SELECT a.id target,r.content->>'title' title,r.id "targetRevision",a.owner_id=$1 mine,l.kind,l.shared
  FROM assets a JOIN users u ON u.id=a.owner_id
  JOIN asset_revisions r ON r.asset_id=a.id AND r.id=CASE WHEN a.owner_id=$1 THEN a.working_revision_id ELSE a.published_revision_id END
  LEFT JOIN asset_links l ON l.owner_id=$1 AND l.src='a:'||$2::uuid AND l.dst='a:'||a.id AND l.kind IN ('depends','calls','alternative')
  WHERE a.id<>$2 AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND u.disabled_at IS NULL
   AND (l.kind IS NOT NULL OR lower(r.content->>'title')=ANY($3::text[])
    OR EXISTS(SELECT 1 FROM regexp_split_to_table(lower(r.content->>'title'),'[|｜]') name WHERE btrim(name)=ANY($3::text[])))
  ORDER BY a.id,l.kind`,[owner,asset,lines.map(l=>l.name)]);
 const aliases=new Map<string,Map<string,Target>>();
 for(const peer of rows){
  for(const value of [peer.title,...peer.title.split(/[|｜]/)]){
   const key=value.toLowerCase().trim();
   if(!aliases.has(key))aliases.set(key,new Map());
   aliases.get(key)!.set(peer.target,peer);
  }
 }
 const entry=(peer:Target,k:Kind,evidence:string)=>({
  target:peer.target,title:peer.title,kind:k,evidence,direction:'out',revision:root.revision,targetRevision:peer.targetRevision,
  href:(peer.mine?'/workspace/':'/assets/')+peer.target
 });
 const candidates=new Map<string,ReturnType<typeof entry>>();
 for(const line of lines){
  const names=aliases.get(line.name);
  if(names?.size!==1)continue;
  const [peer]=names.values();
  candidates.set(peer.target+line.kind,entry(peer,line.kind,line.evidence));
 }
 const confirmed=rows.flatMap(peer=>{
  if(!peer.kind)return [];
  const key=peer.target+peer.kind;
  const evidence=candidates.get(key)?.evidence||'已手动确认，当前版本没有匹配原句';
  candidates.delete(key);
  return [{...entry(peer,peer.kind,evidence),shared:!!peer.shared,status:'confirmed'}];
 });
 const suggested=[...candidates.values()].map(c=>({...c,status:'suggested'}));
 if(confirm){
  const matches=(item:ReturnType<typeof entry>)=>item.target===target&&item.kind===kind&&item.revision===revision&&item.targetRevision===targetRevision;
  if(!confirmed.some(matches)){
   const selected=suggested.find(matches);
   if(!selected)return stale();
   const saved=await db.query(`INSERT INTO asset_links(owner_id,src,dst,kind,shared) VALUES($1,$2,$3,$4,false)
    ON CONFLICT(src,dst,kind) DO NOTHING RETURNING kind`,[owner,'a:'+asset,'a:'+target,kind]);
   if(!saved.rows.length)return stale();
   await db.query(`UPDATE relationship_suggestions SET state='ignored'
    WHERE owner_id=$1 AND asset_id=$2 AND target=$3 AND kind=$4 AND state='pending'`,[owner,asset,target,kind]);
   confirmed.push({...selected,shared:false,status:'confirmed'});
   suggested.splice(suggested.indexOf(selected),1);
  }
 }
 return {asset,title:root.title,suggested,confirmed};
}
