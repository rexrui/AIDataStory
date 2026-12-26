import {usageData,usageSql,type UsageRow} from './usage.js';
import {randomUUID} from 'node:crypto';
import type {Db} from '../db.js';
import {field,uuid} from '../assets/model.js';
import {digest} from '../identity/security.js';
import {esc} from '../identity/views.js';

export const visibleAsset=`a.deleted_at IS NULL AND a.hidden_at IS NULL AND a.published_revision_id IS NOT NULL
 AND EXISTS(SELECT 1 FROM users author WHERE author.id=a.owner_id AND author.disabled_at IS NULL)`;

// Lock account rows before the asset. An admin change must either wait for
// this transaction or become visible before we authorize the write.
export async function active(tx:Db,user:string,token:string,admin=false){
 const account=await tx.query(`SELECT id FROM users WHERE id=$1 AND disabled_at IS NULL
   AND (NOT $2::boolean OR role='admin') FOR SHARE`,[user,admin]);
 return !!account.rows.length && !!(await tx.query(`SELECT 1 FROM sessions WHERE user_id=$1
   AND token_hash=$2 AND expires_at>now()`,[user,digest(token)])).rows.length;
}
export async function lockPublic(tx:Db,id:string){
 const author=await tx.query(`SELECT u.id FROM users u JOIN assets a ON a.owner_id=u.id
  WHERE a.id=$1 AND u.disabled_at IS NULL FOR SHARE OF u`,[id]);
 return !!author.rows.length && !!(await tx.query(`SELECT 1 FROM assets a
   WHERE a.id=$1 AND ${visibleAsset} FOR SHARE`,[id])).rows.length;
}

const visibleComments=`FROM comments c JOIN users u ON u.id=c.user_id AND u.disabled_at IS NULL WHERE c.asset_id=$1`;
const starCount=`(SELECT count(*)::int FROM asset_stars s JOIN users u ON u.id=s.user_id AND u.disabled_at IS NULL WHERE s.asset_id=$1)`;
const commentCount=`(SELECT count(*)::int ${visibleComments})`;
const starred=`EXISTS(SELECT 1 FROM asset_stars WHERE asset_id=$1 AND user_id=$2)`;
const favorite=`EXISTS(SELECT 1 FROM favorites WHERE asset_id=$1 AND user_id=$2)`;
export type Summary={stars:number;starred:boolean;favorite:boolean;comments:number};
type Item={id:string;nickname:string;mine:boolean;body:string;stamp:string;time:string};
const fields=`c.id,u.nickname,c.user_id=$2 mine,c.body,
 to_char(c.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') stamp,
 to_char(c.created_at AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD HH24:MI') time`;
// A reserved record separator distinguishes server metadata from ordinary comment text.
function render(c:Item){
 const meta=/^\x1e【(一般评论|使用示例|配置问题|链接失效) · 公开修订 ([0-9a-f-]{36})】\n/.exec(c.body);
 const tag=meta?`<small title="${meta[1]} · 公开修订 ${meta[2]}">${meta[1]} · 公开修订 ${meta[2].slice(0,8)}</small>`:'';

 return `<article data-comment="${c.id}" tabindex="-1"><header><strong>${esc(c.nickname)}</strong>
  <time datetime="${c.stamp}">${c.time}</time>${c.mine?'<button type="button" data-delete>删除</button>':''}</header>
  ${tag}<p>${esc(meta?c.body.slice(meta[0].length):c.body)}</p>${c.mine?`<div hidden data-confirm-delete>删除这条评论？删除后无法恢复。
  <button type="button" data-cancel-delete>取消</button><button type="button" data-remove-comment>确认删除</button></div>`:''}</article>`;
}
export async function commentPage(db:Db,id:string,user?:string,cursor:unknown=''){
 if(typeof cursor!=='string')return null;
 const [stamp,key,...rest]=cursor.split('_');
 if(cursor&&(!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(stamp)||stamp.startsWith('0000')||
   !Number.isFinite(Date.parse(stamp))||new Date(stamp).toISOString().slice(0,19)!==stamp.slice(0,19)||!uuid.test(key)||rest.length))return null;
 const {rows}=await db.query<Item>(`SELECT ${fields} ${visibleComments}
   AND EXISTS(SELECT 1 FROM assets a WHERE a.id=$1 AND ${visibleAsset})
   ${cursor?'AND (c.created_at,c.id)<($3::timestamptz,$4::uuid)':''}
   ORDER BY c.created_at DESC,c.id DESC LIMIT 21`,[id,user??null,...(cursor?[stamp,key]:[])]);
 return renderComments(rows);
}
function renderComments(rows:Item[]){
 const last=rows[19];
 return {html:rows.slice(0,20).map(render).join(''),next:rows.length>20?last.stamp+'_'+last.id:''};
}

// One visibility check and one snapshot for counts, reader state, usage and
// the first page. Later pages revalidate visibility with their own cursor.
export async function detailSnapshot(db:Db,id:string,user?:string){
 const {rows:[row]}=await db.query<Summary&{items:Item[]|null;metrics:UsageRow}>(`
   SELECT ${starCount} stars,${starred} starred,${favorite} favorite,${commentCount} comments,
     (SELECT json_agg(item ORDER BY item.stamp DESC,item.id DESC) FROM (
       SELECT ${fields} ${visibleComments} ORDER BY c.created_at DESC,c.id DESC LIMIT 21
     ) item) items,
     (SELECT row_to_json(metrics) FROM (${usageSql}) metrics) metrics
   FROM assets a WHERE a.id=$1 AND ${visibleAsset}`,[id,user??null]);
 if(!row)return;
 const {items,metrics,...state}=row;
 return {state,comments:renderComments(items??[]),usage:usageData(metrics)};
}

export async function interact(tx:Db,id:string,user:string,f:Record<string,unknown>){
 const action=field(f,'action');
 const keys=['csrf','action',...(action==='comment'?['body','request_id','feedback','revision']:action==='delete-comment'?['comment_id']:[])];
 if(Object.keys(f).some(k=>!keys.includes(k)))return 400;
 const args=[id,user];
 if(action==='star'||action==='unstar'){
  await tx.query(action==='star'?'INSERT INTO asset_stars(asset_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING':
   'DELETE FROM asset_stars WHERE asset_id=$1 AND user_id=$2',args);
  return (await tx.query(`SELECT ${starCount} stars,${starred} starred`,args)).rows[0];
 }
 if(action==='favorite'||action==='unfavorite'){
  await tx.query(action==='favorite'?'INSERT INTO favorites(asset_id,user_id) VALUES($1,$2) ON CONFLICT DO NOTHING':
   'DELETE FROM favorites WHERE asset_id=$1 AND user_id=$2',args);
  return {favorite:action==='favorite'};
 }
 let html='';
 if(action==='comment'){
  let body=field(f,'body');
  if(!body||body.length>1000||/[\0\x1e]/.test(body))return 400;
  // One submission per account and asset. Legacy forms still get a fresh ID.
  const request=field(f,'request_id');
  if(Object.hasOwn(f,'request_id')&&!uuid.test(request))return 400;
  const cid=request?digest('comment:'+id+':'+user+':'+request).slice(0,32):randomUUID();
  const feedback=field(f,'feedback'),revision=field(f,'revision');
  if(Object.hasOwn(f,'feedback')||Object.hasOwn(f,'revision')){
   const labels={example:'使用示例',config:'配置问题',broken:'链接失效','':'一般评论'};
   if(!uuid.test(revision)||typeof f.feedback!=='string'||!Object.hasOwn(labels,feedback))return 400;
   // Bind feedback to the public revision under lockPublic; never load its files or working copy.
   body=`\x1e【${labels[feedback as keyof typeof labels]} · 公开修订 ${revision}】\n${body}`;
  }
  await tx.query(`INSERT INTO comments(asset_id,user_id,id,body) SELECT $1,$2,$3,$4 FROM assets WHERE id=$1 AND ($5::uuid IS NULL OR published_revision_id=$5)
   ON CONFLICT(id) DO NOTHING`,[id,user,cid,body,revision||null]);
  const item=(await tx.query<Item>(`SELECT ${fields} ${visibleComments} AND c.id=$3 AND c.user_id=$2`,[id,user,cid])).rows[0];
  if(!item||item.body!==body)return 409;
  html=render(item);
 }else if(action==='delete-comment'){
  const cid=field(f,'comment_id');
  if(!uuid.test(cid))return 400;
  const deleted=await tx.query('DELETE FROM comments WHERE asset_id=$1 AND user_id=$2 AND id=$3 RETURNING id',[id,user,cid]);
  if(!deleted.rows.length)return 409;
 }else return 400;
 const count=(await tx.query(`SELECT ${commentCount} comments`,[id])).rows[0];
 return {...count,html};
}
