import {createHash,createHmac,randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import {digest,equalHex,randomToken,sessionToken} from '../identity/security.js';
import type {Profile} from '../identity/store.js';
import {collectionEnabled,recordVisit,type VisitPage} from './visit-store.js';

type Choice={until:number,revoked:boolean,key?:string,previous?:string};
type Context=(req:FastifyRequest)=>Promise<{actor?:Profile|null,token:string,csrf:string}>;
const pages=new Map<string,VisitPage>([
 ['/','home'],['/discover','discover'],['/workspace','workspace'],['/assets/:id','asset'],
 ['/authors/:id','author'],['/favorites','favorites'],['/workspace/new','create'],
 ['/workspace/:id','edit'],['/workspace/import','import'],['/assets/:id/docs/:document','document'],
 ['/workspace/:id/docs/new','newDocument']
]);
const age=30*86400,proofAge=30*60_000;
const assets=['visit-events.css','visit-events.mjs'].map(name=>{
 const bytes=readFileSync(new URL('../../../web/'+name,import.meta.url));
 const hash=createHash('sha256').update(bytes).digest();
 const attrs='?v='+hash.toString('hex').slice(0,20)+'" integrity="sha256-'+hash.toString('base64')+'" referrerpolicy="no-referrer"';
 return {path:'/'+name,bytes,attrs};
});

function cookie(req:FastifyRequest,name:string){
 const matches=(req.headers.cookie??'').split(';').map(v=>v.trim()).filter(v=>v.startsWith(name+'='));
 return matches.length===1?matches[0].slice(name.length+1):'';
}
// A late response can set only its own HttpOnly cookie. The browser
// selects a generation only after accepting that particular response.
const grantName='ads_visit_';
function credentials(req:FastifyRequest){
 const result=new Map<string,string>();
 for(const pair of (req.headers.cookie??'').split(';')){
  const match=/^ads_visit_([0-9a-f-]{36})=([0-9a-f]{64})$/.exec(pair.trim());
  if(match)result.set(match[1],result.has(match[1])?'':digest(match[2]));
 }
 return result;
}
function key(req:FastifyRequest){
 const choice=cookie(req,'ads_visit_choice');
 return choice.startsWith('yes.')?credentials(req).get(choice.slice(4))??'':'';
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

// Consent is fail-closed across a restart. This registry contains no history,
// raw cookie, user identifier, address or device information.
class Permissions {
 private secret=randomToken();
 // Short-lived one-shot choices. A concurrent refusal invalidates even an
 // approval waiting for session lookup or whose Set-Cookie is still in flight.
 private choices=new Map<string,Choice>();
 private grants=new Map<string,{binding:string,generation:string,until:number,allow:()=>boolean}>();
 private proof(req:FastifyRequest,body:string,grant:string){
  return createHmac('sha256',this.secret).update(JSON.stringify([body,req.headers.host,sessionToken(req.headers.cookie),grant])).digest('hex');
 }
 sign(req:FastifyRequest,page:VisitPage,grant:string){
  const body=[page,Date.now()+proofAge,randomUUID()].join('.');
  return body+'.'+this.proof(req,body,grant);
 }
 verify(req:FastifyRequest,value:string,withdraw:boolean){
  const [page,expires,nonce,mac,...rest]=value.split('.');
  if(rest.length||!nonce||!mac||(!withdraw&&!(Number(expires)>Date.now())))return;
  const body=[page,expires,nonce].join('.');
  // A pending approval may already have set its cookie. Only that exact
  // approval can be revoked with the original pre-approval proof.
  const grant=key(req),choice=withdraw?this.choices.get(digest(value)):undefined;
  // A local veto replaces the readable marker before POST, so a signed
  // revocation may still match its corresponding HttpOnly credential.
  if(!equalHex(mac,this.proof(req,body,grant))&&
     !(grant&&choice?.key===grant&&equalHex(mac,this.proof(req,body,choice.previous??'')))&&
     !(withdraw&&!grant&&[...credentials(req).values()].some(k=>equalHex(mac,this.proof(req,body,k)))))return;
  return page as VisitPage; // only sign() can create an approved route code
 }
 grant(req:FastifyRequest){
  const item=this.grants.get(key(req));
  if(item&&item.until>Date.now()&&item.binding===digest(sessionToken(req.headers.cookie)))return item;
 }
 reserve(proof:string){
  const id=digest(proof);
  if(this.choices.has(id)||this.choices.size>=10000)return;
  const choice:Choice={until:Date.now()+proofAge,revoked:false};
  this.choices.set(id,choice);
  return choice;
 }
 cancel(req:FastifyRequest,proof:string){
  const choice=this.choices.get(digest(proof))??this.reserve(proof);
  if(choice){
   choice.revoked=true;
   if(choice.key)this.grants.delete(choice.key);
  }
  for(const k of credentials(req).values())this.grants.delete(k);
 }
 issue(req:FastifyRequest,choice:Choice){
  if(this.grants.size>=20000)return;
  const value=randomToken(),generation=randomUUID();
  choice.previous=key(req);
  this.grants.delete(choice.previous);
  choice.key=digest(value);
  this.grants.set(choice.key,{generation,binding:digest(sessionToken(req.headers.cookie)),until:Date.now()+age*1000,allow:limit(60)});
  return {value,generation};
 }
 revoke(k:string){this.grants.delete(k);}
 prune(){
  const now=Date.now();
  for(const [k,v] of this.grants)if(v.until<=now)this.grants.delete(k);
  for(const [k,v] of this.choices)if(v.until<=now)this.choices.delete(k);
 }
}
const registry=new WeakMap<FastifyInstance,Permissions>();

// Called only for successful GET HTML. Route templates, never URLs, identify
// pages. A proof is per document, not a visitor ID. No pre-consent writes.
export function visitMarkup(req:FastifyRequest){
 const permissions=registry.get(req.server);
 let page=pages.get(req.routeOptions.url??'');
 if(!page||!permissions||req.method!=='GET'||machine(req)||
    /prefetch|prerender/i.test(String(req.headers['sec-purpose']??req.headers.purpose??''))||
    req.headers['sec-fetch-dest']&&req.headers['sec-fetch-dest']!=='document')return '';
 const enabled=collectionEnabled(),existing=permissions.grant(req);
 if(!enabled&&!existing)return '';
 const query=req.query as Record<string,unknown>;
 if(page==='discover'&&query.scope==='mine')page='workspace';
 if(page==='edit'&&query.read==='1')page='asset';
 const generation=existing&&cookie(req,'ads_visit_choice')==='yes.'+existing.generation?existing.generation:'';
 const state=!enabled?'paused':generation?'on':'off';
 // Sign for the cookies that survive this response: a stale grant is
 // removed onSend and must not break the next explicit choice.
 const proof=permissions.sign(req,page,existing?key(req):'');
 return '<link rel="stylesheet" href="'+assets[0].path+assets[0].attrs+'>'+
  '<script type="module" src="'+assets[1].path+assets[1].attrs+
  ' data-visit-page="'+page+'" data-visit-proof="'+proof+'" data-choice="'+state+'"'+
  (generation?' data-visit-generation="'+generation+'"':'')+'></script>';
}

// Replaying the same display, even concurrently, hits the same UUID primary
// key. The browser never supplies its own database identifier.
function eventId(proof:string,view:number){
 const h=digest(proof+':'+view);
 return [h.slice(0,8),h.slice(8,12),'4'+h.slice(13,16),'8'+h.slice(17,20),h.slice(20,32)].join('-');
}

export function visitEvents(app:FastifyInstance,db:Db,context:Context,origins:Set<string>){
 const permissions=new Permissions();
 registry.set(app,permissions);
 const prune=setInterval(()=>permissions.prune(),60000).unref();
 app.addHook('onClose',async()=>{clearInterval(prune);registry.delete(app);});
 const secure=[...origins].some(o=>o.startsWith('https://'))?'; Secure':'';
 const grantCookie=(generation:string,value:string)=>grantName+generation+'='+value+'; Path=/; HttpOnly; SameSite=Lax; Max-Age='+(value?age:0)+secure;
 app.addHook('onSend',async(req,reply,payload)=>{
  const set=reply.getHeader('set-cookie');
  const switched=set&&[set].flat().some(v=>String(v).startsWith('ads_session='));
  const choice=req.routeOptions.url==='/visits/choice'&&reply.statusCode===200;
  const document=req.method==='GET'&&String(reply.getHeader('content-type')).includes('text/html');
  if(switched||choice||document||req.routeOptions.url==='/visits/view'&&reply.statusCode===204){
   const current=switched||choice?undefined:permissions.grant(req)?.generation;
   // Clean up late and superseded generations on the next document, view
   // or choice. Only expire names actually supplied with this request.
   for(const [generation,k] of credentials(req)){
    if(generation===current)continue;
    permissions.revoke(k);
    reply.header('set-cookie',grantCookie(generation,''));
   }
  }
  // A non-identifying opt-out remains in force across login changes.
  const marker=cookie(req,'ads_visit_choice');
  if(switched&&marker&&marker!=='no')reply.header('set-cookie','ads_visit_choice=; Path=/; SameSite=Lax; Max-Age=0'+secure);
  return payload;
 });
 for(const {path,bytes} of assets)app.get(path,async(_req,r)=>
  r.type(path.endsWith('.css')?'text/css':'text/javascript').send(bytes));

 const choices=limit(300),views=limit(2400);
 let pending=0;
 for(const op of ['choice','view']){
  const path='/visits/'+op;
  app.post(path,{bodyLimit:512},async(req,reply)=>{
   reply.header('cache-control','private, no-store').header('referrer-policy','no-referrer');
   const reject=(status:number)=>reply.code(status).send();
   const origin=req.headers.origin;
   if(!origin||!origins.has(origin)||new URL(origin).host!==req.headers.host||machine(req)||
      req.headers['sec-fetch-site']&&req.headers['sec-fetch-site']!=='same-origin')return reject(403);
   const b=req.body as Record<string,unknown>;
   if(req.url!==path||!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']??'')||
      !b||typeof b!=='object'||Object.keys(b).length!==2||typeof b.proof!=='string'||
      (op==='choice'?typeof b.allow!=='boolean':typeof b.view!=='number'||!Number.isInteger(b.view)||b.view<0||b.view>63))return reject(400);
   const withdraw=op==='choice'&&b.allow===false;
   const page=permissions.verify(req,b.proof,withdraw);
   if(!page)return reject(403);
   // Withdrawal never waits for a DB connection, capacity or the collection gate.
   if(withdraw){
    permissions.cancel(req,b.proof);
    return {proof:permissions.sign(req,page,'')};
   }
   if(!collectionEnabled())return reject(503);
   const grant=permissions.grant(req);
   if(op==='view'&&(!grant||cookie(req,'ads_visit_choice')!=='yes.'+grant.generation))return reject(403);
   if(pending>=12||(op==='view'?!grant!.allow()||!views():!choices()))return reject(429);
   const choice=op==='choice'?permissions.reserve(b.proof):undefined;
   if(op==='choice'&&!choice)return reject(409);
   pending++;
   try{
    const {actor,token}=await context(req);
    if(!!actor!==!!token||!token&&/(?:^|;)\s*ads_session=/.test(req.headers.cookie??''))return reject(403);
    if(!collectionEnabled())return reject(503);
    if(choice){
     if(choice.revoked)return reject(409);
     const issued=permissions.issue(req,choice);
     if(!issued)return reject(429);
     const {value,generation}=issued;
     reply.header('set-cookie',grantCookie(generation,value));
     return {proof:permissions.sign(req,page,digest(value)),generation};
    }
    if(permissions.grant(req)!==grant)return reject(403);
    await recordVisit(db,{id:eventId(b.proof,b.view as number),page,kind:actor?'user':'guest',subject:actor?.id??key(req)},
     ()=>permissions.grant(req)===grant,token);
    return reply.code(204).send();
   }catch(error){
    return reject(error instanceof RangeError?429:503);
   }finally{pending--;}
  });
 }
}
