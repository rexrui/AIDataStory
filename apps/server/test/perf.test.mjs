import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';

test('local discovery baseline: 20 topics, 1,000 assets, 10 readers', {skip:process.env.ADS_TEST_PERF!=='1'},async t=>{
 const url=new URL(process.env.ADS_TEST_DATABASE_URL);
 assert.ok(['127.0.0.1','localhost'].includes(url.hostname)&&url.pathname==='/ads_test','disposable local ads_test database required');
 const control=new pg.Pool({connectionString:url.href,max:1});
 const schema='perf_'+randomUUID().replaceAll('-','');
 let db,app;
 await control.query('CREATE SCHEMA '+schema);
 t.after(async()=>{try{await app?.close();await db?.close();await control.query('DROP SCHEMA '+schema+' CASCADE');}finally{await control.end();}});
 url.searchParams.set('options','-c search_path='+schema);
 db=await openDb({databaseUrl:url.href});
 const owner=randomUUID();
 await db.query("INSERT INTO users(id,email,password_hash,nickname) VALUES($1,'perf@example.test','fixture','测试作者')",[owner]);
 await db.query("INSERT INTO topics(id,name,slot) SELECT 'bench-'||s,'测试主题 '||s,s FROM generate_series(5,19) s");
 await db.query(`WITH data AS (SELECT i, md5('a'||i)::uuid AS aid,md5('r'||i)::uuid AS rid,t.id AS topic
  FROM generate_series(1,1000) i JOIN topics t ON t.slot=i%20),
  inserted AS (INSERT INTO assets(id,owner_id,type,working_revision_id,published_revision_id,working_status,published_topic_id)
    SELECT aid,$1,'prompt',rid,rid,'draft',topic FROM data RETURNING id)
  INSERT INTO asset_revisions(id,asset_id,content)
    SELECT rid,aid,jsonb_build_object('title','容量测试 '||i,'summary','关键词示例','topic',topic,'tags','演练')
    FROM data JOIN inserted ON inserted.id=aid`,[owner]);
 app=createApp(db,{origin:'http://127.0.0.1:60999'});
 for(const [name,path] of [['search','/discovery-data?q=关键词示例'],['atlas','/discovery-data']]){
  const first=(await app.inject(path)).json();
  assert.equal(first.total,1000);assert.equal(first.topics.length,20);assert.equal(first.items.length,300);
  const next=(await app.inject(path+(path.includes('?')?'&':'?')+'cursor='+first.next_cursor)).json();
  assert.ok(next.items.every(row=>!first.items.some(old=>old.id===row.id)));
  const timings=[];
  for(let batch=0;batch<12;batch++)await Promise.all(Array.from({length:10},async()=>{
   const started=performance.now();
   const response=await app.inject(path);
   timings.push(performance.now()-started);
   assert.equal(response.statusCode,200);
  }));
  const p95=timings.sort((a,b)=>a-b)[Math.ceil(timings.length*.95)-1];
  t.diagnostic(name+' p95='+p95.toFixed(1)+'ms; 120 requests, 0 failures');
  assert.ok(p95<=500,name+' exceeds local 500 ms target');
 }
});
