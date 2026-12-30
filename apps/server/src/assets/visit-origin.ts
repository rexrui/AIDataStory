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
export function visitProxy(trust:string|false,host:string|undefined,
    sources:readonly string[]|undefined,origins:ReadonlySet<string>){
  const upstream=upstreamHost(host);
  if(!upstream&&sources===undefined)return;
  if(!upstream||trust!=='127.0.0.1'||!sources?.length||new Set(sources).size!==sources.length||
     sources.some(origin=>!origins.has(origin)||new URL(origin).origin!==origin||new URL(origin).host===upstream))
    throw Error('Visit proxy requires a trusted local proxy and distinct allowed origins');
  return {upstream,sources:new Set(sources)};
}

export function markVisitProxy(req:FastifyRequest,proxy:ReturnType<typeof visitProxy>){
  if(proxy&&req.raw.socket.remoteAddress==='127.0.0.1'&&req.headers.host===proxy.upstream&&
     req.headers.origin&&proxy.sources.has(req.headers.origin))localProxy.add(req);
}

export function visitOrigin(req:FastifyRequest,origins:ReadonlySet<string>){
  const {origin,host}=req.headers,site=req.headers['sec-fetch-site'],mode=req.headers['sec-fetch-mode'];
  if(!origin||!origins.has(origin)||!host||site!==undefined&&site!=='same-origin'||
     mode!==undefined&&mode!=='same-origin')return false;
  if(new URL(origin).host===host)return true;
  return localProxy.has(req)&&
    site==='same-origin'&&mode==='same-origin';
}
