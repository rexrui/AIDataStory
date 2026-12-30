// Isolated browser → loopback reverse proxy → real app, synthetic identity only.
import {request} from 'node:http';
import {createServer} from 'node:https';
import {execFileSync} from 'node:child_process';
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
// One ephemeral loopback certificate, never persisted or installed as trusted.
const pem=execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1',
  '-subj','/CN=one.test','-keyout','-','-out','-'],{stdio:['ignore','pipe','ignore']});
const edge=createServer({key:pem,cert:pem},(req,res)=>{
  const headers={...req.headers};
  if(rewrite)headers.host=rewrite;
  headers['x-forwarded-host']='gateway.test';
  const forward=request(upstream+req.url,{headers,method:req.method},r=>{
    res.writeHead(r.statusCode,r.headers);r.pipe(res);
    if(req.method==='POST')console.log(req.url,headers['sec-fetch-site'],headers['sec-fetch-mode'],r.statusCode);
  });
  forward.on('error',()=>res.destroy());
  req.pipe(forward);
}).listen(0,'127.0.0.1');
await once(edge,'listening');
const sites=['https://one.test','https://two.test'];
const db=await openDb({dataDir:'memory://'});
const signal=maintenanceSignal(mock,retentionIO);
try{
  await db.query("INSERT INTO ads_ext_visit_events VALUES($1,'guest',$2,'home',$3)",
    [randomUUID(),'b'.repeat(64),new Date(midnight(Date.now())-1)]);
  await rollupVisits(db,new Coverage());
  const store=identityStore(db);
  const token=await store.register('admin@example.test','示例','unused','OwnerExample');
  await db.query("UPDATE users SET role='admin' WHERE id=$1",[(await store.actor(token)).id]);
  app=createApp(db,{origin:'https://gateway.test',additionalOrigins:[...sites,'https://other.test:8080'],
    marketingDir:new URL('../../marketing/dist/',import.meta.url).pathname,
    trustProxy:'127.0.0.1',visitUpstreamHost:'gateway.test',visitProxyOrigins:sites});
  upstream=await app.listen({host:'127.0.0.1',port:0});
  browser=await chromium.launch({executablePath:process.env.ADS_CHROME,args:[
    '--no-proxy-server','--disable-background-networking',
    '--host-resolver-rules=MAP *.test 127.0.0.1:'+edge.address().port+', MAP * ~NOTFOUND']});
  const results=[],events=[];
  for(const change of [false,'gateway.test','other.test:8080'])for(const site of sites){
    rewrite=change;
    const tab=await browser.newPage({ignoreHTTPSErrors:true});
    tab.setDefaultTimeout(6000);
    await tab.route('**/*',route=>new URL(route.request().url()).origin===site?route.continue():route.abort());
    const visit=tab.waitForResponse(r=>r.url()===site+'/visits/view');
    await tab.goto(site+'/');
    const event=await visit;
    events.push(event.status());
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
  console.log({events,results});
  assert.deepEqual({events,results},{events:[204,204,204,204,403,403],results:[200,200,200,200,403,403]});
}finally{
  signal.restore();await browser?.close();edge.close();await app?.close();await db.close();
}
