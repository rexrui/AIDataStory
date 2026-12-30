import {createHash,createHmac,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {FastifyInstance,FastifyRequest,FastifyReply} from 'fastify';
import type {Db} from '../db.js';
import {digest,equalHex,randomToken,sessionToken} from '../identity/security.js';
import type {Profile} from '../identity/store.js';
import {collectionEnabled,recordVisit,type VisitPage} from './visit-store.js';
import {visitOrigin} from './visit-origin.js';

type Context=(req:FastifyRequest)=>Promise<{actor?:Profile|null,token:string,csrf:string}>;
const pages=new Map<string,VisitPage>([
 ['/','home'],['/discover','discover'],['/workspace','workspace'],['/assets/:id','asset'],
 ['/authors/:id','author'],['/favorites','favorites'],['/workspace/new','create'],
 ['/workspace/:id','edit'],['/workspace/import','import'],['/assets/:id/docs/:document','document'],
 ['/workspace/:id/docs/new','newDocument']
]);
const script=readFileSync(new URL('../../../web/visit-events.mjs',import.meta.url));
const hash=createHash('sha256').update(script).digest();
const source='/visit-events.mjs?v='+hash.toString('hex').slice(0,20);
const guestName='ads_visit_guest',age=30*86400,proofAge=30*60000;

function cookies(req:FastifyRequest){
 return (req.headers.cookie??'').split(';').map(v=>v.trim());
}
function declined(req:FastifyRequest){
 // A duplicate or conflicting positive cookie cannot override an explicit no.
 return cookies(req).includes('ads_visit_choice=no');
}
function machine(req:FastifyRequest){
 return req.headers.authorization!==undefined||req.headers['x-api-key']!==undefined;
}
function limit(max:number){
 let end=0,count=0;
 return ()=>{
  const now=Date.now();
  if(now>=end){end=now+60000;count=0;}
  return ++count<=max;
 };
}

type VisitWindow={allow:()=>boolean,until:number,retired:boolean};
class Visits {
 private secret=randomToken();
 private windows=new Map<string,VisitWindow>();
 constructor(private secure:boolean){}
 private mac(...parts:string[]){
  return createHmac('sha256',this.secret).update(JSON.stringify(parts)).digest('hex');
 }
 private guest(req:FastifyRequest){
  const values=cookies(req).filter(v=>v.startsWith(guestName+'='));
  if(values.length!==1)return '';
  const value=values[0].slice(guestName.length+1);
  const [nonce,until,mac,...rest]=value.split('.');
  if(rest.length||!nonce||!mac||!(Number(until)>Date.now())||
     !equalHex(mac,this.mac('guest',nonce,until)))return '';
  return digest(value);
 }
 private setGuest(reply:FastifyReply,value:string){
  reply.header('set-cookie',guestName+'='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+
   (value?age:0)+(this.secure?'; Secure':''));
 }
 identity(req:FastifyRequest,reply?:FastifyReply){
  // A malformed/ambiguous login can never be reclassified as anonymous.
  if(cookies(req).some(v=>v.startsWith('ads_session='))){
   const token=sessionToken(req.headers.cookie);
   return token?digest(token):'';
  }
  const key=this.guest(req);
  if(key&&!this.windows.get(key)?.retired)return key;
  if(!reply)return '';
  // Only a successful, eligible document may initialise a visitor.
  // The event request can never supply or mint a visitor ID.
  const nonce=randomUUID(),until=String(Date.now()+age*1000);
  const value=[nonce,until,this.mac('guest',nonce,until)].join('.');
  this.setGuest(reply,value);
  return digest(value);
 }
 cleanup(req:FastifyRequest,reply:FastifyReply){
  const set=reply.getHeader('set-cookie');
  const switching=set&&[set].flat().some(v=>String(v).startsWith('ads_session='));
  const list=cookies(req);
  if(switching||declined(req)||list.some(v=>v.startsWith('ads_session='))){
   if(list.some(v=>v.startsWith(guestName+'='))){
    const key=this.guest(req);
    if(key){
     const window=this.windows.get(key)??{allow:limit(60),until:0,retired:false};
     window.retired=true;
     window.until=Date.now()+proofAge;
     if(this.windows.size<20000)this.windows.set(key,window);
    }
    this.setGuest(reply,'');
   }
  }
  // Retire legacy HttpOnly approval credentials, never manufacture consent.
  for(const value of list){
   const name=value.match(/^(ads_visit_[a-f0-9-]{36})=/)?.[1];
   if(name)reply.header('set-cookie',name+'=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'+(this.secure?'; Secure':''));
  }
 }
 sign(req:FastifyRequest,page:VisitPage,key:string){
  const body=[page,Date.now()+proofAge,randomUUID()].join('.');
  return body+'.'+this.mac('page',req.headers.host??'',key,body);
 }
 verify(req:FastifyRequest,value:string,key:string){
  const [page,expires,nonce,mac,...rest]=value.split('.');
  if(!key||rest.length||!nonce||!mac||!(Number(expires)>Date.now()))return;
  const body=[page,expires,nonce].join('.');
  if(equalHex(mac,this.mac('page',req.headers.host??'',key,body)))return page as VisitPage;
 }
 window(key:string){
  const existing=this.windows.get(key);
  if(existing&&existing.until>Date.now())return existing;
  if(this.windows.size>=20000)return;
  const item={allow:limit(60),until:Date.now()+60000,retired:false};
  this.windows.set(key,item);
  return item;
 }
 prune(){
  const now=Date.now();
  for(const [key,item] of this.windows)if(item.until<=now)this.windows.delete(key);
 }
}
const registry=new WeakMap<FastifyInstance,Visits>();

// Called by the successful GET HTML hook, after excluding review/recovery.
export function visitMarkup(req:FastifyRequest,reply:FastifyReply){
 const visits=registry.get(req.server);
 let page=pages.get(req.routeOptions.url??'');
 if(!page||!visits||req.method!=='GET'||machine(req)||declined(req)||
    /prefetch|prerender/i.test([req.headers['sec-purpose'],req.headers.purpose].join(' '))||
    req.headers['sec-fetch-dest']&&req.headers['sec-fetch-dest']!=='document'||!collectionEnabled())return '';
 const query=req.query as Record<string,unknown>;
 if(page==='discover'&&query.scope==='mine')page='workspace';
 if(page==='edit'&&query.read==='1')page='asset';
 const key=visits.identity(req,reply);
 if(!key)return '';
 return '<script type="module" src="'+source+'" integrity="sha256-'+hash.toString('base64')+
  '" referrerpolicy="no-referrer" data-visit-page="'+page+'" data-visit-proof="'+visits.sign(req,page,key)+'"></script>';
}

function eventId(proof:string,view:number){
 const h=digest(proof+':'+view);
 return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-');
}

export function visitEvents(app:FastifyInstance,db:Db,context:Context,origins:Set<string>){
 const visits=new Visits([...origins].some(o=>o.startsWith('https://')));
 registry.set(app,visits);
 const prune=setInterval(()=>visits.prune(),60000).unref();
 app.addHook('onClose',async()=>{clearInterval(prune);registry.delete(app);});
 app.addHook('onSend',async(req,reply,payload)=>{
  if(reply.hasHeader('set-cookie')||String(reply.getHeader('content-type')).includes('text/html')||
     req.routeOptions.url==='/visits/view')visits.cleanup(req,reply);
  return payload;
 });
 app.get('/visit-events.mjs',async(_req,r)=>r.type('text/javascript').send(script));

 const views=limit(2400);
 let pending=0;
 const path='/visits/view';
 app.post(path,{bodyLimit:512},async(req,reply)=>{
  reply.header('cache-control','private, no-store').header('referrer-policy','no-referrer');
  const reject=(status:number)=>reply.code(status).send();
  if(machine(req)||declined(req)||!visitOrigin(req,origins))return reject(403);
  const b=req.body as Record<string,unknown>;
  if(req.url!==path||!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??'')||
     !b||typeof b!=='object'||Object.keys(b).length!==2||typeof b.proof!=='string'||
     typeof b.view!=='number'||!Number.isInteger(b.view)||b.view<0||b.view>63)return reject(400);
  const key=visits.identity(req);
  const page=visits.verify(req,b.proof,key);
  if(!page)return reject(403);
  if(!collectionEnabled())return reject(503);
  if(pending>=12||!views())return reject(429);
  const window=visits.window(key);
  if(!window||!window.allow())return reject(429);
  pending++;
  try{
   const {actor,token}=await context(req);
   if(!!actor!==!!token||window.retired)return reject(403);
   await recordVisit(db,{id:eventId(b.proof,b.view),page,kind:actor?'user':'guest',subject:actor?.id??key},
    ()=>!window.retired,token);
   return reply.code(204).send();
  }catch(error){
   return reject(error instanceof RangeError?429:503);
  }finally{pending--;}
 });
}
