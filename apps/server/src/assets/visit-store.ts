import {digest} from '../identity/security.js';
import {lstatSync,readFileSync} from 'node:fs';
import type {Db} from '../db.js';

export const visitPages = {
  home:'宣传首页',discover:'发现',workspace:'我的资产',asset:'资产详情',author:'作者主页',
  favorites:'收藏',create:'新建资产',edit:'编辑资产',import:'导入资料',document:'阅读子文档',newDocument:'新建子文档'
} as const;
export type VisitPage = keyof typeof visitPages;
type Visit = {id:string,kind:'guest'|'user',subject:string,page:VisitPage};
export type Collection = {active:boolean,start:string|null,reason:'off'|'expired'|'retention'|'limit'|null};

export const retentionIO={lstatSync,readFileSync};
function heartbeat(uid:number,now:number) {
  const directory='/run/aidatastory-retention', file=directory+'/ok';
  if(!Number.isSafeInteger(uid)||uid<=0||!process.getuid||uid===process.getuid())return 0;
  try {
    const dir=retentionIO.lstatSync(directory), stat=retentionIO.lstatSync(file);
    if(!dir.isDirectory()||dir.uid!==uid||(dir.mode&0o7777)!==0o755||
       !stat.isFile()||stat.uid!==uid||stat.nlink!==1||(stat.mode&0o7777)!==0o644||stat.size!==30)return 0;
    const match=/^visit-retention-v1 (\d{10})\n$/.exec(retentionIO.readFileSync(file,'latin1'));
    const time=Number(match?.[1])*1000;
    return time<=now&&now-time<600000&&Math.abs(stat.mtimeMs-time)<=2000&&stat.mtimeMs<=now?time:0;
  }catch{return 0;}
}

export const visitPolicy = {
  status():Collection {
    const {ADS_VISIT_GC_UID:uid='',ADS_VISIT_START:from='',ADS_VISIT_UNTIL:to,ADS_VISIT_CONTINUOUS:continuous}=process.env;
    const now=Date.now(),start=/^\d{10}$/.test(from)&&Number(from)*1000<=now?new Date(Number(from)*1000).toISOString():null;
    const finite=continuous===undefined&&to!==undefined&&/^\d{10}$/.test(to)&&to>from;
    const ongoing=continuous==='1'&&to===undefined;
    if(!start||!/^\d+$/.test(uid)||(!finite&&!ongoing))return {active:false,start,reason:'off'};
    if(finite&&now>=Number(to)*1000)return {active:false,start,reason:'expired'};
    if(!heartbeat(Number(uid),now))return {active:false,start,reason:'retention'};
    return {active:true,start,reason:null};
  }
};
export function collectionEnabled(){return visitPolicy.status().active;}
export const ledger='ads_ext_visit_events';
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const midnight=(time:number)=>Math.floor((time+28800000)/86400000)*86400000-28800000;

// Millisecond precision and a shared database clock keep the exclusive snapshot
// boundary stable even across processes. The maintenance signal is rounded down
// to database seconds, so rows expiring between two sweeps are not overdue yet.
export async function databaseTime(conn:Db){
  return (await conn.query<{stamp:Date}>("SELECT date_trunc('milliseconds',clock_timestamp()) AS stamp")).rows[0].stamp;
}

export async function collectionState(conn:Db,now:number){
  const policy=visitPolicy.status();
  if(!policy.active)return policy;
  const signal=heartbeat(Number(process.env.ADS_VISIT_GC_UID),Date.now());
  if(!signal||Math.abs(now-Date.now())>2000)return {...policy,active:false,reason:'retention'} as const;
  const [gate]=(await conn.query<{overdue:boolean,full:boolean}>(`SELECT
    EXISTS(SELECT 1 FROM ads_ext_visit_events WHERE created_at IS NULL OR created_at < $1 OR created_at > $2) AS overdue,
    EXISTS(SELECT 1 FROM ads_ext_visit_events WHERE created_at >= $3 OFFSET 99999) OR
    EXISTS(SELECT 1 FROM ads_ext_visit_events WHERE created_at >= $4 OFFSET 599) AS full`,
    [new Date(signal-720*3600000),new Date(now+2000),new Date(midnight(now)),new Date(now-60000)])).rows;
  if(gate.overdue)return {...policy,active:false,reason:'retention'} as const;
  if(gate.full)return {...policy,active:false,reason:'limit'} as const;
  return policy;
}

export async function recordVisit(db:Db,event:Visit,valid:()=>boolean,token:string):Promise<boolean>{
  const {id,kind,subject,page}=event;
  if(!uuid.test(id)||!Object.hasOwn(visitPages,page)||
     !(kind==='guest'?/^[0-9a-f]{64}$/.test(subject):kind==='user'&&uuid.test(subject)))throw Error('Invalid visit');
  if(!collectionEnabled()||!db.serialized)throw Error('Collection paused');
  return db.serialized(ledger,async conn=>{
    if((await conn.query('SELECT id FROM ads_ext_visit_events WHERE id=$1',[id])).rows.length)return false;
    const now=await databaseTime(conn);
    const state=await collectionState(conn,+now);
    if(state.reason==='limit')throw new RangeError('Site visit limit');
    if(!state.active)throw Error('Collection paused');
    const recent=await conn.query(`SELECT 1 FROM ads_ext_visit_events
      WHERE created_at >= $1 AND kind=$2 AND subject=$3 LIMIT 1 OFFSET 59`,[new Date(+now-60000),kind,subject]);
    if(recent.rows.length)throw new RangeError('Visitor limit');
    if(!collectionEnabled()||!valid())throw Error('Collection paused');
    if((kind==='user')!==Boolean(token))throw Error('Identity changed');
    const inserted=await conn.query(`INSERT INTO ads_ext_visit_events(id,kind,subject,page,created_at)
      SELECT $1,$2,$3,$4,$5 WHERE $2='guest' OR EXISTS(
        SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id
        WHERE s.token_hash=$6 AND u.id::text=$3 AND s.expires_at>clock_timestamp() AND u.disabled_at IS NULL)
      RETURNING id`,[id,kind,subject,page,now,digest(token)]);
    if(!inserted.rows.length)throw Error('Identity changed');
    // A blocked INSERT can outlive consent or the session. This last read
    // uses a fresh READ COMMITTED statement snapshot and wall clock, not now().
    if(kind==='user'){
      const active=await conn.query(`SELECT 1 FROM sessions s JOIN users u ON u.id=s.user_id
        WHERE s.token_hash=$1 AND u.id=$2 AND s.expires_at>clock_timestamp() AND u.disabled_at IS NULL`,
        [digest(token),subject]);
      if(!active.rows.length)throw Error('Session expired');
    }
    // Last synchronous decision in the transaction. Throwing rolls back the row.
    if(!collectionEnabled()||!valid())throw Error('Collection paused');
    return true;
  });
}
