import type {Db} from '../db.js';
import {collectionState,databaseTime,ledger,midnight,visitPages,type VisitPage} from './visit-store.js';

const day=86400000;
// Persistent IDs. Append new categories only. Zero is the independent site-wide total.
const scopes:VisitPage[]=['home','discover','workspace','asset','author','favorites','create','edit','import','document','newDocument'];
const dateOf=(start:number)=>new Date(start+28800000).toISOString().slice(0,10);
const rowId=(date:string,scope:number)=>date.replaceAll('-','')+'-0000-4000-8000-'+String(scope).padStart(12,'0');
type Counts={guests:number,users:number,views:number};
type DailyRow=Counts & {date:string,scope:number,partial:boolean};

// Never infer coverage from a configured start date alone. A restart, missed
// probe or disabled gate breaks the continuous observation interval.
export class Coverage {
  private since=Infinity;
  private last=-Infinity;
  observe(time:number,active:boolean){
    if(!active)this.since=Infinity;
    else if(time<this.last||time-this.last>90000||!Number.isFinite(this.since))this.since=time;
    this.last=time;
  }
  covers(start:number){return this.since<=start&&this.last>=start+day;}
}

async function settle(db:Db,start:number,coverage:Coverage){
  return db.serialized!(ledger,async conn=>{
    // Same transaction lock as ads_retention.prune(). Retry on the next tick
    // if maintenance is busy. No changes to maintenance roles or privileges.
    if(!(await conn.query<{held:boolean}>('SELECT pg_try_advisory_xact_lock(23993001) AS held')).rows[0].held)return;
    const now=+(await databaseTime(conn));
    if(start>=midnight(now)||start+day<=now-30*day)return;
    const date=dateOf(start);
    if((await conn.query('SELECT 1 FROM ads_ext_visit_daily WHERE id=$1',[rowId(date,0)])).rows.length)return;
    const {rows}=await conn.query<Counts & {page:VisitPage|null}>(`SELECT page,
      count(DISTINCT subject) FILTER(WHERE kind='guest')::int AS guests,
      count(DISTINCT subject) FILTER(WHERE kind='user')::int AS users,count(*)::int AS views
      FROM ads_ext_visit_events WHERE created_at >= $1 AND created_at < $2
      AND page=ANY($3::text[]) AND kind IN ('guest','user') AND subject IS NOT NULL
      GROUP BY GROUPING SETS ((),(page))`,[new Date(start),new Date(start+day),scopes]);
    const partial=start<now-30*day||!coverage.covers(start);
    if(partial&&!rows.some(row=>row.views))return;
    for(const row of rows){
      const scope=row.page===null?0:scopes.indexOf(row.page)+1;
      await conn.query(`INSERT INTO ads_ext_visit_daily(id,visit_day,scope,guests,users,views,partial)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,[rowId(date,scope),date,scope,row.guests,row.users,row.views,partial]);
    }
  });
}

export async function rollupVisits(db:Db,coverage:Coverage){
  const now=+(await databaseTime(db)),today=midnight(now);
  coverage.observe(now,(await collectionState(db,now)).active);
  // Probe the time index once per candidate day. Oldest first, one short
  // transaction per day, including any surviving fragment at the retention edge.
  const pending=await db.query<{age:number}>(`SELECT age FROM generate_series(1,30) AS days(age)
    WHERE NOT EXISTS(SELECT 1 FROM ads_ext_visit_daily WHERE visit_day=$1::date-age AND scope=0)
      AND (age=1 OR EXISTS(SELECT 1 FROM ads_ext_visit_events WHERE
        created_at >= $2::timestamptz-age*interval '24 hours' AND
        created_at < $2::timestamptz-(age-1)*interval '24 hours'))
    ORDER BY age DESC`,[dateOf(today),new Date(today)]);
  for(const {age} of pending.rows)await settle(db,today-age*day,coverage);
}

export function validBefore(value:unknown):value is string|null {
  if(value===null)return true;
  if(typeof value!=='string'||!/^\d{4}-\d\d-\d\d$/.test(value))return false;
  const stamp=Date.parse(value+'T00:00:00+08:00');
  return Number.isFinite(stamp)&&dateOf(stamp)===value&&stamp<=midnight(Date.now());
}

export async function dailyVisits(db:Db,before:string|null){
  const today=midnight(+(await databaseTime(db)));
  const end=before?Math.min(today,Date.parse(before+'T00:00:00+08:00')):today;
  const first=dateOf(end-30*day);
  const {rows}=await db.query<DailyRow>(`SELECT to_char(visit_day,'YYYY-MM-DD') AS date,scope,guests,users,views,partial
    FROM ads_ext_visit_daily WHERE visit_day >= $1 AND visit_day < $2
    ORDER BY visit_day DESC,views DESC,scope`,[first,dateOf(end)]);
  const earlier=await db.query('SELECT 1 FROM ads_ext_visit_daily WHERE visit_day<$1 AND scope=0 LIMIT 1',[first]);
  const items=Array.from({length:30},(_,i)=>{
    const date=dateOf(end-(i+1)*day);
    const group=rows.filter(row=>row.date===date);
    const total=group.find(row=>row.scope===0);
    if(!total)return {date,status:'missing',guests:null,users:null,views:null,visitors:null,pages:[]};
    const {guests,users,views,partial}=total;
    const pages=group.filter(r=>r.scope>0&&r.scope<=scopes.length).map(r=>{
      const page=scopes[r.scope-1];
      return {page,label:visitPages[page],views:r.views,visitors:r.guests+r.users};
    });
    return {date,status:partial?'partial':'complete',guests,users,views,visitors:guests+users,pages};
  });
  return {items,next:earlier.rows.length?first:null};
}

// Owned by the native server process; createApp fixtures do not start timers.
export function visitScheduler(db:Db){
  const coverage=new Coverage();
  let timer:NodeJS.Timeout|undefined,running:Promise<void>|undefined,closed=false;
  function tick(){
    if(closed||running)return;
    running=rollupVisits(db,coverage).catch(()=>{
      coverage.observe(Date.now(),false);
      console.error('Daily visit rollup deferred.');
    }).finally(()=>{running=undefined;});
  }
  return {
    start(){
      if(closed||timer)return;
      tick();
      timer=setInterval(tick,60000).unref();
    },
    async close(){
      closed=true;
      clearInterval(timer);
      await running;
    }
  };
}
