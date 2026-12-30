// Isolated loopback only. Run after server and default marketing builds, with ADS_CHROME and
// ADS_PLAYWRIGHT_MODULE pointing at an existing local browser and Playwright.
import assert from 'node:assert/strict';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {mock} from 'node:test';
import {identityStore} from '../dist/identity/store.js';
import {retentionIO} from '../dist/assets/visit-store.js';

// Only simulate the maintenance process's filesystem observations. The
// real expiry, ownership, availability and database checks must all run.
export function maintenanceSignal(mock,retentionIO){
 const dir='/run/aidatastory-retention',file=dir+'/ok';
 const uid=process.getuid()===60001?60002:60001;
 const seconds=Math.floor(Date.now()/1000);
 const env={ADS_VISIT_GC_UID:String(uid),ADS_VISIT_START:String(seconds-86400),ADS_VISIT_UNTIL:String(seconds+3600)};
 const previous=[...Object.keys(env),'ADS_VISIT_CONTINUOUS'].map(k=>[k,process.env[k]]);
 delete process.env.ADS_VISIT_CONTINUOUS;
 Object.assign(process.env,env);
 let healthy=true;
 const stat=mock.method(retentionIO,'lstatSync',path=>{
  if(path===dir)return {uid,mode:0o755,isDirectory:()=>true};
  if(path===file)return {uid,mode:healthy?0o644:0o666,isFile:()=>true,nlink:1,size:30,mtimeMs:seconds*1000};
  throw Error('Unexpected maintenance path');
 });
 const read=mock.method(retentionIO,'readFileSync',(path,encoding)=>{
  if(path!==file||encoding!=='latin1')throw Error('Unexpected maintenance read');
  return 'visit-retention-v1 '+seconds+'\n';
 });
 return {
  invalidate(){healthy=false;},
  restore(){
   read.mock.restore();stat.mock.restore();
   for(const [k,v] of previous){if(v===undefined)delete process.env[k];else process.env[k]=v;}
  }
 };
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await check();
async function check(){
 const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
 const db=await openDb({dataDir:'memory://'});
 const signal=maintenanceSignal(mock,retentionIO);
 const marketingDir=new URL('../../marketing/dist/',import.meta.url).pathname;
 let upstream,app,browser,rewrite=false;
 const visitUpstreamHost='edge.internal.test:8080';
 const received=[];
 const proxy=(destination,last)=>createServer((req,res)=>{
  const target=new URL(destination());
  const headers={...req.headers};
  if(last&&rewrite)headers.host=visitUpstreamHost;
  const stream=request({hostname:'127.0.0.1',port:target.port,path:req.url,method:req.method,headers},r=>{
   if(last&&req.url==='/visits/view')received.push({origin:headers.origin,
    host:headers.host,site:headers['sec-fetch-site'],mode:headers['sec-fetch-mode'],
    referrer:!!headers.referer,status:r.statusCode});
   res.writeHead(r.statusCode,r.headers);
   r.pipe(res);
  });
  stream.on('error',()=>res.destroy());
  req.pipe(stream);
 }).listen(0,'127.0.0.1');
 const inner=proxy(()=>upstream,true);
 await once(inner,'listening');
 const edge=proxy(()=>'http://127.0.0.1:'+inner.address().port,false);
 await once(edge,'listening');
 const sites=['127.0.0.1','localhost'].map(h=>'http://'+h+':'+edge.address().port);
 const ledger=async()=> (await db.query('SELECT kind,subject,page FROM ads_ext_visit_events ORDER BY created_at,id')).rows;
 try{
  app=createApp(db,{origin:sites[0],additionalOrigins:sites.slice(1),marketingDir,trustProxy:'127.0.0.1',visitUpstreamHost});
  upstream=await app.listen({host:'127.0.0.1',port:0});
  const store=identityStore(db);
  const token=await store.register('person@example.test','合成会员','unused','VisitMember');
  const account=(await store.actor(token)).id;
  browser=await chromium.launch({executablePath:process.env.ADS_CHROME,headless:false,
   ignoreDefaultArgs:['--disable-back-forward-cache','--disable-backgrounding-occluded-windows','--disable-renderer-backgrounding','--disable-background-timer-throttling'],
   args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost, EXCLUDE 127.0.0.1','--disable-background-networking',
    '--disable-sync','--disable-component-update','--disable-crash-reporter','--no-proxy-server']});
  console.log({browser:browser.version(),node:process.version});
  for(const change of [false,true])for(const site of sites){
   rewrite=change;
   received.length=0;
   const mobile=site===sites[1],tag=(mobile?'mobile':'desktop')+(change?'-proxy':'-direct');
   const before=(await ledger()).length;
   const ctx=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1448,height:826},
    colorScheme:mobile?'light':'dark',isMobile:mobile,hasTouch:mobile});
   const p=await ctx.newPage(),failures=[];
   ctx.setDefaultTimeout(5000);
   let views=0;
   p.on('pageerror',()=>failures.push('page error'));
   await ctx.route('**/*',route=>{
    const r=route.request(),u=new URL(r.url());
    if(u.origin!==site){failures.push('external');return route.abort();}
    if(u.pathname==='/visits/view'||u.pathname==='/visit-events.mjs'){
     if(r.headers().referer)failures.push('referrer');
    }
    if(u.pathname==='/visits/view'){
     views++;
     if(Object.keys(r.postDataJSON()).sort().join()!=='proof,view')failures.push('bad body');
    }
    if(r.method()==='POST'&&u.pathname!=='/visits/view'){
     if(u.pathname==='/visits/choice')failures.push('choice');
     return route.abort();
    }
    return route.continue();
   });
   const seen=async action=>{
    const [response]=await Promise.all([p.waitForResponse(r=>r.url()===site+'/visits/view'),action()]);
    console.log('wire',tag,JSON.stringify(received.at(-1)));
    assert.equal(response.status(),204,tag);
    assert.equal(await p.locator('#visit-settings,#visit-preferences,[data-choice]').count(),0);
   };
   const shot=async(name,theme)=>{
    assert.equal(await p.locator('html').getAttribute('data-theme'),theme);
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    if(change&&process.env.ADS_EVIDENCE)await p.screenshot({path:process.env.ADS_EVIDENCE+'/'+tag+'-'+name+'.png'});
   };
   await p.addInitScript(()=>{
    addEventListener('pageshow',event=>{window.restored=event.persisted;});
   });
   await seen(()=>p.goto(site+'/'));
   await shot('home','dark');
   assert.equal(views,1);
   assert.ok((await ctx.cookies()).every(c=>c.name!=='ads_visit_choice'));
   await seen(()=>p.goto(site+'/discover?view=list'));
   await shot('product','light');
   await seen(()=>p.goBack());
   const back=await p.evaluate(()=>window.restored?'persisted':'reload');
   await seen(()=>p.reload());
   await ctx.addCookies([{url:site,name:'ads_session',value:token,httpOnly:true}]);
   await seen(()=>p.goto(site+'/discover'));
   assert.ok(!(await ctx.cookies()).some(c=>c.name==='ads_visit_guest'));
   await ctx.addCookies([{url:site,name:'ads_visit_choice',value:'no'}]);
   await p.goto(site+'/');
   assert.equal(await p.locator('[data-visit-proof]').count(),0);
   await ctx.clearCookies({name:'ads_session'});
   await p.goto(site+'/discover');
   assert.equal(await p.locator('[data-visit-proof]').count(),0);
   assert.deepEqual(failures,[]);
   assert.equal(views,5);
   assert.equal(received.length,5);
   assert.ok(received.every(r=>r.origin===site&&r.host===(change?visitUpstreamHost:new URL(site).host)&&
    r.mode==='same-origin'&&r.site==='same-origin'&&!r.referrer&&r.status===204));
   const events=(await ledger()).slice(before);
   assert.equal(events.length,views);
   const guests=events.filter(e=>e.kind==='guest');
   assert.equal(new Set(guests.map(r=>r.subject)).size,1);
   assert.equal(guests.length,4);
   assert.equal(guests.filter(r=>r.page==='home').length,3);
   assert.ok(events.some(r=>r.kind==='user'&&r.subject===account&&r.page==='discover'));
   console.log({tag,views,guest:guests.length,user:1,back,declined:0,errors:failures.length});
   await ctx.close();
  }
  // A fresh context lets Chromium choose the real visibility state without
  // Playwright request interception or any visibility overrides.
  received.length=0;
  const before=(await ledger()).length;
  const tabs=await browser.newContext({serviceWorkers:'block'});
  tabs.setDefaultTimeout(8000);
  const background=await tabs.newPage(),front=await tabs.newPage();
  await front.bringToFront();
  await background.addInitScript(()=>{
   window.states=[document.visibilityState];
   document.addEventListener('visibilitychange',()=>window.states.push(document.visibilityState));
  });
  const site=sites[0],view=site+'/visits/view';
  const [moduleResponse]=await Promise.all([
   background.waitForResponse(r=>r.url().startsWith(site+'/visit-events.mjs?')),
   background.goto(site+'/',{waitUntil:'commit'})
  ]);
  assert.equal(moduleResponse.status(),200);
  await background.waitForLoadState('domcontentloaded');
  assert.equal(received.length,0,'hidden document issued a view');
  const [first]=await Promise.all([
   background.waitForResponse(r=>r.url()===view),background.bringToFront()
  ]);
  assert.equal(first.status(),204);
  await front.bringToFront();
  await background.bringToFront();
  const states=await background.evaluate(()=>window.states);
  assert.deepEqual(states,['hidden','visible','hidden','visible']);
  await background.goto(site+'/login');
  assert.equal(received.length,1,'focus change repeated a display');
  assert.equal((await ledger()).length,before+1);
  console.log({states,views:received.length});
  await tabs.close();
 }finally{
  await browser?.close();
  edge.close();inner.close();
  await app?.close();
  await db.close();
  signal.restore();
 }
}
