import type {Db} from '../db.js';
import {randomUUID} from 'node:crypto';

// Writers hold identity:active-admins until commit. The sequence is never a JS number.
export async function appendEvent(tx:Db,kind:string,actor:string|null,data:{
 team?:string;member?:string;name?:string;asset?:string;revision?:string;membership?:string;
}={}){
 const id=kind==="create"?data.team!:randomUUID();
 await tx.query(`INSERT INTO ads_ext_team_events
 (id,seq,kind,actor_id,team_id,member_id,asset_id,revision_id,membership_id,team_name,created_at)
 SELECT $1,coalesce(max(seq),0)+1,$2,$3,$4,$5,$6,$7,$8,$9,clock_timestamp() FROM ads_ext_team_events`,
 [id,kind,actor,data.team??null,data.member??null,data.asset??null,data.revision??null,data.membership??null,data.name??null]);
 return id;
}
const marker="SELECT id FROM ads_ext_team_events WHERE kind='activation' AND seq>0";
export async function activate(db:Db){
 if(!db.serialized)throw Error('Activation requires transactions');
 const id=await db.serialized('identity:active-admins',async tx=>{
  const prior=await tx.query<{id:string}>(marker);
  if(prior.rows.length>1)throw Error('Invalid activation history');
  return prior.rows[0]?.id??await appendEvent(tx,'activation',null);
 });
 if((await db.query(marker)).rows[0]?.id!==id)throw Error('Activation failed');
}

export const seats=`SELECT m.id,m.member_id,m.team_id,t.team_name,u.user_code,u.nickname
 FROM ads_ext_team_events m JOIN users u ON u.id=m.member_id AND u.disabled_at IS NULL
 JOIN ads_ext_team_events t ON t.id=m.team_id AND t.kind='create'
 WHERE m.kind='assign' AND NOT EXISTS(SELECT FROM ads_ext_team_events newer
 WHERE newer.member_id=m.member_id AND newer.seq>m.seq)
 AND NOT EXISTS(SELECT FROM ads_ext_team_events stop WHERE stop.team_id=t.id AND stop.kind='disable')`;
export type Seat={id:string;member_id:string;team_id:string;team_name:string;nickname:string;user_code:string};
export async function seat(db:Db,id:string){
 return (await db.query<Seat>(seats+' AND m.member_id=$1',[id])).rows[0];
}
export async function removeSeat(tx:Db,id:string,actor:string){
 const current=await seat(tx,id);
 if(current)await appendEvent(tx,'remove',actor,{member:id,team:current.team_id});
}
// Correlated to assets a. A recreated membership has a new id even in the same team.
export const teamRevision=`(SELECT e.revision_id FROM ads_ext_team_events e
 JOIN (${seats}) author ON author.id=e.membership_id AND author.team_id=e.team_id
 JOIN (${seats}) reader ON reader.team_id=e.team_id
 WHERE e.asset_id=a.id AND e.kind='publish' AND author.member_id=a.owner_id AND reader.member_id=$1
 AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND a.published_revision_id IS NULL
 AND NOT EXISTS (SELECT FROM ads_ext_team_events later WHERE later.asset_id=e.asset_id AND later.seq>e.seq))`;
export const unshared=`NOT EXISTS (SELECT FROM ads_ext_team_events pub WHERE pub.asset_id=assets.id AND pub.kind='publish'
 AND NOT EXISTS (SELECT FROM ads_ext_team_events later WHERE later.asset_id=pub.asset_id AND later.seq>pub.seq))`;

// Immutable history matters even when the current revision no longer has the file.
export const protectedAsset=(alias:string,actor?:string)=>`((${alias}.type='skill' ${actor?
 `AND NOT (${alias}.owner_id=${actor} AND EXISTS(SELECT FROM asset_events p WHERE p.asset_id=${alias}.id AND p.kind='publish'))`:''}) OR EXISTS(
 SELECT FROM ads_ext_team_events h WHERE h.asset_id=${alias}.id AND h.kind='publish')
 OR EXISTS(SELECT FROM asset_revisions old WHERE old.asset_id=${alias}.id AND
 (old.content->'attachment'->>'access'='private' OR old.content->'attachments' @> '[{"access":"private"}]'::jsonb)))`;

// A reader grant and a publication must both survive for an old reference to resolve.
export const teamGrant=teamRevision.replace('SELECT e.revision_id','SELECT e.id::text || reader.id::text');

// Opaque version for already-rendered team details, search results and rosters.
// Never send another team's activity, size or identifiers to the browser.
export async function scopeStamp(db:Db,viewer:string){
 const {rows}=await db.query<{stamp:string}>(`WITH active AS (${seats})
 SELECT md5(string_agg(m.id::text,',' ORDER BY m.id)||
 (SELECT max(seq)::text FROM ads_ext_team_events WHERE team_id=s.team_id)) AS stamp
 FROM active s JOIN active m ON m.team_id=s.team_id
 WHERE s.member_id=$1 GROUP BY s.team_id`,[viewer]);
 return rows[0]?.stamp??'none';
}
