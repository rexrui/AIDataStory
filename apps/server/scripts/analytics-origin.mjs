// Isolated browser → loopback reverse proxy → real app, synthetic identity only.
import {createServer,request} from 'node:http';
import {mock} from 'node:test';
import {maintenanceSignal} from './visit-events-check.mjs';
import {midnight,retentionIO} from '../dist/assets/visit-store.js';
import {Coverage,rollupVisits} from '../dist/assets/visit-daily.js';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {createApp} from '../dist/app.js';
const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
let rewrite=false,upstream,browser,app;
const edge=createServer((req,res)=>{
  const headers={...req.headers};
  if(rewrite)headers.host=rewrite;
  headers['x-forwarded-host']='gateway.test:8080';
  const forward=request(upstream+req.url,{headers,method:req.method},r=>{
    res.writeHead(r.statusCode,r.headers);r.pipe(res);
    if(req.method==='POST')console.log(req.url,headers['sec-fetch-site'],headers['sec-fetch-mode'],r.statusCode);
  });
  forward.on('error',()=>res.destroy());
  req.pipe(forward);
}).listen(0,'127.0.0.1');
await once(edge,'listening');
const sites=['127.0.0.1','localhost'].map(host=>'http://'+host+':'+edge.address().port);
const db=await openDb({dataDir:'memory://'});
const signal=maintenanceSignal(mock,retentionIO);
try{
  await db.query("INSERT INTO ads_ext_visit_events VALUES($1,'guest',$2,'home',$3)",
    [randomUUID(),'b'.repeat(64),new Date(midnight(Date.now())-1)]);
  await rollupVisits(db,new Coverage());
  const store=identityStore(db);
  const token=await store.register('admin@example.test','示例','unused','OwnerExample');
  await db.query("UPDATE users SET role='admin' WHERE id=$1",[(await store.actor(token)).id]);
  app=createApp(db,{origin:sites[0],additionalOrigins:sites.slice(1),trustProxy:'127.0.0.1',visitUpstreamHost:'gateway.test:8080'});
  upstream=await app.listen({host:'127.0.0.1',port:0});
  browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
  const results=[];
  for(const change of [false,'gateway.test:8080','other.test:8080'])for(const site of sites){
    rewrite=change;
    const tab=await browser.newPage();
    tab.setDefaultTimeout(6000);
    await tab.route('**/*',route=>new URL(route.request().url()).origin===site?route.continue():route.abort());
    const visit=tab.waitForResponse(r=>r.url()===site+'/visits/view');
    await tab.goto(site+'/discover');
    const event=await visit;
    assert.equal(event.status(),rewrite==='other.test:8080'?403:204);
    const meta=await event.request().allHeaders();
    assert.equal(meta.origin,site);
    assert.equal(meta.referer,undefined);
    await tab.context().addCookies([{name:'ads_session',value:token,httpOnly:true,url:site}]);
    const response=tab.waitForResponse(r=>r.request().method()==='POST'&&r.url().includes('/admin/analytics/'),{timeout:6000});
    await tab.goto(site+'/admin/analytics');
    const status=(await response).status();
    console.log(new URL(site).hostname,rewrite?'rewritten':'direct',status);
    results.push(status);
    if(status===200){
      await tab.locator('.an-number').first().waitFor();
      await tab.getByRole('button',{name:'每日汇总',exact:true}).click();
      await tab.locator('.an-day-fact.an-partial').waitFor();
      assert.deepEqual((await tab.locator('.an-daily .an-number').allTextContents()).map(parseFloat),[1,1,0,1]);
      assert.equal(await tab.locator('.an-days tbody tr').count(),30);
    }
    await tab.context().close();
  }
  assert.deepEqual(results,[200,200,200,200,403,403]);
}finally{
  signal.restore();await browser?.close();edge.close();await app?.close();await db.close();
}
