// Isolated loopback only. Run after server and default marketing builds, with ADS_CHROME and
// ADS_PLAYWRIGHT_MODULE pointing at an existing local browser and Playwright.
import assert from 'node:assert/strict';
import {createServer} from 'node:net';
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
 const previous=Object.keys(env).map(k=>[k,process.env[k]]);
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
 const listener=createServer().listen(0,'127.0.0.1');
 await once(listener,'listening');
 const port=listener.address().port;
 await new Promise(resolve=>listener.close(resolve));
 const origin='http://127.0.0.1:'+port;
 const marketingDir=new URL('../../marketing/dist/',import.meta.url).pathname;
 const app=createApp(db,{origin,marketingDir});
 const count=async()=>Number((await db.query('SELECT count(*) FROM ads_ext_visit_events')).rows[0].count);
 const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
 const signal=maintenanceSignal(mock,retentionIO);
 try{
  await app.listen({host:'127.0.0.1',port});
  if(process.env.ADS_VISIT_PROMPT_ONLY!=='1')await switchedAccounts(browser,db,origin,count);
  if(process.env.ADS_VISIT_SWITCH_ONLY==='1')return;
  for(const [width,height] of [[1448,826],[1448,960],[1024,720],[390,844],[320,700],[844,390]]){
   if(process.env.ADS_VISIT_PROMPT_ONLY==='1'&&width!==1448)continue;
   const before=await count();
   const p=await browser.newPage({viewport:{width,height},isMobile:width<=900,hasTouch:width<=900,colorScheme:width===1448?'dark':'light'});
   p.setDefaultTimeout(4500);
   const faults=[];
   let views=0;
   p.on('pageerror',()=>faults.push('page error'));
   await p.route('**/*',route=>{
    const r=route.request(),url=new URL(r.url());
    if(url.origin!==origin){faults.push('external');return route.abort();}
    if(/^\/(visits\/|visit-events\.)/.test(url.pathname)&&r.headers().referer)faults.push('referrer');
    if(url.pathname==='/visits/view')views++;
    if(r.method()==='POST'&&!['/visits/choice','/visits/view'].includes(url.pathname))return route.abort();
    return route.continue();
   });
   const panel=p.locator('#visit-preferences'),toggle=p.locator('#visit-settings');
   const reveal=async()=>{
    if(!await panel.isVisible())await toggle.click();
    await panel.waitFor({state:'visible'});
    assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
    if(process.env.ADS_EVIDENCE&&await p.locator('.site-header').count())
     await p.screenshot({path:process.env.ADS_EVIDENCE+'/open-'+width+'-'+height+'.png'});
    assert.equal(await p.evaluate(()=>{
     const box=q=>document.querySelector(q).getBoundingClientRect();
     const t=box('#visit-settings'),b=box('.brand'),a=box('.account-entry'),strip=box('#visit-preferences');
     return t.left>=b.right-1&&t.right<=a.left+1&&t.height>=44&&strip.top>=t.bottom-1&&
       strip.bottom<=box('main').top+1&&(!document.querySelector('.site-header')||
       strip.bottom<=box('.hero h1').top+1&&box('.hero-actions').bottom+8<=box('.hero-caption').top);
    }),true,'panel or header overlap at '+width);
   };
   const hit=async(name,action,status)=>{
    const [res]=await Promise.all([p.waitForResponse(r=>r.url()===origin+'/visits/'+name),action()]);
    assert.equal(res.status(),status);
   };
   await p.goto(origin+'/');
   await toggle.waitFor();
   assert.equal(await p.locator('html').getAttribute('data-theme'),'dark');
   assert.equal((await p.context().cookies()).length,0);
   if(process.env.ADS_EVIDENCE)await p.screenshot({path:process.env.ADS_EVIDENCE+'/first-'+width+'-'+height+'.png'});
   if(width===1448){
    assert.equal(await panel.isVisible(),height>=900);
    await p.goto(origin+'/discover');
    await toggle.waitFor();
    assert.equal(await panel.isVisible(),height<900,'only actual first display suppresses the prompt');
    assert.match(await panel.textContent(),/满 30 天的明细由独立任务定期清理/);
    if(process.env.ADS_EVIDENCE)await p.screenshot({path:process.env.ADS_EVIDENCE+'/next-'+width+'-'+height+'.png'});
    await p.goto(origin+'/');
    await toggle.waitFor();
    assert.equal(await panel.isVisible(),false);
   }
   await reveal();
   if(process.env.ADS_EVIDENCE)await p.screenshot({path:process.env.ADS_EVIDENCE+'/home-'+width+'-'+height+'.png'});
   await hit('choice',()=>panel.locator('[data-deny]').click(),200);
   await panel.waitFor({state:'hidden'});
   await p.goto(origin+'/discover?view=list');
   await toggle.waitFor();
   assert.equal(await p.locator('html').getAttribute('data-theme'),'light');
   assert.equal(await count(),before);
   assert.equal(views,0);
   assert.equal(await panel.isVisible(),false,'explicit opt-out persists');
   await reveal();
   if(process.env.ADS_EVIDENCE)await p.screenshot({path:process.env.ADS_EVIDENCE+'/product-'+width+'-'+height+'.png'});
   await hit('view',()=>panel.locator('[data-allow]').click(),204);
   await p.evaluate(()=>{for(let i=0;i<3;i++)document.dispatchEvent(new Event('visibilitychange'));});
   await hit('view',()=>p.goto(origin+'/'),204);
   await hit('view',()=>p.reload(),204);
   await reveal();
   await hit('choice',()=>panel.getByText('撤回同意').click(),200);
   await panel.waitFor({state:'hidden'});
   await p.goto(origin+'/discover');
   await toggle.waitFor();
   assert.equal((await p.context().cookies()).some(c=>/^ads_visit_[0-9a-f-]{36}$/.test(c.name)),false);
   assert.equal(await panel.isVisible(),false);
   if(width===1448&&height===826){
    await hit('view',async()=>{await reveal();await panel.locator('[data-allow]').click();},204);
    await p.context().clearCookies({name:/^ads_visit_[0-9a-f-]{36}$/});
    await p.reload();
    await toggle.waitFor();
    assert.equal(await panel.isVisible(),true,'expired grant allows a new choice');
    assert.equal(await panel.locator('[data-allow]').isVisible(),true);
    await hit('choice',()=>panel.locator('[data-deny]').click(),200);
   }
   assert.deepEqual(faults,[]);
   assert.equal(views,width===1448&&height===826?4:3);
   assert.equal(await count(),before+views);
   console.log({width,height,views,errors:faults.length});
   await p.context().close();
  }
 }finally{
  signal.restore();
  await browser.close();
  await app.close();
  await db.close();
 }
}

// A tab from an earlier login must not even change the new tab's veto,
// whether the old tab already opted in or has never opened its settings.
async function switchedAccounts(browser,db,origin,count){
 const context=await browser.newContext({viewport:{width:1448,height:826}});
 context.setDefaultTimeout(4000);
 const store=identityStore(db);
 const before=await count();
 const login=async code=>{
  const value=await store.register(code+'@example.test',code,'fixture',code);
  await context.clearCookies();
  await context.addCookies([{name:'ads_session',value,url:origin,httpOnly:true,sameSite:'Lax'}]);
 };
 await context.route('**/*',route=>{
  const r=route.request(),url=new URL(r.url());
  if(url.origin!==origin||r.method()==='POST'&&!['/visits/choice','/visits/view'].includes(url.pathname))return route.abort();
  return route.continue();
 });
 const page=async(path)=>{
  const p=await context.newPage();
  await p.goto(origin+path);
  await p.locator('#visit-settings').waitFor();
  return p;
 };
 const action=async(p,button)=>{
  await p.bringToFront();
  if(!await p.locator('#visit-preferences').isVisible())await p.locator('#visit-settings').click();
  await p.locator('#visit-preferences ['+button+']').click();
 };
 const visit=async(p,perform)=>{
  const [res]=await Promise.all([p.waitForResponse(r=>r.url()===origin+'/visits/view'),perform()]);
  assert.equal(res.status(),204);
 };
 const marker=async()=> (await context.cookies()).find(c=>c.name==='ads_visit_choice')?.value;
 await login('VisitOne');
 // Discovery revalidates on focus and may replace its stale document.
 // The original homepage stays mounted, so it also tests trusted clicks.
 const held=await page('/'),blank=await page('/'),former=await page('/'),late=await page('/');
 // Buffer the real loopback response outside the browser's cookie jar.
 // Fetching through context.request here would apply Set-Cookie too early.
 const ready=Promise.withResolvers(),release=Promise.withResolvers();
 await late.route(origin+'/visits/choice',async route=>{
  const req=route.request(),headers=await req.allHeaders();
  const actual=await fetch(origin+'/visits/choice',{method:'POST',redirect:'error',
   headers:{origin,cookie:headers.cookie,'content-type':'application/json'},body:req.postData()});
  const payload=await actual.text(),grant=actual.headers.get('set-cookie');
  ready.resolve(actual.status);
  await release.promise;
  await route.fulfill({status:actual.status,headers:{'content-type':'application/json','set-cookie':grant},body:payload});
 });
 const grantCount=async()=> (await context.cookies()).filter(c=>/^ads_visit_[0-9a-f-]{36}$/.test(c.name)&&c.httpOnly).length;
 await action(late,'data-allow');
 assert.equal(await ready.promise,200);
 assert.equal(await grantCount(),0);
 await visit(former,()=>action(former,'data-allow'));
 await login('VisitTwo');
 const active=await page('/discover');
 await visit(active,()=>action(active,'data-allow'));
 const generation=await marker();
 assert.ok(generation?.startsWith('yes.'));
 assert.equal(await grantCount(),1);
 const delivered=late.waitForResponse(r=>r.url()===origin+'/visits/choice');
 release.resolve();
 await (await delivered).finished();
 assert.equal(await grantCount(),2,'both independently named cookies reached the browser');
 assert.ok(await marker()===generation);
 for(const button of ['data-deny','data-allow']){
  await action(former,button);
  const [stale]=await Promise.all([blank.waitForResponse(r=>r.url()===origin+'/visits/choice'),action(blank,button)]);
  assert.equal(stale.status(),403);
  // Exercise a separate stale document without moving it to the foreground.
  const [background]=await Promise.all([held.waitForResponse(r=>r.url()===origin+'/visits/choice'),
   held.evaluate(name=>document.querySelector('#visit-preferences ['+name+']').click(),button)]);
  assert.equal(background.status(),403);
  assert.ok(await marker()===generation);
  console.log('Old approval unchanged, foreground and background unauthorised stale actions',button,stale.status(),background.status());
 }
 await active.bringToFront();
 assert.equal(await active.locator('#visit-settings small').textContent(),'已开启');
 await visit(active,()=>active.reload());
 assert.equal(await grantCount(),1,'next navigation collects the stale response');
 console.log('Delayed grant delivered after account switch, current selector and credential preserved, old cookie collected');
 await context.setOffline(true);
 await Promise.all([active.waitForEvent('requestfailed',{predicate:r=>r.url()===origin+'/visits/choice'}),
  action(active,'data-deny')]);
 assert.ok(await marker()==='no','immediate offline veto');
 await context.setOffline(false);
 await active.reload();
 await active.locator('#visit-settings').waitFor();
 assert.equal(await active.locator('#visit-settings small').textContent(),'未开启');
 assert.equal(await count(),before+3);
 await context.close();
 console.log('Old tabs isolated, second account still active, offline withdrawal effective');
}
