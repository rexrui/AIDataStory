import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {discoveryView} from '../dist/assets/discovery.js';

test('noscript discovery preserves scope, search and sorting with an escaped continuation',()=>{
 const markup=discoveryView([],'fallback',{topics:[],total:2,next:'new',mixed:true,canRecover:false,
  onlyDeleted:false,tabs:'',notice:'',account:'guest',query:'scope=mine&mode=semantic&q=%22&sort=title&cursor=old'});
 assert.match(markup,/<noscript>.*href="\/discover\?scope=mine&amp;mode=semantic&amp;q=%22&amp;sort=title&amp;cursor=new"/);
 assert.doesNotMatch(markup,/显示更多/);
});

test('HTML list continuations are stable, owner scoped and available without scripts',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1';
 const app=createApp(db,{origin}),store=assetStore(db);
 t.after(async()=>{await app.close();await db.close();});
 const reg=await app.inject({method:'POST',url:'/register',headers:{origin,'content-type':'application/x-www-form-urlencoded'},
  payload:new URLSearchParams({user_code:'ListTest',nickname:'ListTest',email:'list@example.test',password:randomUUID()}).toString()});
 const cookie=reg.headers['set-cookie'].split(';')[0];
 const owner=(await db.query("SELECT id FROM users WHERE nickname='ListTest'")).rows[0].id;
 const live=contentFrom('prompt',{title:'测试资产',body:'测试内容',topic:'office'});
 const id=await store.create(owner,'prompt',live,'draft',true);
 await db.query(`WITH peers AS (
  INSERT INTO assets(id,owner_id,type,working_revision_id,published_revision_id,working_status)
  SELECT gen_random_uuid(),$1,'prompt',rev,rev,'private' FROM (SELECT gen_random_uuid() rev FROM generate_series(1,100)) f
  RETURNING id,working_revision_id
 ) INSERT INTO asset_revisions(id,asset_id,content) SELECT working_revision_id,id,$2::jsonb FROM peers`,[owner,JSON.stringify(live)]);
 await db.query('INSERT INTO favorites(user_id,asset_id) SELECT $1,id FROM assets',[owner]);
 for(let i=1;i<12;i++)await store.update(owner,id,i,{...live,title:'仅工作版'+i},'private',false);
 const get=url=>app.inject({url,headers:{cookie}});
 for(const url of ['/favorites','/authors/'+owner,'/workspace']){
  const seen=new Set();
  for(let page=1;page<=6;page++){
   const result=await get(url+'?page='+page);
   assert.equal(result.statusCode,200);
   assert.match(result.headers['content-security-policy'],/connect-src 'self'/);
   if(url!=='/workspace')assert.doesNotMatch(result.body,/仅工作版/);
   const ids=[...result.body.matchAll(/data-asset="([a-f0-9-]{36})"/g)].map(m=>m[1]);
   assert.equal(ids.length,page===6?1:20);
   for(const row of ids){assert.ok(!seen.has(row));seen.add(row);}
   assert.equal(result.body.includes('rel="next"'),page<6);
  }
  assert.equal(seen.size,101);
 }
 assert.equal((await app.inject('/favorites?page=2')).statusCode,302);
 assert.equal((await get('/favorites?page=-1')).statusCode,400);
 const path='/workspace/'+id+'/history';
 const first=await get(path);
 assert.match(first.body,/data-version="12"/);
 assert.match(first.body,/rel="next" href="\?offset=10"/);
 const rev=first.body.match(/data-asset="([a-f0-9-]{36})"/)[1];
 assert.match((await get(path+'?against='+rev)).body,new RegExp('offset=10&amp;against='+rev));
 assert.doesNotMatch((await get(path+'?revision='+rev)).body,/rel="next"/);
 assert.equal((await app.inject(path+'?offset=10')).statusCode,404);
 for(const file of ['/page-list.mjs','/list-tail.mjs'])assert.equal((await app.inject(file)).statusCode,200);
});
