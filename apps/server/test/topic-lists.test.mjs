import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {openDb} from '../dist/db.js';

test('asset lists resolve updated topic names from the revision the reader may see',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1';
 const app=createApp(db,{origin}),store=assetStore(db);
 t.after(async()=>{await app.close();await db.close();});
 const registration=await app.inject({method:'POST',url:'/register',headers:{origin,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({user_code:'ReaderTest',nickname:'reader',email:'topic@example.test',password:randomUUID()}).toString()});
 assert.equal(registration.statusCode,303);
 const cookie=registration.headers['set-cookie'].split(';')[0];
 const html=async url=>{
  const res=await app.inject({url,headers:{cookie}});
  assert.equal(res.statusCode,200);
  return res.body;
 };
 const owner=(await db.query("UPDATE users SET role='admin' WHERE nickname='reader' RETURNING id")).rows[0].id;
 const live=contentFrom('prompt',{title:'公开标题',topic:'office',body:'公开内容',summary:'可见摘要'});
 const id=await store.create(owner,'prompt',live,'draft',true);
 await store.update(owner,id,1,{...live,title:'私有标题',topic:'content',summary:'私有摘要'},'private',false);
 await store.create(owner,'prompt',{...live,title:'无主题',topic:''},'draft',false);
 await db.query("UPDATE topics SET name=CASE id WHEN 'office' THEN '发布 & 新名' ELSE '工作稿主题' END WHERE id IN ('office','content')");
 await db.query('INSERT INTO favorites(user_id,asset_id) VALUES($1,$2)',[owner,id]);
 await db.query("INSERT INTO reports(id,asset_id,reporter_id,reason,note) VALUES($1,$2,$3,'other','待核实')",[randomUUID(),id,owner]);
 const workspace=await html('/workspace');
 assert.match(workspace,/<option value="office">发布 &amp; 新名<\/option>/);
 const labels=Array.from(workspace.matchAll(/<span class="asset-topic">([^<]*)<\/span>/g),m=>m[1]);
 assert.deepEqual(labels.sort(),['工作稿主题','未分类'].sort());
 assert.doesNotMatch(await html('/workspace?topic_id=office'),/私有标题|无主题/);
 assert.match(await html('/workspace?topic_id=content'),/私有标题/);
 assert.match(await html('/workspace?topic_id=__unassigned'),/无主题/);
 for(const path of ['/authors/'+owner,'/favorites','/admin/reports']){
  const page=await html(path);
  assert.ok(page.includes('公开标题')&&page.includes('发布 &amp; 新名'),path);
  assert.ok(!/私有标题|工作稿主题|私有摘要/.test(page),path);
 }
 await store.removePublic(owner,id,2,'withdraw','private');
 const report=await html('/admin/reports');
 assert.ok(report.includes('资产不再公开')&&!/工作稿主题|发布 &amp; 新名|私有标题/.test(report));
 await db.query("UPDATE reports SET status='hidden',decision='已核实' WHERE asset_id=$1",[id]);
 assert.ok((await html('/moderation-notices')).includes('工作稿主题'));
});
