import {assetDestination,returnPath} from './assets/destination.js';
import {workspacePath,namedPath,isHome} from './assets/direct-address.js';
import {hostedPath,builtinOrigins,builtinPaths,isRegisteredHtml,configuration,verifySaved} from './assets/experience-package.js';
import {experienceRoutes} from './assets/experience-routes.js';
import { sociosync } from './sociosync.js';
import {markVisitProxy,visitOrigin,visitProxy} from './assets/visit-origin.js';
import {adminAnalytics} from './assets/admin-analytics.js';
import {visitEvents,visitMarkup} from './assets/visit-events.js';
import {workspaceHandoff} from './assets/workspace-handoff.js';
import {StudioError} from './assets/studio-protocol.js';
import {studioRoutes} from './assets/studio-routes.js';
import {withIdentity} from './identity/access.js';
import {activate,appendEvent,unshared,seat,scopeStamp} from './assets/team-access.js';
import {teamRoutes,myTeam,shared,publicationBar} from './identity/teams.js';
import {register as sourcePage} from './assets/source-import.js';
import {register as materialsPage} from './assets/material-skill.js';
import {register as extractionPage} from './assets/extract-skill.js';
import {register as communityPage} from './assets/community-actions.js';
import {businessAvailable} from './db.js';
import {discoveryScript,registerShellResources} from './identity/shell-resources.js';
import {createHash} from 'node:crypto';
import {periods,sorts,tooLong,queryHint} from './assets/catalog.js';
import {maxFileBytes,reserveTransfer} from './assets/file-limits.js';
import {editorBytes,editorURL} from './assets/editor-resource.js';
import {hydrate as resolveRefs,normalizeRefs,prepareBody,referenceLimit,ambiguousReference} from './knowledge/store.js';
import {resolveMaterials} from './assets/materials.js';
import {picker} from './knowledge/views.js';
import {focus,network} from './knowledge/network.js';
import {knowledge,connections} from './knowledge/routes.js';
import {relationshipRoutes} from './knowledge/relationship-routes.js';
import {published} from './knowledge/relationship-queue.js';
import type {RelationshipAI} from './knowledge/relationship-model.js';
import {cleanUploads,documents,draftFor,draftToken,matchesDraft,materialSource,draftLinks,resolveFiles,attached,sendImage,historical} from './assets/documents.js';
import {historyRoutes} from './assets/history.js';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { Db } from './db.js';
import { checkPassword, csrfFor, equalHex, hashPassword, sessionToken, setSessionCookie } from './identity/security.js';
import { identityStore, topics, validCode } from './identity/store.js';
import { authForm, copyCodeScript, esc, page, settingsForm } from './identity/views.js';
import { assetStore } from './assets/store.js';
import {workspace} from './assets/workspace.js';
import {recordView,trackDownload} from './community/usage.js';
import { types,subtypes,fileList,contentKeys,contentFrom, field as assetField, isType, uuid, validate, type AssetType } from './assets/model.js';
import { attachmentFor, locateAttachment, diskAttachments, parseAssetForm, type AttachmentStorage } from './assets/files.js';
import { assetDetail, assetList, assetPreview, editor } from './assets/views.js';
import { discoveryView, discoveryData, registerProductAssets } from './assets/discovery.js';
import { BadQuery, changeTopic, choices, discover, filters, readTopics, type Access } from './discovery/store.js';
import { topicManager } from './discovery/topic-views.js';
import { community } from './community/routes.js';
import { machine, machineError } from './machine/routes.js';
import {inspect,ReviewUnavailable,type Review} from './assets/duplicates.js';
import {decide,moderationPage,reviewPanel} from './assets/duplicate-panel.js';
import {assist,checkSubmission,filterSuggestions} from './assets/assist.js';
import {chatCard,readChat} from './assets/capture-chat.js';
import {managementWrites} from './machine/management.js';
import {planTags,TagPolicyError,publicLabels,publicLabelsBatch,applyPublicNames,type PlannedTag} from './tags/store.js';
import {verifyTagSchema} from './tags/health.js';
import { userAdminRoutes } from './identity/admin.js';
import { accountRoutes } from './identity/account.js';
import {attachmentPreviews,documentCsp} from './assets/preview-routes.js';

type Form=Record<string,string|string[]>;
const field=(form:Form,key:string)=>typeof form[key]==='string'?form[key]:'';
const send=(reply:FastifyReply,body:string,code=200)=>reply.code(code).type('text/html; charset=utf-8').send(body);
const emailPattern=/^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function createApp(db:Db,{origin,additionalOrigins=[],marketingDir,trustProxy=false,visitUpstreamHost,visitProxyOrigins,attachmentDir,attachmentStorage,officePreviewDir,relationshipAI}:{origin:string;additionalOrigins?:readonly string[];marketingDir?:string;trustProxy?:string|false;visitUpstreamHost?:string;visitProxyOrigins?:readonly string[];attachmentDir?:string;attachmentStorage?:AttachmentStorage;officePreviewDir?:string;relationshipAI?:RelationshipAI}) {
  const app=Fastify({bodyLimit:8192,logger:false,trustProxy,requestTimeout:15000});
  const postOrigins=new Set([origin,...additionalOrigins]);
  // The local preview is reachable through both exact loopback names.
  // Keep scheme/port exact; never apply this exception to public origins.
  const previewOrigin=new URL(origin);
  if(previewOrigin.protocol==='http:'&&['localhost','127.0.0.1'].includes(previewOrigin.hostname)){
    const alias=new URL(origin);alias.hostname=previewOrigin.hostname==='localhost'?'127.0.0.1':'localhost';
    postOrigins.add(alias.origin);
  }
  const proxy=visitProxy(trustProxy,visitUpstreamHost,visitProxyOrigins,postOrigins);
  const store=identityStore(db),assets=assetStore(db,postOrigins),secure=new URL(origin).protocol==='https:';
  const files=attachmentStorage??(attachmentDir?diskAttachments(attachmentDir):undefined);
  const attempts=new Map<string,{count:number;until:number}>();
  let hashes=0;
  app.addHook('onReady',async()=>{await activate(db);});
  app.register(formbody);
  app.register(multipart,{limits:{fileSize:maxFileBytes,files:1}});
  app.addHook('onRequest',async (req,reply)=>{
    markVisitProxy(req,proxy);
    if(req.routeOptions.url==='/_ice/*'){reply.headers({'cache-control':'private, no-store','x-content-type-options':'nosniff','content-security-policy':"default-src 'none'; frame-ancestors 'none'"});return;}
    reply.headers({'cache-control':'no-store','x-content-type-options':'nosniff','referrer-policy':'same-origin','content-security-policy':"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"});
    if(req.routeOptions.url?.startsWith('/admin/analytics')||req.url.startsWith('/admin/analytics'))
      reply.headers({'cache-control':'private, no-store','referrer-policy':req.routeOptions.url==='/admin/analytics'?'strict-origin':'no-referrer'});
    if(req.url.startsWith('/workspace')||req.url.startsWith('/assets/')&&req.url.includes('/docs/'))reply.header('content-security-policy',"default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if(req.method==='POST'&&req.routeOptions.url==='/APP/RexHua/SocioSync/api/token'&&!visitOrigin(req,postOrigins))
      return reply.code(403).send();
    // Only the SocioSync bearer-only path accepts CLI requests without Origin.
    // Its auth hook never falls back to a cookie when Authorization is present.
    if(req.method==='POST'&&req.routeOptions.url?.startsWith('/APP/RexHua/SocioSync/api/')&&
       req.headers.authorization!==undefined&&req.headers.origin===undefined)return;
    if(req.method==='POST'&&(managementWrites.has(req.routeOptions.url??'')||req.routeOptions.url==='/api/v1/manage/apps')){
      if(req.headers.origin!==undefined&&!postOrigins.has(req.headers.origin))return machineError(req,reply,'INVALID_ORIGIN');
      return;
    }
    if(req.url.startsWith('/api/v1/')&&!['GET','HEAD'].includes(req.method))return machineError(req,reply,'ASSET_NOT_FOUND');
    if(req.method==='POST' && (!req.headers.origin || !postOrigins.has(req.headers.origin)) &&
       req.routeOptions.url?.startsWith('/admin/analytics/'))return reply.code(403).send({ok:false,code:'ORIGIN'});
    if(req.method==='POST' && (!req.headers.origin || !postOrigins.has(req.headers.origin))) return send(reply,page('请求来源不符','<p>请重新打开本站登录页后再提交。</p><a href="/login">返回登录</a>'),403);
  });
  // Only fixed, same-origin UI files can be revalidated. Never cache API, HTML or user files.
  // Some product URLs also render administrator-only moderation or recovery
  // views. Suppress measurement based on the resolved view, not raw URL text.
  const reviewPages=new WeakSet<FastifyRequest>();
  const stamps=new WeakMap<FastifyRequest,string>();
  app.addHook('onSend',async(req,reply,payload)=>{
    if(reply.getHeader('x-accel-buffering')==='no'||req.routeOptions.url==='/_sandbox/frame'||req.routeOptions.url==='/APP/:author/:slug/')return payload;
    if(req.method==='GET'&&reply.statusCode===200&&typeof payload==='string'&&reply.getHeader('content-type')?.toString().includes('text/html')){
      try {
        const markup=reviewPages.has(req)?'':visitMarkup(req,reply);
        if(markup){
          if(req.routeOptions.url==='/')reply.header('content-security-policy',String(reply.getHeader('content-security-policy')).replace("style-src 'unsafe-inline'", "connect-src 'self'; style-src 'unsafe-inline'"));
          payload=payload.replace('</head>',()=>markup+'</head>');
        }
      } catch { /* Optional measurement must not prevent rendering. */ }
    }
    const stamp=stamps.get(req);
    if(stamp&&typeof payload==='string'&&reply.getHeader('content-type')?.toString().includes('text/html'))
      return payload.replace('<html ',`<html data-team-stamp="${stamp}" `);
    const route=req.routeOptions.url??'';
    if(req.method!=='GET'||reply.statusCode!==200||!Buffer.isBuffer(payload)||
       !/^\/(?:[a-z0-9-]+\.(?:m?js|css)|atlas-media\/[A-Za-z]+\.png|iceblue-wechat\.jpg)$/.test(route)||
       reply.hasHeader('set-cookie')||route.startsWith('/shell-')||req.url===editorURL)return payload;
    const tag='"'+createHash('sha256').update(payload).digest('base64url')+'"';
    reply.headers({'cache-control':'public, no-cache',etag:tag});
    if(req.headers['if-none-match']===tag){reply.code(304);return null;}
    return payload;
  });
  app.setNotFoundHandler((req,reply)=>req.url.startsWith('/api/v1/')?machineError(req,reply,'ASSET_NOT_FOUND'):reply.code(404).send());
  app.setErrorHandler((error,req,reply)=>{
    const status=(error as {statusCode?:number}).statusCode;
    if(req.routeOptions.url==='/_ice/*')return reply.code(status&&status<500?status:503).send({error:'UNAVAILABLE'});
    if(req.url.startsWith('/api/v1/'))return machineError(req,reply,status&&status<500?'INVALID_ARGUMENT':'INTERNAL_ERROR');
    if(status && status>=400 && status<500) return send(reply,page('请求无效','<p>请返回后重试。</p>'),status);
    process.stderr.write('AIDataStory request failed.\n');
    return send(reply,page('暂时无法处理','<p>请稍后重试。</p>'),500);
  });
  const context=async(req:FastifyRequest)=>{
    const token=sessionToken(req.headers.cookie);
    const actor=await store.actor(token);
    if(actor&&req.method==='GET'&&['/discover','/settings','/assets/:id','/workspace/:id/team'].includes(req.routeOptions.url??''))
      stamps.set(req,await scopeStamp(db,actor.id));
    return {token,actor,csrf:token?csrfFor(token):''};
  };
  visitEvents(app,db,context,postOrigins);
  adminAnalytics(app,db,context,postOrigins);
  const hydrate:typeof resolveRefs=(conn,viewer,content,edit)=>resolveRefs(conn,viewer,content,edit,postOrigins);
  documents(app,db,files,context,postOrigins);
  knowledge(app,db,context,files,officePreviewDir,postOrigins);
  relationshipRoutes(app,db,context,postOrigins,relationshipAI);
  assist(app,db,context);
  app.get('/studio-assist.mjs',async(_r,p)=>p.type('text/javascript').send(await readFile(new URL('../../web/studio-assist.mjs',import.meta.url))));
  const social=community(db,app,context,postOrigins);
  async function afterPublish(owner:string,asset:string,previous?:string|null){
    if(relationshipAI)await published(db,{owner,asset},previous)
      .catch(()=>process.stderr.write('Relationship enqueue failed.\n'));
  }
  sociosync(app,db,context,files);
  experienceRoutes(app,db,postOrigins,files?.direct,files);
  machine(db,app,context,files,postOrigins,afterPublish);
  for (const [route,name] of [['/cli','README.md'],['/cli/README.md','README.md'],['/cli/aidatastory.mjs','aidatastory.mjs']] as const) {
    app.get(route,async(_req,reply)=>{
      const markdown=name.endsWith('.md');
      reply.header('Cache-Control','no-cache').header('X-Content-Type-Options','nosniff');
      if(!markdown)reply.header('Content-Disposition','attachment; filename="aidatastory.mjs"');
      return reply.type(markdown?'text/markdown; charset=utf-8':'text/plain; charset=utf-8')
        .send(await readFile(new URL('../../cli/'+name,import.meta.url),'utf8'));
    });
  }
  let cleaning:Promise<void>|undefined,stopping=false;
  async function clean(){
    if(!await businessAvailable(db)||stopping)return;
    await Promise.allSettled([
      Promise.resolve().then(()=>files&&cleanUploads(db,files)),
      Promise.resolve().then(()=>store.cleanup())
    ]).then(results=>{
      if(results.some(r=>r.status==='rejected'))process.stderr.write('Cleanup deferred.\n');
    });
  }
  const cleanup=setInterval(()=>{
    if(!stopping&&!cleaning)cleaning=clean().finally(()=>{cleaning=undefined;});
  },3600_000);
  cleanup.unref();
  app.addHook('preClose',async()=>{stopping=true;clearInterval(cleanup);});
  // server.close() reaps connections already idle at shutdown. An active
  // response can become keep-alive later, after that initial sweep.
  app.addHook('onResponse',async()=>{
    if(stopping)setImmediate(()=>app.server.closeIdleConnections());
  });
  app.addHook('onClose',async()=>{await cleaning;});
  function allowAuth(ip:string) {
    const now=Date.now();
    if(hashes>=2) return false;
    if(attempts.size>=2048) for(const [key,v] of attempts) if(v.until<=now) attempts.delete(key);
    if(!attempts.has(ip) && attempts.size>=2048) return false;
    const prior=attempts.get(ip),bucket=prior && prior.until>now?prior:{count:0,until:now+60_000};
    if(bucket.count>=12) return false;
    bucket.count++; attempts.set(ip,bucket); return true;
  }
  userAdminRoutes(db,app,context);
  teamRoutes(app,db,context);
  materialsPage(app,db,context,files);
  extractionPage(app,db,context);
  const handoff=workspaceHandoff(app,db,context,studioRoutes(app,db,context));
  communityPage(app,db,context);
  sourcePage(app,db,context);
  accountRoutes(db,app,context,secure,ip=>{if(!allowAuth(ip))return null;hashes++;return ()=>{hashes--;};});
  app.get('/businessz',async(_,r)=>await businessAvailable(db)?{status:'available'}:r.code(503).send({status:'maintenance'}));
  app.get('/healthz',async()=>({status:'ok'}));
  // IB-05 compatibility result for operators/QA; liveness stays on /healthz.
  app.get('/readyz',async(_req,reply)=>{
    reply.header('cache-control','no-store');
    try {
      const health=await verifyTagSchema(db);
      reply.code(health.ok?200:503);
      return {ready:health.ok,version:health.version,issues:health.checks.filter(c=>!c.ok).map(c=>c.name)};
    }catch{
      return reply.code(503).send({ready:false,issues:['database']});
    }
  });
  app.get('/assistant/bootstrap',async(req,reply)=>{
    const {actor,csrf}=await context(req);
    reply.header('cache-control','private, no-store');
    return {types,subtypes,teamStamp:actor?await scopeStamp(db,actor.id):undefined,account:actor?.id??'guest',csrf:actor?csrf:'',topics:actor?Object.fromEntries(choices(await readTopics(db))):{}};
  });
  for(const file of ['studio-editor.mjs','source-import.mjs','source-import.css','material-skill.mjs','material-skill.css','extract-skill.mjs','extract-skill.css','chat-material.mjs','chat-studio.mjs','studio-dialog.mjs','studio-document.mjs','material-policy.mjs','ai-consent.mjs','assistant.mjs','assistant-memory.mjs','duplicate-review.css','knowledge.css','knowledge.mjs','relationship-ai.mjs','atlas.css','atlas.mjs','capture-chat.mjs','chat-timeline.mjs','capture-chat.css','catalog-columns.mjs','tag-library.mjs','discovery-polish.css','app-theme.css','app-theme.js','document-workspace.css','document-reader.mjs'])app.get('/'+file,async(_r,p)=>p.type(file.endsWith('css')?'text/css':'text/javascript').send(await readFile(new URL('../../web/'+file,import.meta.url))));
  app.get('/document-editor.mjs',async(req,reply)=>{
    if(req.url===editorURL)reply.header('cache-control','public, max-age=31536000, immutable');
    return reply.type('text/javascript').send(editorBytes);
  });
  for(const file of ['markdown-desk.mjs','attachment-viewer.mjs','document-worker.mjs'])app.get('/'+file,async(_r,p)=>p.type('text/javascript').send(await readFile(new URL('../../web/vendor/'+file,import.meta.url))));
  for(const name of ['orbit','Agent','App','Prompt','Skill','Tool','draft','private','public'])app.get('/atlas-media/'+name+'.png',async(_r,p)=>p.type('image/png').send(await readFile(new URL('../../web/atlas-media/'+name+'.png',import.meta.url))));
  app.get('/identity.css',async(_req,reply)=>reply.type('text/css; charset=utf-8').send(await readFile(new URL('../../web/product-shell.css',import.meta.url))));
  app.get('/asset-copy.mjs',async(_req,reply)=>reply.type('text/javascript').send(await readFile(new URL('../../web/asset-copy.mjs',import.meta.url))));
  app.get('/',async(req,reply)=>{
    if(!marketingDir) return reply.redirect('/discover');
    reply.header('content-security-policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    reply.header('cache-control','private, no-store');
    const html=await readFile(join(marketingDir,'index.html'),'utf8');
    const {actor}=await context(req);
    // Never source these examples from the signed-in user's mixed catalog.
    const examples:Record<string,unknown>={};
    for(const {type,id,title,summary,tags} of await assets.examples().catch(()=>{
      process.stderr.write('Public example cards unavailable.\n');return [];
    })){
      const key=type==='ai_app'?'app':type;
      examples[key]={id,title,copy:summary,code:type.replace('_',' ').toUpperCase(),tags:tags.split(/[,，、]/).map(t=>t.trim()).filter(Boolean).slice(0,3)};
    }
    const entry=actor?html.replace('class="account-entry" href="/login">登录','class="account-entry" href="/workspace">我的资产'):html;
    return send(reply,entry.replace('<body>',()=>'<body><script type="application/json" id="public-examples">'+JSON.stringify(examples).replace(/</g,'\\u003c')+'</script>'));
  });
  app.get('/galaxy.js',async(_req,reply)=>marketingDir?reply.type('text/javascript').send(await readFile(join(marketingDir,'galaxy.js'))):reply.code(404).send());
  app.get('/iceblue-wechat.jpg',async(_req,reply)=>marketingDir?reply.type('image/jpeg').send(await readFile(join(marketingDir,'iceblue-wechat.jpg'))):reply.code(404).send());
  registerShellResources(app);
  registerProductAssets(app);
  async function discoveryQuery(req:FastifyRequest,actor:Awaited<ReturnType<typeof store.actor>>,focused=false){
    const raw=req.query as Record<string,string>, all=await readTopics(db);
    const mine=raw.scope==='mine',following=raw.feed==='following',mixed=!!actor&&!following&&raw.scope!=='public';
    if(mixed)all.push({id:'__unassigned',name:'未分类',slot:20});
    const [label,sub='']=(typeof raw.type==='string'?raw.type:'').split(':');
    const type=({'Prompt':'prompt','Skill':'skill','Tool':'tool','Agent':'agent','AI App':'ai_app'} as Record<string,string>)[label]??'';
    const subtype=({'MCP Server':'mcp_server',API:'api',CLI:'cli','插件':'plugin','其他':'other'} as Record<string,string>)[sub]??'';
    const full=raw.mode==='fulltext'||raw.mode==='semantic';
    const sort=raw.sort&&raw.sort!=='relevance'?raw.sort:full?'updated':'recommended';
    const f=filters({mode:raw.mode,q:raw.q,type,subtype,tag:raw.tag,topic_id:all.find(t=>t.name===raw.topic)?.id,days:raw.days,status:raw.status,sort,cursor:raw.cursor,
      limit:focused||full?raw.limit:undefined},focused?50:full?100:300,focused?12:full?20:300);
    f.blend=!f.mode&&!!f.q;
    if(following&&!actor||mine&&(!mixed||following))throw new BadQuery();
    const canRecover=mixed&&actor?.role==='admin',onlyDeleted=canRecover&&raw.deleted==='1';
    if(raw.saved&&!['star','favorite'].includes(raw.saved))throw new BadQuery();
    const access:Access={saved:raw.saved||undefined,savedBy:raw.saved?actor?.id:undefined,seat:mixed?(await seat(db,actor!.id))?.id:undefined,mine,viewer:mixed?actor?.id:undefined,following:following?actor?.id:undefined,interests:actor?.interests,deleted:onlyDeleted?'only':undefined};
    return {f,access,topics:all,mixed,canRecover,onlyDeleted,mine};
  }
  async function discoveryResult(req:FastifyRequest,actor:Awaited<ReturnType<typeof store.actor>>){
    const {f,access,...meta}=await discoveryQuery(req,actor);
    const result=await discover(db,f,access,postOrigins);
    // Public surfaces show admin display names; an owner's own working revision keeps original text.
    const names=await publicLabelsBatch(db,result.items.map(a=>a.revision));
    for(const item of result.items){
      if(item.visibility==="team"||access.viewer&&item.owner===access.viewer)continue;
      applyPublicNames(item.content,item.revision,names);
    }
    return {...result,...meta};
  }
  app.get('/discovery-focus/:id',async(req,reply)=>{
    const {id}=req.params as {id:string};
    try{
      const {actor}=await context(req);
      reply.header('x-catalog-account',actor?.id??'guest');
      const {f,access}=await discoveryQuery(req,actor,true);
      const result=uuid.test(id)&&await focus(db,id,f,access,postOrigins,(req.query as Form).depth==='2');
      return result||reply.code(404).send({error:'NOT_FOUND'});
    }catch(error){if(error instanceof BadQuery)return reply.code(400).send({error:'INVALID_QUERY',...(error.message===queryHint?{message:queryHint}:{})});throw error;}
  });
  app.get('/discovery-data',async(req,reply)=>{
    try{
      const {actor}=await context(req);
      reply.header('x-catalog-account',actor?.id??'guest');
      const found=await discoveryResult(req,actor);
      const graph=(req.query as {view?:string}).view==='relations'?await network(db,found.mixed?actor!.id:null,{assets:found.items.map(item=>item.id)}):undefined;
      return {...found,items:discoveryData(found.items),network:graph};
    }
    catch(error){if(error instanceof BadQuery)return reply.code(400).send({error:'INVALID_QUERY',...(error.message===queryHint?{message:queryHint}:{})});throw error;}
  });
  app.post('/admin/duplicates',async(req,reply)=>{
    const {actor,csrf}=await context(req);
    const form=(req.body??{}) as Form;
    if(actor?.role!=='admin'||!equalHex(field(form,'csrf'),csrf))return reply.code(403).send();
    const status=await decide(db,actor.id,form);
    if(status===303)return reply.redirect('/discover?view=list&duplicates=1&done=1',303);
    const message=status===409?'匹配或版本已变化，请刷新后重试。':'请核对处理权限、处理理由和确认选项。';
    return send(reply,page('未执行处理',`<p>${message}</p><a href="/discover?view=list&duplicates=1">返回重复组</a>`,actor,csrf),status);
  });
  app.get('/discover',async(req,reply)=>{
    const {actor,csrf}=await context(req);
    const {duplicates,after='',done}=req.query as Form;
    if(duplicates==='1'){
      reviewPages.add(req);
      if(actor?.role!=='admin')return reply.code(403).send();
      if(typeof after!=='string'||after&&!uuid.test(after))return reply.code(400).send();
      return send(reply,page('疑似重复',await moderationPage(db,actor.id,csrf,after,done==='1'),actor,csrf));
    }
    let found;
    try{found=await discoveryResult(req,actor);}catch(error){if(error instanceof BadQuery)return send(reply,page('筛选条件无效',(error.message===queryHint?'<p>'+queryHint+'</p>':'')+'<a href="/discover">清除筛选并返回发现</a>',actor,csrf),400);throw error;}
    reply.header('content-security-policy',"default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if(found.onlyDeleted)reviewPages.add(req);
    const rows=found.items.map(a=>({...a,version:0,working_status:'draft' as const,working_revision_id:a.revision,published_revision_id:a.revision,hidden_at:null}));
    const tabs=actor?`<div class="feed-tabs"><a href="/discover" class="secondary"${found.mixed&&!found.mine?' aria-current="page"':''}>全部资产</a><a href="/discover?scope=mine" class="secondary"${found.mine?' aria-current="page"':''}>仅看我的</a><a href="/discover?feed=following" class="secondary"${(req.query as Form).feed==='following'?' aria-current="page"':''}>我的关注</a>${actor.role==='admin'?'<a class="secondary" href="/discover?view=list&duplicates=1">疑似重复</a>':''}</div>`:'';
    const fallback=`<ul class="asset-list">${found.items.map(a=>`<li><a href="${a.visibility==='deleted'?'/workspace/':'/assets/'}${a.id}${a.visibility==='deleted'?'?read=1':''}">${esc(a.content.title||'未命名资产')}</a> · ${esc(a.topic_name||'未分类')}${a.visibility==='deleted'?' · 已删除':''}</li>`).join('')}</ul>`;
    const restored=(req.query as {restored?:string}).restored;
    const notice=found.canRecover&&['draft','private','public'].includes(restored??'')?`<p class="atlas-recovery-notice" role="status">资产已恢复为${restored==='public'?'公开':restored==='private'?'私有':'草稿'}，原所有者不变。</p>`:'';
    const markup=discoveryView(discoveryData(found.items),found.mixed?fallback:assetList(rows,false),{
      ...{query:req.url.split('?')[1]??'',search:{requested_mode:found.requested_mode,effective_mode:found.effective_mode,
        fallback_reason:found.fallback_reason,pagination_reset:found.pagination_reset}},
      topics:found.topics,total:found.total,next:found.next_cursor,mixed:found.mixed,
      canRecover:found.canRecover,onlyDeleted:found.onlyDeleted,tabs,notice,account:actor?.id??'guest'
    });
    return send(reply,page('发现',markup,actor,csrf,'<script type="module" src="'+discoveryScript+'" ></script>','discovery'));
  });
  app.get('/copy-code.js',async(_req,reply)=>reply.type('text/javascript').send(copyCodeScript));
  const invalidCode='用户名 Code 格式不正确或为系统保留名，请换一个。';
  for(const kind of ['register','login'] as const) {
    const title=kind==='register'?'注册':'登录';
    const socialTarget=(req:FastifyRequest)=>{
      const {app,work,sandbox}=req.query as Form
      if(kind==='login'&&typeof sandbox==='string'){
        const path=sandbox.split('?')[0];
        if((namedPath(path)||isHome(path)||/^\/APP\/[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+-[a-f0-9-]{36}\/$/.test(path))
          && /^(?:\?(?:preview=1(?:&work=[a-f0-9-]{36})?|work=[a-f0-9-]{36}(?:&preview=1)?))?$/.test(sandbox.slice(path.length)))return sandbox
      }
      return kind==='login'&&app==='sociosync'?'/APP/RexHua/SocioSync/'+(typeof work==='string'&&uuid.test(work)?'?work='+work:''):''
    }
    const target=(req:FastifyRequest)=>{
      const id=(req.query as Form).asset;
      return kind==='login'&&typeof id==='string'&&uuid.test(id)?id:'';
    };
    const loginForm=(req:FastifyRequest,error='')=>{
      const form=authForm(kind,error,target(req))
      if(!socialTarget(req))return form
      if((req.query as Form).sandbox===socialTarget(req))return form.replace(/action="[^"]*"/,'action="/login?sandbox='+encodeURIComponent(socialTarget(req))+'"')
      const work=socialTarget(req).split('?work=')[1]
      return form.replace(/action="[^"]*"/,'action="/login?app=sociosync'+(work?'&amp;work='+work:'')+'"')
    }
    app.get(`/${kind}`,async(req,reply)=> (await context(req)).actor?reply.redirect(socialTarget(req)||(target(req)?'/assets/'+target(req):'/settings')):send(reply,page(title,loginForm(req))));
    app.post<{Body:Form}>(`/${kind}`,async(req,reply)=>{
      const fail=(message:string,code:number)=>send(reply,page(title,loginForm(req,message)),code);
      if(!req.headers['content-type']?.startsWith('application/x-www-form-urlencoded')) return fail('请从网页表单提交。',415);
      const form=req.body??{};
      const email=field(form,'email').trim().toLowerCase(),password=field(form,'password'),nickname=field(form,'nickname').trim();
      if(!emailPattern.test(email)||email.length>254||!password) return fail('请填写有效邮箱和密码。',400);
      if(kind==='register' && (!nickname||nickname.length>40)) return fail('请填写昵称。',400);
      const code=field(form,'user_code');
      if(kind==='register'&&!validCode(code)) return fail(invalidCode,400);
      if(!allowAuth(req.ip)) return fail('请求过于频繁，请稍后重试。',429);
      hashes++;
      try {
        if(kind==='register') {
          const token=await store.register(email,nickname,await hashPassword(password),code);
          if(!token) return fail('邮箱或用户名 Code 已被使用。已有账号请登录。',409);
          return reply.header('set-cookie',setSessionCookie(token,secure)).redirect('/settings',303);
        }
        const account=await store.credential(email);
        if(!await checkPassword(password,account?.password_hash)||!account) return fail('邮箱或密码不正确。',401);
        const token=await store.issue(account.id,sessionToken(req.headers.cookie));
        return reply.header('set-cookie',setSessionCookie(token,secure)).redirect(socialTarget(req)||(target(req)?'/assets/'+target(req):'/discover'),303);
      } finally { hashes--; }
    });
  }
  app.get('/settings',async(req,reply)=>{
    const {actor,csrf}=await context(req);
    if(!actor) return reply.redirect('/login');
    return send(reply,page('个人设置',await myTeam(db,actor.id)+'<p><a href="/settings/security">账号安全与恢复</a> · <a href="/settings/tokens">CLI 授权</a></p>'+settingsForm(actor,csrf,(req.query as {saved?:string}).saved==='1','',choices(await readTopics(db))),actor,csrf));
  });
  app.post<{Body:Form}>('/settings',async(req,reply)=>{
    const {actor,csrf}=await context(req);
    if(!actor) return reply.redirect('/login',303);
    const form=req.body??{};
    if(!equalHex(field(form,'csrf'),csrf)) return send(reply,page('请求无效','<p>请重新打开设置页。</p>',actor,csrf),403);
    const nickname=form.nickname===undefined?actor.nickname:field(form,'nickname').trim(),bio=form.bio===undefined?actor.bio:field(form,'bio').trim();
    const interests=[...new Set([form.interests??[]].flat())];
    const available=choices(await readTopics(db));
    if(!nickname||nickname.length>40||bio.length>300||interests.some(id=>!available.some(([valid])=>id===valid))) return send(reply,page('个人设置',settingsForm(actor,csrf,false,'请检查资料和兴趣。',available),actor,csrf),400);
    const fail=(error:string,status:number)=>send(reply,page('个人设置',settingsForm(actor,csrf,false,error,available),actor,csrf),status);
    if(actor.user_code&&form.user_code!==undefined&&form.user_code!==actor.user_code)
      return fail('用户名 Code 已绑定，不能修改。',409);
    const claim=actor.user_code||form.user_code===undefined||form.user_code===''?null:field(form,'user_code');
    if(claim!==null&&!validCode(claim)) return fail(invalidCode,400);
    if(!await store.save(actor.id,nickname,bio,interests,claim)) return fail('该 Code 已被使用或账号已绑定，请刷新后重试。',409);
    return reply.redirect('/settings?saved=1',303);
  });
  app.post<{Body:Form}>('/logout',async(req,reply)=>{
    const {actor,token,csrf}=await context(req);
    if(actor && !equalHex(field(req.body??{},'csrf'),csrf)) return send(reply,page('请求无效','<p>请重新打开页面。</p>',actor,csrf),403);
    await store.revoke(token);
    return reply.header('set-cookie',setSessionCookie('',secure)).redirect('/discover',303);
  });
  app.get('/admin/topics',async(req,reply)=>{
    const {actor,csrf}=await context(req);
    if(!actor) return send(reply,page('请先登录','<p>此入口仅供系统管理员使用。</p>'),401);
    if(actor.role!=='admin') return send(reply,page('无访问权限','<p>仅系统管理员可查看主题管理。</p>',actor,csrf),403);
    const saved=(req.query as {saved?:string}).saved;
    const notice=saved==='add'?'已新增主题。':saved==='rename'?'已保存主题名称。':saved==='remove'?'已移除主题。':'';
    return send(reply,page('主题管理',topicManager(await readTopics(db),csrf,notice),actor,csrf));
  });
  app.post<{Body:Form}>('/admin/topics',async(req,reply)=>{
    const {actor,csrf}=await context(req),form=req.body??{};
    if(!actor||actor.role!=='admin'||!equalHex(field(form,'csrf'),csrf))return reply.code(403).send();
    const action=field(form,'action'),id=field(form,'id'),name=field(form,'name').trim();
    const showError=async(message:string,code:number)=>send(reply,page('主题管理',topicManager(await readTopics(db),csrf,'',message),actor,csrf),code);
    if(!['add','rename','remove'].includes(action)||(action!=='remove'&&(!name||name.length>20)))return showError('请输入 1–20 个字符的主题名称。',400);
    if(action==='remove'&&(await readTopics(db)).some(t=>t.id===id&&t.slot<5))return showError('前五个固定主题不可移除。',409);
    try{if(await changeTopic(db,action,id,name))return reply.redirect('/admin/topics?saved='+action,303);}
    catch(error){
      const code=(error as {code?:string}).code;
      if(code==='23505')return showError('主题名称已存在，请换一个名称。',409);
      if(!['23001','23503'].includes(code??''))throw error;
    }
    return showError(action==='add'?'无法新增主题：名称重复或已达到 20 个。':action==='remove'?'无法移除主题：该主题不存在，或仍被资产使用。':'该主题不存在，请刷新后重试。',409);
  });

  // ---- 资产路由 ----
  let uploadSlots=0;
  const notFound=(reply:FastifyReply)=>send(reply,page('未找到','<p>资产或附件不存在，或不可访问。</p>'),404);
  async function editable(actor:NonNullable<Awaited<ReturnType<typeof store.actor>>>,id:string){
    if(!uuid.test(id))return;
    return (await assets.owned(actor.id,id))[0]??(actor.role==='admin'?await assets.deleted(id,actor.id):undefined);
  }
  async function writeAsset(req:FastifyRequest,reply:FastifyReply,id?:string,linked=false){
    const {actor,csrf}=await context(req);
    if(!actor) return reply.redirect('/login',303);
    const current=id?await editable(actor,id):undefined;
    if(id&&!current) return notFound(reply);
    const multipartRequest=req.isMultipart();
    if(multipartRequest && (!files||uploadSlots>=2)) return reply.code(files?429:415).send();
    const release=reserveTransfer(multipartRequest?Number(req.headers['content-length']):0);
    if(multipartRequest) uploadSlots++;
    try {
      const {form,upload}=await parseAssetForm(req);
      if(!equalHex(assetField(form,'csrf'),csrf)) return send(reply,page('请求无效','<p>请重新打开页面。</p>',actor,csrf),403);
      const type=current?.type??assetField(form,'type');
      if(!isType(type)) return send(reply,page('请选择资产类型',''),400);
      const available=choices(await readTopics(db));
      const retry=assetField(form,'confirm_duplicate')?assetField(form,'duplicate_action'):'';
      const action=assetField(form,'action')||(['save-draft','restore','publish','save'].includes(retry)?retry:
        current?.deleted_at&&assetField(form,'confirm_duplicate')?'restore':Object.hasOwn(form,'visibility')?'save':'save-draft');
      if(!linked&&Object.hasOwn(form,'handoff'))return expiredEditor(reply,actor,csrf);
      const transfer=linked?await handoff(req,actor.id,form.handoff,id):undefined;
      if(linked&&(!transfer||transfer.docId!==form.docId||!['preview','resume','save'].includes(action)||(!assetField(form,'action')&&retry!=='save')||
         form.type!==transfer.draft.type||form.seq!=='studio:0'||
         assetField(form,'visibility')==='public'||form.sourceRevision))return expiredEditor(reply,actor,csrf);
      const recovery=Boolean(current?.deleted_at);
      if(action==='restore'&&!recovery)return notFound(reply);
      if(!(recovery?['restore','preview','resume']:['save','save-draft','preview','resume','publish','withdraw','delete']).includes(action)||(!current&&['withdraw','delete'].includes(action))) return send(reply,page('操作无效',''),400);
      const expected=Number(assetField(form,'version'));
      const conflict=()=>{
        // Keep only the submitter's editable text. Never echo CSRF, file handles or server state.
        const copy=contentKeys(type).filter(k=>typeof form[k]==='string'&&form[k]).map(k=>
          `<label>${esc(k)}<textarea readonly rows="${k==='body'?12:2}">
${esc(String(form[k]))}</textarea></label>`).join('');
        return send(reply,page('版本冲突',`<section class="wb-paper"><h1>版本冲突，未覆盖现有内容</h1>
          <p>请复制下方未保存的文字，再核对最新工作稿和团队发布状态。附件需重新选择。</p>
          <div class="fields">${copy}</div><a href="${current?'/workspace/'+current.id:'/workspace'}">重新载入</a></section>`,actor,csrf),409);
      };
      if(transfer?.conflict||current&&(expected!==current.version||transfer&&current.version!==transfer.version)) return conflict();
      if(action==='delete'&&current)return reply.redirect('/workspace/'+current.id+'/delete',303);
      if(current&&action==='withdraw') {
        const target=assetField(form,'target')==='private'?'private':'draft';
        if(action==='withdraw'&&target==='private'&&validate(type,current.content,true,available)) return send(reply,page('请先补齐私有稿','<p>可以先撤回为草稿，或补齐当前工作稿再转为私有。</p>',actor,csrf),400);
        if(!await assets.removePublic(actor.id,current.id,expected,action,target)) return conflict();
        return reply.redirect('/workspace/'+current.id,303);
      }
      const selected=assetField(form,'visibility');
      if(Object.hasOwn(form,'visibility')&&!['draft','private','public'].includes(selected)&&!(recovery&&!selected))return send(reply,page('状态无效','<p>请重新选择资产状态。</p>'),400);
      const status=(selected|| (action!=='save-draft'?assetField(form,'saveStatus'):''))==='private'?'private':'draft';
      const publish=action==='publish'||(['save','restore'].includes(action)&&selected==='public');
      const unpublish=!transfer&&action==='save'&&Boolean(selected)&&!publish&&!!current?.published_revision_id;
      const docId=assetField(form,'docId');
      const assetId=current?.id??(uuid.test(docId)?docId:randomUUID());
      if(docId&&docId!==assetId)return notFound(reply);
      // Older workspaces reject this nonnumeric sequence before preview or writes.
      const seq=transfer?'0':draftToken(form.seq);
      if(!seq)return reply.code(400).send();
      const matches=(draft:Awaited<ReturnType<typeof draftFor>>)=>matchesDraft(draft,seq,current?.version??0,type);
      const snapshot=await draftFor(db,actor.id,assetId);
      if(!recovery&&!matches(snapshot)&&action!=='preview'&&action!=='resume')return conflict();
      if(!current&&docId&&(await db.query('SELECT id FROM assets WHERE id=$1',[docId])).rows.length)return conflict();
      const checkedFile=upload?attachmentFor(type,upload):undefined;
      const pathTopic=available.some(([topic])=>topic===assetField(form,'topic'))?assetField(form,'topic'):'';
      const file=checkedFile&&upload?locateAttachment(checkedFile,pathTopic,type,assetId,upload.bytes,assetField(form,'attachmentAccess')!=='inherit'):checkedFile;
      const removeAttachment=assetField(form,'removeAttachment')==='1';
      const refs=await resolveFiles(db,actor.id,assetId,type,form,current);
      if(!refs||upload&&form.fileRefs!==undefined)return send(reply,page('附件无效','<p>请检查附件数量和权限。</p>',actor,csrf),400);
      const source=await materialSource(db,current,form.sourceRevision,!recovery&&matches(snapshot)?snapshot:undefined);
      if(!source)return notFound(reply);
      const {materials,valid:materialsValid}=await resolveMaterials(db,actor.id,assetId,recovery?undefined:form.materials,source.prior,postOrigins);
      const submitted=contentFrom(type,form,undefined,action==='resume'||action==='preview');
      if(current?.content.experience)submitted.experience=current.content.experience;
      if(source.revision&&current&&!recovery){
        const revision=await historical(db,current.id,source.revision);
        if(!revision)return notFound(reply);
        submitted.experience=revision.experience??null;
      }
      // A textarea submits CRLF even when its source uses mixed line endings.
      // Compare the raw field, before trimming, against this exact working revision.
      if(transfer&&current){
        submitted.license=current.content.license;
        submitted.releaseNote=current.content.releaseNote;
      }
      const originalBody=transfer?.draft.values.body??current?.content.body;
      if((transfer||current&&(action==='save'||action==='save-draft'))&&!current?.content.bodyHtml&&!form.bodyHtml&&
         typeof form.body==='string'&&typeof originalBody==='string'){
        const original=originalBody;
        if(form.body===original||form.body===original.replace(/\r\n?|\n/g,'\r\n'))submitted.body=original;
      }
      const {content,overflow}=prepareBody({...attached(submitted,file?[file]:refs),materials},postOrigins);
      const previewPublic=(action==='preview'||action==='resume')&&selected==='public';
      const visibility=recovery&&!selected?'':publish||previewPublic?'public':status;
      const reselect=!!upload||assetField(form,'reselect')==='1';
      let normalized=content;
      let review:Review={matches:[]};
      const draft=async()=>hydrate(db,actor.id,recovery?{...normalized,materials:undefined}:normalized,true);
      const render=async(error:string,code:number)=>send(reply,page(current?'编辑资产':'新建资产',editor({type,handoff:transfer?.key,review:reviewPanel(review,action),content:await draft(),knowledge:current&&!recovery?await connections(db,current.id,actor.id,csrf):undefined,csrf,current,docId:assetId,seq,sourceRevision:source.revision,error,canUpload:!!files,reselect,removeAttachment,resumed:action==='resume',attachmentAccess:assetField(form,'attachmentAccess'),saveStatus:visibility,available}),actor,csrf),code);
      if(overflow)return render(referenceLimit,400);
      try{normalized=await normalizeRefs(db,actor.id,content,postOrigins);}
      catch(e){if(e instanceof Error&&e.message===ambiguousReference)return render(ambiguousReference,400);throw e;}
      if(!materialsValid)return render('资料无效。请检查权限和地址，本站资产请使用「引用已有资产」。',400);
      if(action==='resume')return render('',200);
      if(upload&&!file) return render('附件类型、内容或大小不符合要求。',400);
      if(action==='restore'&&!selected)return render('请选择要恢复为草稿、私有还是公开。',400);
      const error=action==='preview'?'':validate(type,content,publish||(!selected&&status==='private'),available,publish||status==='private');
      if(error) return render(error,400);
      if(action==='preview') return send(reply,page('资产预览',assetPreview({type,content:await draft(),csrf,current,available,visibility,removeAttachment,reselect,values:{...form,sourceRevision:source.revision}}),actor,csrf),200);
      if(publish&&content.experience){
        try{await verifySaved(db,configuration(postOrigins),assetId,content.experience);}
        catch{return render('体验包不可用，请核对工作稿和托管配置。',409);}
      }
      const submissionError=await checkSubmission(db,content,publish,current?.content);
      if(submissionError)return render(submissionError,400);
      if(current?.hidden_at&&publish) return render('已隐藏的资产不能直接重新公开。',409);
      const staleWrite=new Error('Stale asset version');
      let committed=false,persisted=false;
      const save=async(conn:Db)=>{
        const latest=await draftFor(conn,actor.id,assetId);
        if(!recovery&&!matches(latest))return false;
        review=await inspect(conn,current?.owner??actor.id,current?.id??'',type,normalized,
          [action,visibility,publish,unpublish].join(':'),current?.version??0,assetField(form,'confirm_duplicate'),true,actor.id,docId||current?.id||'');
        if(review.confirmation)return false;
        if(upload&&file&&files){await files.write(file,upload);persisted=true;}
        // Resolve the editor tag picker (names plus aligned tag_ids) to stable ids.
        // Runs in the same transaction as revision and binding writes.
        const tagOwner=recovery&&current?.owner?current.owner:actor.id;
        const tagNames=content.tags.split(/[,，、]/u).map(s=>s.trim()).filter(Boolean);
        // Keep empty slots: tag_ids[i] is position-aligned with tagNames[i], so never compact it.
        const rawIdSlots=assetField(form,'tag_ids').split(',');
        if(rawIdSlots.slice(tagNames.length).some(id=>id.trim()))throw new TagPolicyError('TAG_INVALID','标签选择与名称不匹配。');
        const tagSelections=tagNames.map((name,i)=>{
          const id=(rawIdSlots[i]??'').trim();
          // A non-empty slot is an explicit choice: even a malformed/unknown id must reject,
          // never silently fall back to name-based creation (AC06).
          return id?{id}:{name};
        });
        const tagPlan=await planTags(conn,tagOwner,tagSelections,current?.working_revision_id??null);
        content.tags=tagPlan.labels.join(', ');
        const resolvedError=await checkSubmission(conn,content,publish,current?.content);
        if(resolvedError)throw new TagPolicyError('TAG_INVALID',resolvedError);
        const tagBindings:PlannedTag[]=tagPlan.bindings;
        const writer=assetStore(conn,postOrigins);
        if(current){
          if(!await writer.update(actor.id,current.id,expected,content,status,publish,unpublish,recovery,tagBindings))throw staleWrite;
        }else{
          if((await conn.query('SELECT id FROM assets WHERE id=$1',[assetId])).rows.length)throw staleWrite;
          await writer.create(actor.id,type,content,status,publish,assetId,tagBindings);
        }
        if(recovery)await conn.query(`INSERT INTO duplicate_decisions(id,actor,first_id,second_id,first_version,second_version,operation,target,reason,first_revision,second_revision)
          SELECT $1,$2,id,id,$4,$4,'restore',id,$5,$6,working_revision_id FROM assets WHERE id=$3`,[randomUUID(),actor.id,assetId,expected,'管理员恢复资产：'+visibility,current!.working_revision_id]);
        if(!recovery&&latest)await conn.query('DELETE FROM document_drafts WHERE owner_id=$1 AND doc_id=$2 AND seq=$3',[actor.id,assetId,seq]);
        return true;
      };
      try {
        const feedback=req.headers.accept?.includes('text/html')?'?saved='+(publish?'published':status)+(unpublish?'&withdrawn=1':''):'';
        committed=transfer?await transfer.commit(fn=>db.serialized!(assetId,fn),save)
          :await (db.serialized?db.serialized(assetId,save):save(db));
        if(review.confirmation)return render('',409);
        if(!committed)return conflict();
        if(publish&&!recovery)await afterPublish(actor.id,assetId,current?.published_revision_id);
        return reply.redirect(recovery?'/discover?view=list&restored='+encodeURIComponent(publish?'public':status):'/workspace/'+assetId+feedback,303);
      } catch(error){
        if(error instanceof StudioError)return expiredEditor(reply,actor,csrf);
        if(error instanceof ReviewUnavailable)return render('查重暂时不可用，内容未提交。请稍后重试。',503);
        if(error===staleWrite)return conflict();
        if(error instanceof TagPolicyError)return render(error.message,400);
        if((error as {code?:string}).code==='23503')return render('主题已变更，请重新选择。',409);throw error;}
      finally {if(persisted&&!committed&&file&&files) await files.remove(file);}
    } finally {release();if(multipartRequest) uploadSlots--;}
  }

  app.get('/workspace',async(req,reply)=>{
    const {actor,csrf}=await context(req);
    if(!actor) return reply.redirect('/login');
    const query=req.query as Form;
    const q=field(query,'q').trim(),tag=field(query,'tag').trim().toLowerCase(),days=field(query,'days');
    if(tooLong(q)||tag.length>80||!periods.includes(days))return send(reply,page('筛选条件无效','<p>'+(tooLong(q)?queryHint:'请检查标签长度与时间范围。')+'</p><a href="/workspace">清除筛选</a>',actor,csrf),400);
    const size=['20','50','100'].includes(field(query,'page_size'))?Number(query.page_size):20;
    let current=/^[1-9]\d{0,7}$/.test(field(query,'page'))?Number(query.page):1;
    const statuses=[['','全部状态'],['public','公开'],['private','私有'],['draft','草稿'],['hidden','已隐藏']];
    if(actor.role==='admin')statuses.push(['deleted','已删除']);
    const status=statuses.some(([v])=>query.status===v)?field(query,'status'):'';
    const extras=req.query as {type?:string;sort?:string;removed?:string};
    const type=extras.type&&isType(extras.type)?extras.type:'',sort=['name',...sorts].includes(extras.sort||'')?extras.sort!:'recent';
    const topics=[['','全部主题'],...(await readTopics(db)).map(t=>[t.id,t.name]),['__unassigned','未分类']];
    const requested=(req.query as Form).topic_id;
    const topic_id=topics.find(([id])=>id===requested)?.[0]??'';
    if(query.mode==='fulltext'||query.mode==='semantic'){
      const params=new URLSearchParams({scope:'mine',view:'list',mode:query.mode,limit:String(size)});
      const topic=topics.find(([id])=>id===topic_id)?.[1];
      const order=sort==='recent'?'updated':sort==='name'?'title':sort;
      for(const [k,v] of Object.entries({q,tag,days,type:type?types[type]:'',topic:topic_id?topic:'',sort:order,
        ...(status==='deleted'?{deleted:'1'}:{status})}))if(v)params.set(k,v);
      return reply.redirect('/discover?'+params,303);
    }
    if(status==='deleted')reviewPages.add(req);
    const getPage=(page:number)=>assets.owned(actor.id,undefined,{blend:true,q,status,type,sort,tag,days,size,page,topic:topic_id,includeDeleted:status==='deleted'&&actor.role==='admin'});
    let list=await getPage(current);
    if(!list.length&&current>1)list=await getPage(current=1);
    return send(reply,page('我的资产',workspace(list,{q,status,type,sort,topic_id,tag,days,page:String(current),page_size:String(size)},actor.id,topics,statuses,csrf,extras.removed==='1',await draftLinks(db,actor.id)),actor,csrf,'<script type="module" src="/atlas.mjs"></script>','library'));
  });
  app.post('/workspace/capture',{bodyLimit:768*1024},async(req,reply)=>{
    const {actor,csrf}=await context(req);if(!actor)return reply.redirect('/login',303);
    const form=req.body as Form;if(!equalHex(field(form,'csrf'),csrf))return reply.code(403).send();
    if(form.sessionId!==undefined){
      const chat=await readChat(db,actor.id,field(form,'sessionId'));
      const card=chatCard(chat,Number(field(form,'version')));
      if(!card)return notFound(reply);
      const content=contentFrom(card.type,card.fields);
      const filled=editor({type:card.type,content,csrf,canUpload:!!files,saveStatus:'draft',
        available:choices(await readTopics(db)),notice:'已带入会话卡片 v'+card.version+' · 尚未保存，请核对后保存。'});
      return send(reply,page('新建资产',filled,actor,csrf));
    }
    const note=typeof form.note==='string'?form.note:'',type=field(form,'type');
    if(!isType(type)||!note.trim()||note.length>4000)return reply.code(400).send();
    const topics=await readTopics(db);
    let transfer='';
    if(form.suggestions!==undefined){
      try{
        const values=filterSuggestions(type,JSON.parse(field(form,'suggestions')),note,topics);
        transfer=esc(JSON.stringify(values));
      }catch{return reply.code(400).send();}
    }
    const draft=editor({type,content:contentFrom(type,{}),csrf,canUpload:!!files,available:choices(topics)});
    const filled=draft.replace(/(<textarea id="quick-text"[^>]*>)(<\/textarea>)/,(_m,start,end)=>start+'\n'+esc(note)+end);
    return send(reply,page('新建资产',filled+'<template id="atlas-transfer">'+transfer+'</template>',actor,csrf));
  });
  // A pre-handoff service must reject the entire form, including preview
  // and duplicate confirmation, even when scripts are unavailable.
  app.post<{Params:{target:string}}>('/workspace/assistant/editor/submit/:target',{bodyLimit:768*1024},(req,reply)=>{
    const {target}=req.params;
    if(target!=='new'&&!uuid.test(target))return notFound(reply);
    return writeAsset(req,reply,target==='new'?undefined:target,true);
  });
  app.post('/workspace/assistant/editor/check',{bodyLimit:4096},async(req,reply)=>{
    const {actor,csrf}=await context(req);
    const b=req.body as Record<string,string>;
    if(!actor||typeof b?.csrf!=='string'||!equalHex(b.csrf,csrf))return reply.code(403).send();
    const link=await handoff(req,actor.id,b.handoff,b.id);
    return reply.code(!link?409:link.conflict?412:204).send();
  });
  function expiredEditor(reply:FastifyReply,actor:NonNullable<Awaited<ReturnType<typeof context>>['actor']>,csrf:string){
    return send(reply,page('请重新核对','<p role="alert">会话、来源权限或工作版已变化，未保存修改。若有恢复稿，请先在工作区处理。请返回原对话重新核对。</p>',actor,csrf),409);
  }
  async function openProposal(req:FastifyRequest,reply:FastifyReply,actor:NonNullable<Awaited<ReturnType<typeof context>>['actor']>,csrf:string,id?:string){
    const query=req.query as Record<string,string>;
    reply.header('Cache-Control','private, no-store');
    const transfer=await handoff(req,actor.id,query.handoff,id);
    if(!transfer||Object.keys(query).some(k=>k!=='handoff'&&(id||k!=='type')))return expiredEditor(reply,actor,csrf);
    const current=id?await editable(actor,id):undefined;
    if(id&&(!current||current.owner!==actor.id))return expiredEditor(reply,actor,csrf);
    const type=current?.type??query.type;
    if(!isType(type)||type!==transfer.draft.type||current&&current.version!==transfer.version)return expiredEditor(reply,actor,csrf);
    const reloadKey=transfer.consume();
    if(!reloadKey)return expiredEditor(reply,actor,csrf);
    const values=transfer.draft.values;
    const content=current?{...current.content,...values}:contentFrom(type,values,undefined,true);
    if(current&&(current.content.bodyHtml||current.content.refs?.length))content.body=current.content.body;
    const markup=editor({type,current,csrf,reloadKey,docId:transfer.docId,handoff:transfer.key,saveStatus:current?.working_status??'draft',
      content:await hydrate(db,actor.id,content,true),canUpload:!!files,available:choices(await readTopics(db)),
      notice:'来自助手 · 未保存。首次仅保存本人工作版，公开版不变。对话附件不会自动加入资料。'+
        (current&&(current.content.bodyHtml||current.content.refs?.length)?'原稿含富文本或引用，已保留原正文，请在此手动修改。':'')});
    if(!transfer.valid())return expiredEditor(reply,actor,csrf);
    return send(reply,page(current?'编辑资产':'新建资产',markup,actor,csrf));
  }
  app.get('/workspace/new',async(req,reply)=>{
    const {actor,csrf}=await context(req);
    if(!actor) return reply.redirect('/login');
    if(Object.hasOwn(req.query as object,'handoff'))return openProposal(req,reply,actor,csrf);
    const type=(req.query as {type?:string}).type;
    const resume=(req.query as {resume?:string}).resume;
    if(resume){
      const d=await draftFor(db,actor.id,resume);
      if(!d||d.base_version!==0)return notFound(reply);
      return send(reply,page('新建资产',editor({type:d.kind,content:await hydrate(db,actor.id,d.content,true),docId:d.doc_id,seq:d.seq,returning:true,resumed:true,saveStatus:d.visibility,csrf,canUpload:!!files,available:choices(await readTopics(db))}),actor,csrf));
    }
    const assetType:AssetType=type&&isType(type)?type:'prompt';
    return send(reply,page('新建资产',editor({type:assetType,content:contentFrom(assetType,{}),csrf,canUpload:!!files,available:choices(await readTopics(db))}),actor,csrf));
  });
  app.post('/workspace/new',{bodyLimit:768*1024},(req,reply)=>writeAsset(req,reply));
  historyRoutes(app,db,context,postOrigins,files);
  app.get('/workspace/:id',async(req,reply)=>{
    if((req.query as Form).read==='1')return readAsset(req,reply);
    const {actor,csrf}=await context(req);
    if(!actor) return reply.redirect('/login');
    if(Object.hasOwn(req.query as object,'handoff'))return openProposal(req,reply,actor,csrf,(req.params as {id:string}).id);
    const {id}=req.params as {id:string};
    if(!uuid.test(id)) return notFound(reply);
    const current=await editable(actor,id);
    if(!current) return send(reply,page('未找到','<p>资产不存在或已被删除。</p>',actor,csrf),404);
    if(current.deleted_at)reviewPages.add(req);
    const {saved,restored,withdrawn,relationPage}=req.query as {saved?:string;restored?:string;withdrawn?:string;read?:string;from?:string;index?:string;relationPage?:string};
    const {revision,resume}=req.query as {revision?:string;resume?:string};
    if(revision!==undefined&&resume!==undefined)return reply.code(400).send();
    const notice=restored==='1'&&!current.deleted_at&&!current.hidden_at
      ?'已恢复为新工作版'+(current.published_revision_id?'，公开版未改变':'')+'。'
      :saved==='published'&&current.published_revision_id===current.working_revision_id&&!current.hidden_at?'资产已公开，可通过公开版链接查看。':saved===current.working_status?`已保存${saved==='private'?'私有工作稿':'草稿'}。${current.published_revision_id?'当前公开版本没有改变。':withdrawn==='1'?'旧公开版本已下架。':''}`:'';
    const d=current.deleted_at?undefined:await draftFor(db,actor.id,id);
    if(revision&&d)return send(reply,page('尚有恢复稿',`<div class="doc-recover">请先查看并处理恢复稿，再载入历史版本。<a href="/workspace/${id}?resume=1">查看恢复稿</a></div>`,actor,csrf),409);
    if(resume==='1'&&d&&d.base_version!==current.version){
      const warning=`<div class="reading-bar"><div><p class="reading-notice" role="alert">当前版本已变更 · 恢复稿只读</p>
        <p>请复制需要保留的内容后再丢弃恢复稿。当前保存版不会改变。</p><a href="/workspace/${id}">返回当前版本</a></div>
        <form method="post" action="/workspace/discard">
         <input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="docId" value="${id}">
         <input type="hidden" name="seq" value="${esc(d.seq)}"><input type="hidden" name="returnToEditor" value="1">
         <label class="choice"><input type="checkbox" required>已保留所需内容</label>
         <button class="secondary studio-button">丢弃恢复稿</button></form></div>`;
      return send(reply,page('只读恢复稿',warning+assetDetail(d.kind,await hydrate(db,actor.id,d.content),undefined,undefined,undefined,undefined,id),actor,csrf));
    }
    const old=revision&&!current.deleted_at?await historical(db,id,revision):undefined;
    if(revision&&!old)return notFound(reply);
    const loaded=resume==='1'&&d?.base_version===current.version?d:undefined;
    const message=old?'已载入历史版本，尚未提交。请检查附件权限后再保存。':d&&d.base_version!==current.version?'当前版本已变更，请先核对恢复稿。':notice;
    const review=notice&&!old&&!loaded&&!current.deleted_at
      ?await inspect(db,actor.id,id,current.type,current.content,'read',current.version).catch(()=>undefined):undefined;
    return send(reply,page('编辑资产',(current.deleted_at?'':await publicationBar(db,actor.id,id,current.working_revision_id))+editor({type:current.type,review:review?reviewPanel({matches:review.matches}):'',content:await hydrate(db,actor.id,current.deleted_at?{...current.content,materials:undefined}:old??loaded?.content??current.content,true),knowledge:current.deleted_at?undefined:await connections(db,id,actor.id,csrf,{relationPage}),csrf,current,notice:message,seq:d?.seq,sourceRevision:old?revision:undefined,saveStatus:loaded?.visibility,pending:!!d&&!loaded,returning:!!loaded,resumed:!!loaded||!!old,canUpload:!!files,available:choices(await readTopics(db))}),actor,csrf));
  });
  app.post<{Params:{id:string}}>('/workspace/:id',{bodyLimit:768*1024},(req,reply)=>writeAsset(req,reply,req.params.id));
  app.get('/workspace/:id/delete',async(req,reply)=>{
    const {actor,csrf}=await context(req);
    if(!actor)return reply.redirect('/login');
    const {id}=req.params as {id:string};
    const item=uuid.test(id)?(await assets.owned(actor.id,id))[0]:undefined;
    if(!item)return notFound(reply);
    return send(reply,page('确认删除资产',`<div class="editor-danger delete-confirm"><div><h2>${esc(item.content.title||'未命名资产')}</h2><p>删除后仅系统管理员可以查看或恢复。${item.published_revision_id?'当前公开链接会立即失效。':''}</p></div><form method="post" action="/workspace/${id}/delete" class="actions"><input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="version" value="${item.version}"><a class="secondary" href="/workspace/${id}">取消</a><button class="primary studio-delete" type="submit">确认删除</button></form></div>`,actor,csrf));
  });
  app.post<{Params:{id:string};Body:Form}>('/workspace/:id/delete',async(req,reply)=>{
    if(field(req.body??{},'action'))return reply.code(400).send();
    const {actor,csrf,token}=await context(req);
    if(!actor)return reply.redirect('/login',303);
    const {id}=req.params;
    if(!equalHex(field(req.body??{},'csrf'),csrf))return reply.code(403).send();
    const item=uuid.test(id)?(await assets.owned(actor.id,id))[0]:undefined;
    if(!item)return notFound(reply);
    const version=Number(field(req.body??{},'version'));
    if(!Number.isSafeInteger(version)||version!==item.version||!await withIdentity(db,token,actor.id,async tx=>{
      const locked=await tx.query('SELECT id FROM assets WHERE id=$1 AND owner_id=$2 AND version=$3 AND deleted_at IS NULL FOR UPDATE',[id,actor.id,version]);
      if(!locked.rows.length)return false;
      if((await tx.query(`SELECT FROM assets WHERE id=$1 AND NOT (${unshared})`,[id])).rows.length)
        await appendEvent(tx,'withdraw',actor.id,{asset:id,revision:item.working_revision_id});
      if(!await assetStore(tx).removePublic(actor.id,id,version,'delete',item.working_status))throw Error('Delete conflict');
      return true;
    }))
      return send(reply,page('版本已变更',`<p>资产已更新，请重新核对后再删除。</p><a href="/workspace/${id}">返回编辑</a>`,actor,csrf),409);
    return reply.redirect('/workspace?removed=1',303);
  });
  app.get('/assets/:id',readAsset);
  async function readAsset(req:FastifyRequest,reply:FastifyReply){
    const {actor,csrf}=await context(req);
    const {id}=req.params as {id:string};
    if(!uuid.test(id))return notFound(reply);
    const {from,index,relationPage,preview}=req.query as Record<string,string>;
    const back=returnPath(from);
    const current=(await assets.visible(id))[0];
    const working=actor&&(!current||preview==='1')?await editable(actor,id):undefined;
    const team=actor&&!current&&!working?await shared(db,actor.id,id):undefined;
    const review=working?.deleted_at&&req.routeOptions.url==='/workspace/:id';
    const intent=review?'deletedReview':preview==='1'?'preview':'detail';
    const target=assetDestination(intent,{
      published:current?.published_revision_id??undefined,
      working:working?.deleted_at?undefined:working?.working_revision_id??(actor&&actor.id===current?.owner?current.working_revision_id:undefined),
      team:team?.revision,deletedReview:review?working?.working_revision_id:undefined
    });
    if(!target)return notFound(reply);
    const copyScript='<script type="module" src="/asset-copy.mjs"></script>';
    if(target.scope==='team'&&team){
      // Team publication grants only these three plain text fields.
      const {title,summary,body}=team.content;
      const safe=contentFrom(team.type,{title,summary,body});
      return send(reply,page('资产详情',assetDetail(team.type,safe,undefined,undefined,back,undefined,undefined,undefined,
        {state:'团队内公开 · 已确认修订 '+team.revision.slice(0,8),teamCopy:'/assets/'+id+'/team-copy?revision='+team.revision}),actor,csrf,copyScript,'detail'));
    }
    if(target.scope!=='published'&&working&&actor){
      if(review)reviewPages.add(req);
      const endpoint='/workspace/'+id;
      const file=working.content.attachment?endpoint+'/files/'+working.content.attachment.id:undefined;
      const state=review?'已删除 · 仅管理员可见 · 所有者 '+(working.author??''):working.hidden_at?'已隐藏':intent==='preview'?'只读预览 · 当前工作版本':working.working_status==='private'?'私有工作稿':'草稿';
      const content=await hydrate(db,review?null:actor.id,review?{...working.content,materials:undefined}:working.content);
      const knowledge=review?undefined:await connections(db,id,actor.id,csrf,{index,relationPage});
      const path=hostedPath(postOrigins,working.content.experience);
      const directPath=!review&&!working.hidden_at&&working.content.experience?await workspacePath(db,id,working.working_revision_id):undefined;
      const experience=directPath??(!review&&!working.hidden_at&&path?path+'?preview=1':undefined);
      return send(reply,page('资产详情',assetDetail(working.type,content,file,undefined,review&&from===undefined?'/discover?deleted=1':back,working.topic_name??undefined,undefined,knowledge,
        {edit:id,state,experience})+(review?'':picker),actor,csrf,copyScript,'detail'));
    }
    if(!current)return notFound(reply);
    const displayContent=attached({...current.content,materials:current.content.materials?.filter(m=>m.access==='follow'||actor?.id===current.owner)},fileList(current.content).filter(f=>f.access!=='private'||actor?.id===current.owner));
    // Public detail shows admin-governed display names; revision original text is untouched.
    if(displayContent.tags.trim()){
      const rawTags=displayContent.tags.split(/[,，、]/u).map(t=>t.trim()).filter(Boolean);
      displayContent.tags=(await publicLabels(db,current.published_revision_id??current.working_revision_id,rawTags)).join(', ');
    }
    const fileUrl=displayContent.attachment?`/assets/${id}/files/${displayContent.attachment.id}`:undefined;
    reply.header('content-security-policy',"default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    if(actor&&actor.id!==current.owner)await recordView(db,req,id,actor.id);
    const extra=await social.details(current,{actor,csrf},(req.query as {reported?:string}).reported==='1');
    const experience=hostedPath(postOrigins,current.content.experience);
    const reader={edit:target.editable?id:undefined,modified:'modified' in target&&target.modified,experience,
      internal:isRegisteredHtml(displayContent.url,new Set([...builtinOrigins,...postOrigins]),builtinPaths)};
    return send(reply,page('资产详情',assetDetail(current.type,await hydrate(db,actor?.id??null,displayContent),fileUrl,current,back,undefined,undefined,await connections(db,id,actor?.id??null,'',{relationPage},true),reader)+extra,actor,csrf,copyScript,'detail'));
  }
  attachmentPreviews(app,files,async(req,scope)=>{
    const {id,fileId}=req.params as {id:string;fileId:string};
    if(!files||!uuid.test(id)||!uuid.test(fileId))return;
    const {actor,csrf}=await context(req);
    const asset=scope==='assets'?(await assets.visible(id))[0]:actor?await editable(actor,id):undefined;
    const file=asset&&fileList(asset.content).find(f=>f.id===fileId);
    if(file?.id!==fileId)return;
    if(file.access==='private'&&actor?.id!==asset?.owner)return;
    return {file,actor,csrf};
  },officePreviewDir);
  for(const scope of ['assets','workspace'] as const) app.get<{Params:{id:string;fileId:string}}>(`/${scope}/:id/files/:fileId`,async(req,reply)=>{
    const {id,fileId}=req.params;
    if(!files||!uuid.test(id)||!uuid.test(fileId)) return notFound(reply);
    const actor=(await context(req)).actor;
    const asset=scope==='assets'?(await assets.visible(id))[0]:actor?await editable(actor,id):undefined;
    const file=asset&&fileList(asset.content).find(f=>f.id===fileId);
    if(file?.access==='private'&&actor?.id!==asset?.owner)return notFound(reply);
    if(scope==='assets'&&file&&file.access!=='private')trackDownload(db,req,reply,id,actor?.id,file.size);
    return file?.id===fileId?files.download(reply,file):notFound(reply);
  });
  for(const scope of ['assets','workspace'] as const)app.get(`/${scope}/:id/files/:fileId/image`,async(req,p)=>{
    const {id,fileId}=req.params as Record<string,string>;
    if(!files||!uuid.test(id)||!uuid.test(fileId))return notFound(p);
    const actor=(await context(req)).actor;
    const a=scope==='assets'?(await assets.visible(id))[0]:actor?await editable(actor,id):undefined;
    const file=a&&fileList(a.content).find(f=>f.id===fileId);
    if(file?.access==='private'&&actor?.id!==a?.owner)return notFound(p);
    return sendImage(p,files,file);
  });
  return app;
}
