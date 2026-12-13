import assert from 'node:assert/strict';
import {test} from 'node:test';
import {contentFrom,validate} from '../dist/assets/model.js';
import {assetDetail,assetPreview,editor} from '../dist/assets/views.js';
import {manifest} from '../dist/machine/routes.js';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {importAgents} from '../scripts/import-private-agents.mjs';
import {assetStore} from '../dist/assets/store.js';
import {createApp} from '../dist/app.js';
import {identityStore} from '../dist/identity/store.js';

test('Agent description, workflow, audience and dependencies survive normalization and render/export',()=>{
 const details={body:'典型场景\n场景说明',workflow:'准备 → 执行 → 复盘',audience:'业务团队',dependencies:'知识库'};
 const c=contentFrom('agent',{title:'示例',summary:'简介',topic:'marketing',source:'资料',license:'未声明许可',goal:'目标',bounds:'边界',...details});
 assert.equal(validate('agent',c,true),'');
 const html=editor({type:'agent',content:c,csrf:'test'});
 for(const [field,value] of Object.entries(details)){
  assert.equal(c[field],value);
  assert.match(html,new RegExp('name="'+field+'"'));
  assert.ok(assetDetail('agent',c).includes(value));
  assert.equal(manifest({type:'agent',content:c}).payload[field],value);
 }
 assert.equal(validate('agent',{...c,workflow:undefined},true),'','older JSON revisions lack workflow');
 assert.equal(contentFrom('prompt',{workflow:'not applicable'}).workflow,'');
});

test('private batch is idempotent and every field round-trips through storage and editor', {skip:!process.env.ADS_AGENT_FIXTURE},async t=>{
 const rows=JSON.parse(await readFile(process.env.ADS_AGENT_FIXTURE,'utf8'));
 const db=new PGlite();t.after(()=>db.close());
 for(const name of ['001-identity','002-assets','003-discovery','004-community','005-machine','006-account-safety']){
  await db.exec(await readFile(new URL('../migrations/'+name+'.sql',import.meta.url),'utf8'));
 }
 const owner='df733021-584d-4d9e-9d29-2322e0df268a';
 await db.query("INSERT INTO users(id,email,password_hash,nickname,role) VALUES($1,'test@example.test','not-used','RexHua','admin')",[owner]);
 await assert.rejects(importAgents(db,rows,'other'),/matching administrator/);
 await assert.rejects(importAgents(db,rows.map((r,i)=>i===2?{...r,workflow:''}:r),'RexHua'));
 assert.equal((await assetStore(db).owned(owner)).length,0);
 assert.equal((await importAgents(db,rows,'RexHua')).inserted,3);
 assert.equal((await importAgents(db,rows,'RexHua')).inserted,0);
 const origin='https://agents.test';
 const app=createApp(db,{origin});t.after(()=>app.close());
 const cookie='ads_session='+await identityStore(db).issue(owner,'');
 for(const source of rows){
  const [asset]=await assetStore(db).owned(owner,source.id);
  assert.equal(asset.working_status,'private');
  assert.deepEqual(await assetStore(db).visible(source.id),[]);
  assert.deepEqual(await assetStore(db).owned('cd599aba-abbb-498e-b81a-2b32232920c5',source.id),[]);
  const html=assetPreview({type:'agent',content:asset.content,csrf:'test',current:asset,visibility:'private',available:[]});
  for(const key of ['body','workflow','audience','dependencies']){
   assert.equal(asset.content[key],source[key]);
   assert.ok(html.includes(source[key]));
   assert.equal(manifest({type:'agent',content:asset.content}).payload[key],source[key]);
  }
  const path='/workspace/'+source.id;
  const view=await app.inject({url:path,headers:{cookie}});
  assert.equal(view.statusCode,200);
  const csrf=view.body.match(/name="csrf" value="([^"]+)"/)[1];
  const saved=await app.inject({method:'POST',url:path,headers:{cookie,origin,'content-type':'application/x-www-form-urlencoded'},
   payload:new URLSearchParams({...source,csrf,version:String(asset.version),action:'save',saveStatus:'private'}).toString()});
  assert.equal(saved.statusCode,303);
  assert.deepEqual((await assetStore(db).owned(owner,source.id))[0].content,asset.content);
  for(const prefix of ['/assets/','/api/v1/assets/'])assert.equal((await app.inject(prefix+source.id)).statusCode,404);
 }
});
