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
