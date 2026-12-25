import test from 'node:test';
import assert from 'node:assert/strict';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';

test('assistant is lazy, public files revalidate and session responses stay private',async t=>{
 const db=await openDb({dataDir:'memory://'});
 const app=createApp(db,{origin:'http://127.0.0.1',marketingDir:new URL('../../../outputs/aidatastory-homepage/',import.meta.url).pathname});
 t.after(async()=>{await app.close();await db.close();});
 const home=await app.inject("/");
 assert.equal(home.statusCode,200);
 assert.doesNotMatch(home.body,/data-assistant-toggle|capture-chat|assistant\.mjs|assistant\/bootstrap/);
 assert.doesNotMatch(home.headers["content-security-policy"],/connect-src/);
 for(const url of ['/login','/discover']){
  const page=await app.inject(url);
  assert.equal(page.body.match(/data-assistant-toggle/g)?.length,1);
  assert.match(page.headers['content-security-policy'],/connect-src 'self'/);
  assert.doesNotMatch(page.body,/src="\/capture-chat.mjs"|atlas-capture/);
  assert.match(page.headers['cache-control'],/no-store/);
 }
 const discover=await app.inject('/discover');
 const path=discover.body.match(/href="(\/shell-discovery\.css\?v=[a-f0-9]+)"/)[1];
 const sheet=await app.inject({url:path,headers:{'accept-encoding':'gzip'}});
 assert.equal(sheet.headers['content-encoding'],'gzip');
 assert.match(sheet.headers['cache-control'],/immutable/);
 const stale=await app.inject(path+'old');
 assert.doesNotMatch(stale.headers['cache-control'],/immutable/);
 assert.doesNotMatch(discover.body,/shell-chat|capture-chat\.css/);
 const session=await app.inject('/assistant/bootstrap');
 assert.equal(session.json().account,'guest');
 assert.equal(session.json().csrf,'');
 assert.match(session.headers['cache-control'],/no-store/);
 for(const url of ['/assistant.mjs','/atlas.css','/capture-chat.css','/product-app.css']){
  const first=await app.inject(url);
  assert.equal(first.statusCode,200);
  assert.ok(first.headers.etag);
  const cached=await app.inject({url,headers:{'if-none-match':first.headers.etag}});
  assert.equal(cached.statusCode,304);
  assert.equal(cached.body,'');
 }
});
