import {dailyVisits,validBefore} from './visit-daily.js';
import {visitOrigin} from './visit-origin.js';
import {createHmac,randomBytes,randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import type {Profile} from '../identity/store.js';
import {page} from '../identity/views.js';
import {equalHex} from '../identity/security.js';
import {ledger,midnight,visitPages,collectionState,databaseTime,type VisitPage} from './visit-store.js';

type Context=(req:FastifyRequest)=>Promise<{actor?:Profile|null,csrf:string}>;
type Person={kind:'guest'|'user',subject:string};
type Snapshot={salt:string,start:Date,end:Date,csrf:string,keys:Map<string,Person>};
const root='/admin/analytics',day=86400000,limit=20;
const codes=Object.keys(visitPages);
const range=`FROM ads_ext_visit_events WHERE created_at >= $1 AND created_at < $2 AND
  page=ANY($3::text[]) AND kind IN ('guest','user') AND subject IS NOT NULL`;
const args=(s:Snapshot)=>[s.start,s.end,codes];
const expired=(s:Snapshot)=>Date.now()-s.end.getTime()>=900000||midnight(Date.now())!==midnight(s.end.getTime());
type Body=Record<string,unknown>;
const exact=(b:Body,...fields:string[])=>fields.every(k=>Object.hasOwn(b,k))&&Object.keys(b).length===fields.length+1;

async function summary(db:Db,s:Snapshot,days:number){
  const step=days===1?3600000:day;
  const trend=Array.from({length:days===1?24:days},(_,i)=>({time:new Date(+s.start+i*step),views:0}));
  const params=args(s);
  const [total]=(await db.query<{guests:number,users:number,views:number}>(`SELECT
    count(DISTINCT subject) FILTER(WHERE kind='guest')::int AS guests,
    count(DISTINCT subject) FILTER(WHERE kind='user')::int AS users,
    count(*)::int AS views ${range}`,params)).rows;
  const buckets=await db.query<{bucket:number,views:number}>(`SELECT
    floor(extract(epoch FROM (created_at-$1::timestamptz))*1000/$4)::int AS bucket,
    count(*)::int AS views ${range} GROUP BY 1`,[...params,step]);
  for(const {bucket,views} of buckets.rows)trend[bucket].views=views;
  const pages=(await db.query<{page:VisitPage,views:number,visitors:number}>(`SELECT page,
    count(*)::int AS views,count(DISTINCT (kind,subject))::int AS visitors ${range}
    GROUP BY page ORDER BY views DESC,page`,params)).rows.map(row=>({...row,label:visitPages[row.page]}));
  return {days,start:s.start,end:s.end,visitors:total.users+total.guests,...total,trend,pages,collection:await collectionState(db,+(await databaseTime(db)))};
}

async function visitors(db:Db,s:Snapshot,b:Body,offset:number,secret:Buffer){
  type Row=Person&{total:number,views:number,first:Date,last:Date,nickname:string|null,user_code:string|null};
  const {rows}=await db.query<Row>(`WITH selected AS (
    SELECT kind,subject,count(*)::int AS views,min(created_at) AS first,max(created_at) AS last,
      count(*) OVER()::int AS total ${range} AND ($4='all' OR kind=$4) AND ($5::text IS NULL OR page=$5)
    GROUP BY kind,subject ORDER BY last DESC,kind,subject LIMIT 20 OFFSET $6)
    SELECT selected.*,u.nickname,u.user_code FROM selected
    LEFT JOIN users u ON selected.kind='user' AND u.id::text=selected.subject
    ORDER BY last DESC,kind,subject`,[...args(s),b.kind,b.page,offset]);
  const items=rows.map(({kind,subject,nickname,user_code,views,first,last})=>{
    const key=createHmac('sha256',secret).update(s.salt+kind+subject).digest('base64url');
    if(s.keys.size>=2000)s.keys.delete(s.keys.keys().next().value!);
    s.keys.set(key,{kind,subject});
    const name=kind==='guest'?'游客 '+createHmac('sha256',secret).update(subject).digest('hex').slice(0,10):nickname||'已注销用户';
    return {key,kind,name,code:user_code,views,first,last};
  });
  return {total:rows[0]?.total??0,limit,offset,items};
}

async function trail(db:Db,s:Snapshot,person:Person,offset:number){
  const {rows}=await db.query<{page:VisitPage,time:Date,total:number}>(`SELECT page,created_at AS time,
    count(*) OVER()::int AS total ${range} AND kind=$4 AND subject=$5
    ORDER BY created_at,id LIMIT 20 OFFSET $6`,[...args(s),person.kind,person.subject,offset]);
  return {total:rows[0]?.total??0,limit,offset,items:rows.map(({page,time})=>({page,time,label:visitPages[page]}))};
}

export function adminAnalytics(app:FastifyInstance,db:Db,context:Context,origins:ReadonlySet<string>){
  const snapshots=new Map<string,Snapshot>();
  const secret=randomBytes(32);
  const prune=()=>{for(const [id,s] of snapshots)if(expired(s))snapshots.delete(id);};
  const timer=setInterval(prune,60000).unref();
  app.addHook('onClose',async()=>{clearInterval(timer);snapshots.clear();});
  const resources=['','/admin-analytics.css','/admin-analytics.mjs'];
  for(const path of resources)app.get(root+path,async(req,reply)=>{
    const {actor,csrf}=await context(req);
    if(!actor||actor.role!=='admin'||req.headers.authorization!==undefined)return reply.code(actor?403:401).send();
    if(path){
      const bytes=await readFile(new URL('../../../web'+path,import.meta.url));
      if((await context(req)).actor?.role!=='admin')return reply.code(403).send();
      return reply.type(path.endsWith('.css')?'text/css':'text/javascript').send(bytes);
    }
    return reply.type('text/html').send(page('访问监控',
      `<div id="admin-analytics" data-csrf="${csrf}"><p role="status">正在加载访问统计…</p></div>`,actor,csrf,
      `<link rel="stylesheet" href="${root}/admin-analytics.css"><script type="module" src="${root}/admin-analytics.mjs"></script>`,'analytics'));
  });

  for(const op of ['check','summary','visitors','trail','daily'])app.post(root+'/'+op,{bodyLimit:2048},async(req,reply)=>{
    const reject=(status:number,code?:string)=>reply.code(status).send({ok:false,code});
    const {actor,csrf}=await context(req);
    if(!actor)return reject(401,'SESSION');
    if(actor.role!=='admin'||req.headers.authorization!==undefined)return reject(403,'DENIED');
    if(!visitOrigin(req,origins))return reject(403,'ORIGIN');
    const b=req.body as Body;
    if(!req.headers['content-type']?.match(/^application\/json(?:;|$)/i)||!b||typeof b!=='object'||Array.isArray(b))return reject(400);
    if(typeof b.csrf!=='string'||!equalHex(csrf,b.csrf))return reject(403,'CSRF');
    if(op==='check')return exact(b)?{ok:true}:reject(400);

    try{
      if(op==='daily'){
        const before=b.before;
        if(!exact(b,'before')||!validBefore(before))return reject(400);
        const data=await read(conn=>dailyVisits(conn,before));
        const current=await context(req);
        if(current.actor?.role!=='admin'||current.actor.id!==actor.id||current.csrf!==csrf)return reject(403,'DENIED');
        return data;
      }
      prune();
      let result:unknown;
      let s:Snapshot;
      if(op==='summary'){
        if(!exact(b,'days')||![1,7,30].includes(b.days as number))return reject(400);
        const days=Number(b.days);
        // Capture the exclusive cut under the same lock as inserts, then release it before aggregation.
        const end=await db.serialized!(ledger,databaseTime);
        s={start:new Date(midnight(+end)-(days-1)*day),end,csrf,keys:new Map(),salt:randomUUID()};
        const snapshot=randomUUID();
        const data=await read(conn=>summary(conn,s,days));
        if(snapshots.size>=64)snapshots.delete(snapshots.keys().next().value!);
        snapshots.set(snapshot,s);
        result={...data,snapshot};
      }else{
        const saved=typeof b.snapshot==='string'&&snapshots.get(b.snapshot);
        if(!saved||saved.csrf!==csrf)return reject(409);
        s=saved;
        const offset=b.offset;
        if(typeof offset!=='number'||!Number.isSafeInteger(offset)||offset<0||offset>=3000000||offset%limit)return reject(400);
        if(op==='visitors'){
          if(!exact(b,'snapshot','kind','page','offset')||!['all','guest','user'].includes(b.kind as string)||
            !(b.page===null||typeof b.page==='string'&&codes.includes(b.page)))return reject(400);
          result=await read(conn=>visitors(conn,s,b,offset,secret));
        }else{
          if(!exact(b,'snapshot','key','offset')||typeof b.key!=='string')return reject(400);
          const person=s.keys.get(b.key);
          if(!person)return reject(409);
          result=await read(conn=>trail(conn,s,person,offset));
        }
      }
      const current=(await context(req)).actor;
      if(current?.role!=='admin'||current.id!==actor.id)return reject(403,'DENIED');
      return expired(s)?reject(409):result;
    }catch{return reject(503);}
  });

  function read<T>(query:(conn:Db)=>Promise<T>){
    return db.serialized!('admin-analytics-read',async conn=>{
      await conn.query("SET LOCAL statement_timeout = '5s'");
      return query(conn);
    });
  }
}
