import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {PGlite} from '@electric-sql/pglite';
import {openDb,migrationFiles} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';

test('IB-32 independent interactions, private state, public pagination and revoked rights',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1:49762';
 const app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const post=(url,data,cookie='',headers={})=>app.inject({method:'POST',url,
  headers:{origin,cookie,accept:'application/json','content-type':'application/x-www-form-urlencoded',...headers},
  payload:new URLSearchParams(data).toString()});
 async function register(name){
  const r=await post('/register',{user_code:name,nickname:name,email:name+'@example.test',password:'test-only'});
  const cookie=r.headers['set-cookie'].split(';')[0];
  const csrf=(await app.inject({url:'/settings',headers:{cookie}})).body.match(/name="csrf" value="([a-f0-9]+)"/)[1];
  const id=(await db.query('SELECT id FROM users WHERE nickname=$1',[name])).rows[0].id;
  return {cookie,csrf,id};
 }
 const owner=await register('TestAuthor'),a=await register('TestReader'),b=await register('TestOther');
 const id=await assetStore(db).create(owner.id,'skill',contentFrom('skill',{title:'公开示例',topic:'office',body:'正文'}),'private',true);
 const url='/assets/'+id;
 const act=(who,action,data={},headers={})=>post(url+'/social',{csrf:who.csrf,action,...data},who.cookie,headers);
 const get=(path='',cookie='')=>app.inject({url:url+path,headers:{cookie}});
 const visible=async()=> (await get()).body;
 await db.query('INSERT INTO favorites(asset_id,user_id) VALUES($1,$2)',[id,b.id]);
 await db.query('INSERT INTO asset_usage(asset_id,user_id,reused_at,rating) VALUES($1,$2,now(),5)',[id,b.id]);
 assert.match(await visible(),/id="star-count">0</);
 assert.doesNotMatch(await visible(),/已收藏|data-delete|name="body"/);
 assert.match((await get('',b.cookie)).body,/已收藏/);
 assert.equal((await act(a,'star',{csrf:'bad'})).statusCode,403);
 assert.equal((await act(a,'star',{}, {origin:'https://invalid.test'})).statusCode,403);
 assert.equal((await act({},'star',{}, {authorization:'Bearer ads_'+'0'.repeat(64)})).statusCode,403);
 assert.equal((await act(a,'star',{rating:5})).statusCode,400);
 for(const r of await Promise.all([act(a,'star'),act(a,'star')]))assert.deepEqual(r.json(),{stars:1,starred:true});
 assert.deepEqual((await act(a,'favorite')).json(),{favorite:true});
 assert.deepEqual((await act(b,'star')).json(),{stars:2,starred:true});
 for(const body of ['  ','a'.repeat(1001),'\x1e【使用示例】'])assert.equal((await act(a,'comment',{body})).statusCode,400);
 const submission={body:'<script>text</script>',request_id:crypto.randomUUID()};
 assert.equal((await act(a,'comment',{...submission,request_id:'bad'})).statusCode,400);
 const [one,two]=await Promise.all([act(a,'comment',submission),act(a,'comment',submission)]);
 const first=one.json();
 assert.equal(first.comments,1);
 assert.deepEqual(two.json(),first);
 assert.deepEqual((await act(a,'comment',submission)).json(),first);
 assert.equal((await act(a,'comment',{...submission,body:'不同内容'})).statusCode,409);
 assert.match(first.html,/&lt;script&gt;/);
 const comment_id=first.html.match(/data-comment="([^"]+)"/)[1];
 assert.equal((await act(a,'comment',{...submission,request_id:crypto.randomUUID()})).json().comments,2);
 assert.equal((await act(b,'comment',submission)).json().comments,3);
 assert.equal((await act(b,'delete-comment',{comment_id})).statusCode,409);
 assert.deepEqual((await act(a,'unstar')).json(),{stars:1,starred:false});
 assert.equal((await act(a,'delete-comment',{comment_id})).json().comments,2);
 assert.match((await get('',a.cookie)).body,/已收藏/);
 assert.deepEqual((await act(a,'unfavorite')).json(),{favorite:false});
 assert.equal((await act(a,'rate',{rating:5,version:0})).statusCode,410);
 assert.equal((await act(b,'unrate',{version:0})).statusCode,200);
 assert.doesNotMatch((await get('',b.cookie)).body,/撤销历史评分/);
 const revision=(await db.query('SELECT published_revision_id FROM assets WHERE id=$1',[id])).rows[0].published_revision_id;
 for(const [feedback,label] of [['example','使用示例'],['config','配置问题'],['broken','链接失效']]){
  const fields={feedback,revision,body:'检查公开内容',request_id:crypto.randomUUID()};
  assert.equal((await act(a,'comment',{...fields,revision:crypto.randomUUID()})).statusCode,409);
  assert.equal((await act(a,'comment',{...fields,feedback:'unknown'})).statusCode,400);
  assert.equal((await act(a,'comment',{...fields,attachment:'secret'})).statusCode,400);
  const result=(await act(a,'comment',fields)).json();
  assert(result.html.includes(label+' · 公开修订 '+revision));
  assert.deepEqual((await act(a,'comment',fields)).json(),result);
  assert.equal(result.comments,3);
  assert.equal((await act(a,'comment',{...fields,feedback:''})).statusCode,409);
  assert.equal((await act(a,'delete-comment',{comment_id:result.html.match(/data-comment="([^"]+)"/)[1]})).statusCode,200);
 }
 assert.match(await visible(),/id="star-count">1</);
 assert.match(await visible(),/讨论（<span data-comment-count>2</);
 await db.query(`INSERT INTO comments(id,user_id,asset_id,body)
  SELECT gen_random_uuid(),$1,$2,'评论'||n FROM generate_series(1,49) n`,[owner.id,id]);
 let cursor='',ids=[];
 do{
  const page=(await get('/comments?cursor='+encodeURIComponent(cursor))).json();
  assert.doesNotMatch(page.html,/data-delete|@example.test/);
  ids.push(...Array.from(page.html.matchAll(/data-comment="([^"]+)"/g),m=>m[1]));
  cursor=page.next;
 }while(cursor);
 assert.equal(ids.length,51);
 assert.equal(new Set(ids).size,51);
 assert.equal((await get('/comments?cursor=bad')).statusCode,400);
 assert.equal((await app.inject({url:url+'/comments',method:'HEAD',headers:{cookie:a.cookie,'x-community-session':b.csrf}})).statusCode,403);
 await db.query('UPDATE users SET disabled_at=now() WHERE id=$1',[b.id]);
 assert.match(await visible(),/id="star-count">0</);
 assert.match(await visible(),/讨论（<span data-comment-count>50</);
 await db.query("UPDATE users SET role='admin' WHERE id=$1",[owner.id]);
 assert.equal((await act(a,'report',{reason:'other',note:''})).statusCode,303);
 const report=(await db.query('SELECT id FROM reports')).rows[0].id;
 // Inject a role or visibility change after context() but before acquiring the write lock.
 const serialize=db.serialized;
 function beforeWrite(sql,args){
  db.serialized=async(key,work)=>{
   db.serialized=serialize;
   await db.query(sql,args);
   return serialize(key,work);
  };
 }
 for(const action of ['dismiss','hide']){
  await db.query("UPDATE users SET role='admin' WHERE id=$1",[owner.id]);
  beforeWrite("UPDATE users SET role='member' WHERE id=$1",[owner.id]);
  assert.equal((await post('/admin/reports/'+report,{csrf:owner.csrf,action,decision:'审核'},owner.cookie)).statusCode,403);
 }
 assert.equal((await db.query('SELECT status FROM reports')).rows[0].status,'open');
 beforeWrite('UPDATE users SET disabled_at=now() WHERE id=$1',[a.id]);
 assert.equal((await act(a,'star')).statusCode,403);
 beforeWrite('UPDATE assets SET hidden_at=now() WHERE id=$1',[id]);
 assert.equal((await act(owner,'star')).statusCode,404);
 assert.equal((await get('/comments')).statusCode,404);
});

test('IB-32 upgrade from 019 and fail closed on missing Star schema with migrations skipped',async t=>{
 const dataDir=await mkdtemp(join(tmpdir(),'ads-stars-'));
 t.after(()=>rm(dataDir,{recursive:true,force:true}));
 const old=new PGlite(dataDir);
 await old.exec('CREATE TABLE ads_schema_migrations(filename text PRIMARY KEY,applied_at timestamptz NOT NULL DEFAULT now())');
 for(const file of migrationFiles){
  if(file==='020-asset-stars.sql')break;
  await old.exec(await readFile(new URL('../migrations/'+file,import.meta.url),'utf8'));
  await old.query('INSERT INTO ads_schema_migrations(filename) VALUES($1) ON CONFLICT DO NOTHING',[file]);
 }
 await old.close();
 await assert.rejects(openDb({dataDir,migrate:false}),/asset_stars|user_admin_events/);
 const upgraded=await openDb({dataDir});
 await upgraded.close();
 const checked=await openDb({dataDir,migrate:false});
 await checked.query('ALTER TABLE asset_stars DROP CONSTRAINT asset_stars_pkey');
 await checked.close();
 await assert.rejects(openDb({dataDir,migrate:false}),/Star schema/);
 const missing=new PGlite(dataDir);
 await missing.exec('DROP TABLE asset_stars');
 await missing.close();
 await assert.rejects(openDb({dataDir,migrate:false}),/asset_stars/);
});

test('PostgreSQL social writes do not hold the assistant asset lock while waiting for author revalidation',{skip:!process.env.ADS_TEST_DATABASE_URL},async t=>{
 const {default:pg}=await import('pg');
 const {randomUUID}=await import('node:crypto');
 const url=new URL(process.env.ADS_TEST_DATABASE_URL);
 assert.ok(['localhost','127.0.0.1'].includes(url.hostname)&&url.pathname==='/ads_test');
 const client=new pg.Client({connectionString:url.href});
 await client.connect();
 const schema='social_'+randomUUID().replaceAll('-','');
 await client.query('CREATE SCHEMA '+schema);
 t.after(async()=>{await client.query('DROP SCHEMA '+schema+' CASCADE');await client.end();});
 await client.query('SET search_path='+schema);
 url.searchParams.set('options','-c search_path='+schema);
 const db=await openDb({databaseUrl:url.href}),origin='http://127.0.0.1:49762';
 const app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const {identityStore}=await import('../dist/identity/store.js');
 const {csrfFor}=await import('../dist/identity/security.js');
 const store=identityStore(db);
 const token=await store.register('author@example.test','Author','unused','Author');
 const reader=await store.register('reader@example.test','Reader','unused','Reader');
 const owner=(await store.actor(token)).id;
 for(const hide of [false,true]){
  const id=await assetStore(db).create(owner,'skill',contentFrom('skill',{title:'lock '+hide,topic:'office',body:'example'}),'private',true);
  await client.query("BEGIN;SET LOCAL lock_timeout='3s'");
  let star;
  try{
   await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[owner]);
   star=app.inject({method:'POST',url:'/assets/'+id+'/social',headers:{origin,cookie:'ads_session='+reader,accept:'application/json','content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({csrf:csrfFor(reader),action:'star'}).toString()}).then(r=>r);
   let blocked=false;
   for(let i=0;i<150&&!blocked;i++){
    blocked=!!(await client.query('SELECT pid FROM pg_stat_activity WHERE pg_backend_pid()=ANY(pg_blocking_pids(pid))')).rowCount;
    if(!blocked)await new Promise(resolve=>setTimeout(resolve,10));
   }
   assert.ok(blocked);
   await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
   if(hide)await client.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[id]);
   await client.query('COMMIT');
  }catch(error){await client.query('ROLLBACK');await star;throw error;}
  assert.equal((await star).statusCode,hide?404:200);
  assert.equal((await db.query('SELECT user_id FROM asset_stars WHERE asset_id=$1',[id])).rows.length,hide?0:1);
 }
});
