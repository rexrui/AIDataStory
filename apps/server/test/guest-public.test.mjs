import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';

test('guest search keeps public order, verifies displayed versions and never replays a private request',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1:49418',app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const owner=randomUUID(),store=assetStore(db);
 await db.query("INSERT INTO users(id,email,password_hash,nickname) VALUES($1,$2,'fixture','作者')",[owner,owner+'@example.test']);
 const make=(title,type='skill',publish=true,body='先选模板，再导出。')=>store.create(owner,type,contentFrom(type,{title,summary:'合成摘要',body,topic:'office'}),'draft',publish);
 for(let i=1;i<=6;i++)await make('PPT 练习 '+i);
 await make('PPT 排版','prompt');
 await make('PPT 私稿','skill',false,'秘密步骤');
 await make('用途示例','prompt',true,'适用于产品汇报。');
 await make('预算模板');
 await make('制作预算模板');
 await make('无说明示例','ai_app',true,'');
 const snapshot=async()=> (await db.query('SELECT id,version FROM assets ORDER BY id')).rows;
 const before=await snapshot();
 async function send(text,context){
  const r=await app.inject({method:'POST',url:'/workspace/chats/guest',headers:{origin},payload:text?{text,context}:{restore:true,context}});
  assert.equal(r.statusCode,200,text);
  return r.json();
 }
 const first=await send('找 PPT');
 assert.equal(first.results.length,5);
 const read=c=>JSON.parse(Buffer.from(c.split('.')[0],'base64url')).search;
 for(const text of ['帮我找一下制作PPT的资产','帮我查查PPT相关的资产','找用于制作 PPT 的资产']){
  const result=await send(text);
  assert.equal(read(result.context).q,'PPT',text);
  assert.deepEqual(result.results,first.results);
 }
 assert.equal(read((await send('找制作预算模板的资产')).context).q,'预算模板');
 assert.equal(read((await send('找《制作预算模板》')).context).q,'制作预算模板');
 const typed=await send('找制作PPT的 Skill');
 assert.equal(read(typed.context).type,'skill');
 assert.equal(read(typed.context).items.length,6);
 assert.equal((await send('找制作PPT 排版的资产')).results.length,1);
 const mine=await send('我的资产',first.context);
 assert.ok(mine.loginRequired);assert.equal(mine.context,first.context);
 const second=await send('第二个怎么用？',mine.context);
 assert.match(second.reply,/先选模板，再导出/);
 assert.deepEqual(second.results,[first.results[1]]);
 const restored=await send(null,second.context);
 assert.deepEqual(restored.results,first.results);
 assert.doesNotMatch(JSON.stringify(restored),/私稿|秘密步骤|先选模板/);
 assert.match((await send('第六个怎么用',restored.context)).reply,/已显示/);
 assert.match((await send('第二个怎么用')).reply,/重新查询/);
 const descriptive=await send('找用途示例');
 assert.match((await send('第一个怎么用',descriptive.context)).reply,/未识别到明确操作步骤/);
 const missing=await send('找无说明示例');
 assert.match((await send('第一个怎么用',missing.context)).reply,/没有公开使用说明/);
 assert.deepEqual(await snapshot(),before);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[first.results[1].href.split('/').pop()]);
 for(const text of [null,'第二个怎么用','我的资产']){
  const changed=await send(text,first.context);
  assert.equal(changed.invalidated,true);assert.equal(changed.context,undefined);
  assert.ok(!JSON.stringify(changed).includes(first.results[1].title));
 }
});
