import type {Db} from '../db.js';
import {fail,labels} from './store.js';
import {fingerprint,source,type Context} from './relationship-source.js';

type RecordRow={
 id:string;target:string;title:string;state:string;scope:string;kind:string;chosen_kind:string|null;
 revision:string;target_revision:string;published:string;fingerprint:string;reviewed:string|null;
};
type Item={id:string;target:string;title:string;kind:string;scope:string;evidence?:string};
export const stale=()=>fail(409,'内容或授权已变化，请重新预览并分析。');

// Reconstruct quotes only for the author, from currently accessible content.
// A withdrawn target never contributes a title, a count or a review notice.
export async function decisions(db:Db,ctx:Context,id?:string){
 const {owner,asset}=ctx;
 const {rows}=await db.query<RecordRow>(`SELECT s.*,r.content->>'title' title,r.id published
  FROM relationship_suggestions s JOIN assets a ON a.id=s.target
  JOIN users u ON u.id=a.owner_id JOIN asset_revisions r ON r.asset_id=a.id AND r.id=a.published_revision_id
  WHERE s.owner_id=$1 AND s.asset_id=$2 AND s.state<>'ignored' AND ($3::uuid IS NULL OR s.id=$3)
  AND u.disabled_at IS NULL AND a.deleted_at IS NULL AND a.hidden_at IS NULL
  AND (s.state='pending' OR EXISTS (SELECT 1 FROM asset_links l WHERE l.owner_id=s.owner_id AND l.src='a:'||s.asset_id
   AND l.dst='a:'||s.target AND l.kind=s.chosen_kind))
  ORDER BY s.scope,s.id`,[owner,asset,id??null]);
 const pending:Item[]=[],review:Item[]=[],confirmed:Item[]=[];
 let scope='',current;
 for(const row of rows){
  if(scope!==row.scope){
   scope=row.scope;current=await source(db,ctx,scope);
  }
  const {id,target,title,kind}=row;
  const evidence=current?.clauses.find(t=>fingerprint(t)===row.fingerprint);
  if(row.state==='confirmed'){
   const item={id,target,title,scope,kind:row.chosen_kind!};
   if(!evidence&&row.reviewed!==(current?.revision??'removed'))review.push(item);
   else confirmed.push({...item,evidence});
  }else if(evidence&&row.revision===current?.revision&&row.published===row.target_revision&&evidence.includes(title)){
   pending.push({id,target,title,scope,kind,evidence});
  }
 }
 return {pending,review,confirmed};
}

export async function decide(db:Db,ctx:Context,id:string,action:string,chosen:string){
 const {pending,confirmed,review}=await decisions(db,ctx,id);
 const {owner,asset}=ctx;
 if(action==='review'){
  if(!review.length)return stale();
  const version=(await source(db,ctx,review[0].scope))?.revision??'removed';
  await db.query('UPDATE relationship_suggestions SET reviewed=$2 WHERE id=$1',[id,version]);
  return;
 }
 const [item]=pending;
 if(!item){
  if(action==='confirm'&&confirmed.length)return;
  return stale();
 }
 if(action==='ignore'){
  await db.query("UPDATE relationship_suggestions SET state='ignored' WHERE id=$1",[id]);
  return;
 }
 const kind=chosen||item.kind;
 if(!Object.hasOwn(labels,kind))return fail(400,'请选择有效关系。');
 // Use the existing outbound edge, without ever updating another link's sharing.
 await db.query(`INSERT INTO asset_links(owner_id,src,dst,kind,shared) VALUES($1,$2,$3,$4,false)
  ON CONFLICT(src,dst,kind) DO NOTHING`,[owner,'a:'+asset,'a:'+item.target,kind]);
 await db.query("UPDATE relationship_suggestions SET state='confirmed',chosen_kind=$2 WHERE id=$1",[id,kind]);
}
