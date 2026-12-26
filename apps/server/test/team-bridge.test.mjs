import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';

test('empty bridge serves normally, any event or ambiguous read blocks business only',async t=>{
 const db=await openDb({dataDir:'memory://'});
 const marketingDir=new URL('../../../outputs/aidatastory-homepage/',import.meta.url).pathname;
 const start=conn=>createApp(conn,{origin:'http://localhost',marketingDir});
 const app=start(db);
 const unknown=start({...db,query:async()=>{throw Error('offline');}});
 t.after(async()=>{await app.close();await unknown.close();await db.close();});
 assert.equal((await app.inject('/businessz')).statusCode,200);
 assert.equal((await app.inject('/login')).statusCode,200);
 assert.equal((await unknown.inject('/businessz')).statusCode,503);
 await db.query('INSERT INTO ads_ext_team_events(id,seq,kind) VALUES($1,1,$2)',[randomUUID(),'activation']);
 for(const url of ['/businessz','/login','/discover','/assistant/bootstrap','/api/v1/assets','/workspace','/assets/example/files/example','/assets/example/history','/api/v1/manage']){
  const res=await app.inject(url);
  assert.equal(res.statusCode,503,url);
  assert.deepEqual(res.json(),{status:'maintenance'});
 }
 assert.equal((await app.inject({method:'POST',url:'/register'})).statusCode,503);
 assert.deepEqual((await app.inject('/healthz')).json(),{status:'ok'});
 const ready=(await app.inject('/readyz')).json();
 assert.equal(ready.ready,true);
 assert.equal(ready.version,'022-ads-ext-team-events.sql');
 assert.equal((await app.inject('/')).body,await readFile(marketingDir+'index.html','utf8'));
});

test('closing waits for session and upload cleanup even when one fails',async t=>{
 const session=Promise.withResolvers(),uploads=Promise.withResolvers();
 const db={query:async sql=>{
  if(sql.includes('ads_ext_team_events'))return {rows:[{empty:true}]};
  if(sql.includes('document_uploads'))return uploads.promise;
  if(sql.includes('DELETE FROM sessions'))return session.promise;
  throw Error('unexpected query');
 }};
 let tick;
 const original=setInterval;
 t.mock.method(globalThis,'setInterval',(fn,ms)=>{
  if(ms===3600000)tick=fn;
  return original(fn,ms);
 });
 const app=createApp(db,{origin:'http://localhost',attachmentStorage:{}});
 await app.ready();
 tick();
 await new Promise(resolve=>setImmediate(resolve));
 let closed=false;
 const done=app.close().then(()=>{closed=true;});
 session.reject(Error('session cleanup failed'));
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(closed,false);
 uploads.resolve({rows:[]});
 await done;
 assert.equal(closed,true);
});
