import test from 'node:test';
import assert from 'node:assert/strict';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';

import {activate} from '../dist/assets/team-access.js';
import {businessAvailable} from '../dist/db.js';
test('activation is durable before the first member and repeated initialization is idempotent',async t=>{
 const db=await openDb({dataDir:'memory://'});
 t.after(()=>db.close());
 assert.equal(await businessAvailable(db),false);
 await activate(db);await activate(db);
 assert.equal(await businessAvailable(db),true);
 assert.equal((await db.query('SELECT * FROM ads_ext_team_events')).rows.length,1);
});
test('closing waits for session and upload cleanup even when one fails',async t=>{
 const session=Promise.withResolvers(),uploads=Promise.withResolvers();
 const db={serialized:(_,fn)=>fn(db),query:async sql=>{
  if(sql.includes('ads_ext_team_events'))return {rows:[{id:"active"}]};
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
