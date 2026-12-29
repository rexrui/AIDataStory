// Run after the server build. Only ephemeral accounts on an isolated loopback server.
import {createServer} from 'node:net';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {mock} from 'node:test';
import assert from 'node:assert/strict';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {identityStore} from '../dist/identity/store.js';
import {maintenanceSignal} from './visit-events-check.mjs';
import {retentionIO} from '../dist/assets/visit-store.js';

const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const listener=createServer().listen(0,'127.0.0.1');
await once(listener,'listening');
const port=listener.address().port;
await new Promise(resolve=>listener.close(resolve));
const origin='http://127.0.0.1:'+port;
const db=await openDb({dataDir:'memory://'}),store=identityStore(db);
const app=createApp(db,{origin}),signal=maintenanceSignal(mock,retentionIO);
let browser;
try{
  async function member(code){
    const token=await store.register(code+'@example.test','合成用户','unused',code);
    return {token,id:(await store.actor(token)).id};
  }
  const owner=await member('OwnerDemo'),alpha=await member('AlphaDemo'),beta=await member('BetaDemo');
  await db.query("UPDATE users SET role='admin' WHERE id=$1",[owner.id]);
  async function seed(user,pages){
    for(const page of pages)await db.query('INSERT INTO ads_ext_visit_events VALUES ($1,$2,$3,$4,clock_timestamp())',
      [randomUUID(),user?'user':'guest',user?.id??'f'.repeat(64),page]);
  }
  await seed(null,['home','discover','asset','asset']);
  await seed(alpha,['asset','discover','asset']);
  await seed(beta,['discover']);
  await app.listen({host:'127.0.0.1',port});
  browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
  const tab=await browser.newPage({viewport:{width:1448,height:826},colorScheme:'dark'});
  tab.setDefaultTimeout(6000);
  await tab.context().addCookies([{name:'ads_session',value:owner.token,httpOnly:true,url:origin}]);
  await tab.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
  await tab.goto(origin+'/admin/analytics');
  await tab.locator('.an-number').first().waitFor();
  assert.deepEqual((await tab.locator('.an-number').allTextContents()).map(parseFloat),[3,1,2,8]);
  await tab.locator('button.an-rank-row').filter({hasText:'资产详情'}).click();
  await tab.locator('.an-people tbody tr').filter({hasText:'AlphaDemo'}).locator('button').click();
  await tab.locator('.an-timeline').waitFor();
  assert.equal(await tab.locator('.an-people tbody tr').count(),2);
  assert.equal(await tab.locator('.an-timeline li').count(),3);
  assert.equal(await tab.locator('.an-timeline .is-match').count(),2);
  await tab.keyboard.press('Escape');
  await tab.locator('.an-drawer').waitFor({state:'detached'});
  const logout=tab.waitForResponse(r=>r.url()===origin+'/logout');
  await tab.locator('form[action="/logout"] button').click();
  assert.equal((await logout).status(),303);
  await tab.waitForURL(origin+'/discover');
  assert.equal((await tab.request.get(origin+'/admin/analytics')).status(),401);
  console.log('PASS admin dashboard: 3 visitors, 8 views, 2 filtered people, 2/3 matched, logout revoked access');
}finally{
  signal.restore();
  await browser?.close();
  await app.close();
  await db.close();
}
