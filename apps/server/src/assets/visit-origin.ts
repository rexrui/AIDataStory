import type {FastifyRequest} from 'fastify';

// Mark only the configured local proxy peer. Never infer trust from forwarded headers.
const localProxy=new WeakSet<FastifyRequest>();
export function upstreamHost(value?:string){
  if(value===undefined)return undefined;
  if(value.length>259||!/^[a-z0-9.-]+(?::[1-9][0-9]{0,4})?$/.test(value)||
     value.split(':')[0].split('.').some(part=>!part||part.length>63||part.startsWith('-')||part.endsWith('-'))||
     Number(value.split(':')[1])>65535)throw Error('Invalid ADS_VISIT_UPSTREAM_HOST');
  return value;
}
export function markVisitProxy(req:FastifyRequest,trust:string|false,upstream?:string){
  if(trust==='127.0.0.1'&&req.raw.socket.remoteAddress==='127.0.0.1'&&
     upstream&&req.headers.host===upstream)localProxy.add(req);
}

export function visitOrigin(req:FastifyRequest,origins:ReadonlySet<string>){
  const {origin,host}=req.headers,site=req.headers['sec-fetch-site'],mode=req.headers['sec-fetch-mode'];
  if(!origin||!origins.has(origin)||!host||site!==undefined&&site!=='same-origin'||
     mode!==undefined&&mode!=='same-origin')return false;
  if(new URL(origin).host===host)return true;
  return localProxy.has(req)&&![...origins].some(o=>new URL(o).host===host)&&
    site==='same-origin'&&mode==='same-origin';
}
