import {Readable,Transform,pipeline} from 'node:stream';
import type {FastifyInstance,FastifyReply,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';

const eligible=`FROM assets a JOIN users author ON author.id=a.owner_id JOIN users reader ON reader.id=$2
 WHERE a.id=$1 AND a.owner_id<>reader.id AND a.published_revision_id IS NOT NULL
 AND a.hidden_at IS NULL AND a.deleted_at IS NULL AND author.disabled_at IS NULL AND reader.disabled_at IS NULL`;

async function mark(db:Db,id:string,user:string,column:'viewed_at'|'downloaded_at'|'reused_at'){
 const result=await db.query(`INSERT INTO asset_usage(asset_id,user_id,${column})
   SELECT a.id,reader.id,now() ${eligible}
   ON CONFLICT(asset_id,user_id) DO UPDATE SET ${column}=coalesce(asset_usage.${column},excluded.${column})
   RETURNING asset_id`,[id,user]);
 return result.rows.length>0;
}
export type UsageRow={views:number;downloads:number;reuses:number;rating_count:number;rating_sum:number;rating_average:number|null;reused:boolean;rating:number|null;version:number};
export const usageSql=`
  SELECT count(viewed_at)::int views,count(downloaded_at)::int downloads,count(reused_at)::int reuses,
   count(rating)::int rating_count,coalesce(sum(rating),0)::int rating_sum,avg(rating)::float8 rating_average,
   count(reused_at) FILTER(WHERE user_id=$2)>0 reused,max(rating) FILTER(WHERE user_id=$2) rating,
   coalesce(max(version) FILTER(WHERE user_id=$2),0) version
  FROM asset_usage WHERE asset_id=$1`;
export async function usage(db:Db,id:string,user?:string){
 const {rows:[row]}=await db.query<UsageRow>(usageSql,[id,user??null]);
 return usageData(row);
}
export function usageData(row:UsageRow){
 const {reused,rating,version,...stats}=row;
 return {stats,reused,rating,version};
}
export async function changeUsage(db:Db,id:string,user:string,f:Record<string,unknown>){
 if(f.action!=='reuse'&&f.action!=='rate'&&f.action!=='unrate')return 400;
 const keys=['action','csrf',...(f.action==='reuse'?['confirm']:f.action==='rate'?['rating','version']:['version'])];
 if(Object.keys(f).some(k=>!keys.includes(k)))return 400;
 if(f.action==='reuse')return f.confirm!=='1'?400:await mark(db,id,user,'reused_at')?200:403;
 if(typeof f.version!=='string'||!/^\d{1,9}$/.test(f.version))return 400;
 if(f.action==='rate'&&(typeof f.rating!=='string'||!/^[1-5]$/.test(f.rating)))return 400;
 const next=f.action==='rate'?Number(f.rating):null;
 const result=await db.query(`UPDATE asset_usage SET rating=$3,
  version=version+CASE WHEN rating IS DISTINCT FROM $3::smallint THEN 1 ELSE 0 END
  WHERE asset_id=$1 AND user_id=$2 AND reused_at IS NOT NULL AND EXISTS(SELECT 1 ${eligible})
  AND (version=$4 OR rating IS NOT DISTINCT FROM $3::smallint) RETURNING version`,[id,user,next,Number(f.version)]);
 return result.rows.length?200:409;
}
const intentional=(req:FastifyRequest)=>req.method==='GET'&&!/prefetch|prerender/i.test([req.headers.purpose,req.headers['sec-purpose'],req.headers['x-moz']].join(' '));
export async function recordView(db:Db,req:FastifyRequest,id:string,user?:string){
 if(user&&intentional(req))await mark(db,id,user,'viewed_at');
}

// Count streamed payload bytes separately from HTTP framing. A disconnected
// response never reaches finish, and a truncated object fails the size check.
const downloads=new WeakMap<FastifyReply,{size:number;complete:()=>Promise<boolean>}>();
export function trackDownload(db:Db,req:FastifyRequest,reply:FastifyReply,id:string,user:string|undefined,size:number){
 if(user&&intentional(req)&&!req.headers.range)downloads.set(reply,{size,complete:()=>mark(db,id,user,'downloaded_at')});
}
export function observeDownloads(app:FastifyInstance){
 app.addHook('onSend',async(_req,reply,payload)=>{
  const entry=downloads.get(reply);
  if(!entry||reply.statusCode!==200)return payload;
  let bytes=0;
  reply.raw.once('finish',()=>{
   if(reply.raw.statusCode===200&&bytes===entry.size)void entry.complete().catch(()=>reply.log.warn('Download accounting failed'));
  });
  if(Buffer.isBuffer(payload)){bytes=payload.length;return payload;}
  if(!(payload instanceof Readable))return payload;
  const counter=new Transform({transform(chunk,_encoding,done){bytes+=chunk.length;done(null,chunk);}});
  pipeline(payload,counter,()=>{ /* Fastify handles response stream failures. */ });
  return counter;
 });
}
