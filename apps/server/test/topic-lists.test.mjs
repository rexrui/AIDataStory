import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {openDb} from '../dist/db.js';

test('homepage prefers featured public revisions and falls back on withdrawal',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1';
 const app=createApp(db,{origin,marketingDir:new URL('../../../outputs/aidatastory-homepage/',import.meta.url).pathname}),store=assetStore(db);
 t.after(async()=>{await app.close();await db.close();});
 const registration=await app.inject({method:'POST',url:'/register',headers:{origin,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({user_code:'ExampleTest',nickname:'example',email:'example@example.test',password:randomUUID()}).toString()});
 assert.equal(registration.statusCode,303);
 const owner=(await db.query("SELECT id FROM users WHERE nickname='example'")).rows[0].id;
 const cards=async()=>{
  const home=await app.inject('/');
  assert.equal(home.statusCode,200);
  return JSON.parse(home.body.match(/id="public-examples">([^<]+)/)[1]);
 };
 for(const [type,id,title] of [
  ['skill','4ebb77aa-f745-4c54-81a3-692f70c7491e','视频同款复刻 | Video Remix'],
  ['agent','aea25d30-041e-47d3-8060-51dc57cd1ace','品牌玩伴 | AI Brand Companion'],
  ['tool','5e96e7b0-6716-4280-bd08-5db7e9ac2ec6','视频精剪与拼接 | FFmpeg'],
 ]){
  const live=contentFrom(type,{title,topic:'office',summary:'公开摘要',tags:'标签一,标签二'});
  await store.create(owner,type,live,'draft',true,id);
  await store.update(owner,id,1,{...live,title:'未发布',summary:'工作稿'},'private',false);
  const other=await store.create(owner,type,{...live,title:'同类新发布'},'draft',true);
  assert.deepEqual((await cards())[type],{id,title,code:type.toUpperCase(),copy:'公开摘要',tags:['标签一','标签二']});
  await store.removePublic(owner,id,2,'withdraw','private');
  assert.equal((await cards())[type].id,other);
  await store.removePublic(owner,other,1,'delete','private');
  assert.equal((await cards())[type],undefined);
  await store.update(owner,id,3,{...live,summary:'恢复公开'},'draft',true);
  assert.equal((await cards())[type].copy,'恢复公开');
 }
});

test('asset lists resolve updated topic names from the revision the reader may see',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1';
 const app=createApp(db,{origin,marketingDir:new URL('../../../outputs/aidatastory-homepage/',import.meta.url).pathname}),store=assetStore(db);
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
 const home=await html('/');
 assert.match(home,/href="\/workspace">我的资产/);
 assert.match(home,/公开标题/);
 assert.doesNotMatch(home,/私有标题|私有摘要/);
 assert.match((await app.inject('/')).body,/href="\/login">登录/);
 const mine=JSON.parse(await html('/discovery-data?status=public&days=7&scope=mine'));
 assert.deepEqual(mine.items.map(x=>[x.id,x.visibility,x.modified]),[[id,'public',true]]);
 assert.doesNotMatch((await app.inject('/discovery-data?status=private')).body,/私有标题|公开标题/);
 assert.match((await app.inject('/discover?q='+'a'.repeat(201))).body,/200/);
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
 for(let n=0;n<101;n++)await store.create(owner,'prompt',{...live,tags:'专属',title:'分页'+String(n).padStart(3,'0')},'draft',false);
 const last=await html('/workspace?tag=专属&days=7&sort=name&page_size=20&page=6');
 assert.match(last,/101 条/);
 assert.match(last,/分页100/);
 assert.doesNotMatch(last,/分页099|无主题/);
 assert.equal((await html('/workspace?page_size=50')).match(/class="catalog-grid catalog-entry/g).length,50);
 await store.removePublic(owner,id,2,'withdraw','private');
 const report=await html('/admin/reports');
 assert.ok(report.includes('资产不再公开')&&!/工作稿主题|发布 &amp; 新名|私有标题/.test(report));
 await db.query("UPDATE reports SET status='hidden',decision='已核实' WHERE asset_id=$1",[id]);
 assert.ok((await html('/moderation-notices')).includes('工作稿主题'));
});
