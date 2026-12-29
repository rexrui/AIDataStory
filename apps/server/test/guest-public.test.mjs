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
 async function send(text,context,previous){
  const r=await app.inject({method:'POST',url:'/workspace/chats/guest',headers:{origin},payload:text?{text,context,previous}:{restore:true,context}});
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
 for(const question of ['你好','你是谁？','你能做什么','你有哪些功能？']){
  const chat=await send(question,first.context);
  assert.ok(!chat.loginRequired&&!chat.results);
  assert.equal(chat.context,first.context);
  assert.match(chat.reply,/公开/);
 }
 assert.deepEqual((await send('你好，帮我查询PPT资产')).results,first.results);
 assert.ok((await send('你好，查我的资产')).loginRequired);
 const mine=await send('我的资产',first.context);
 assert.ok(mine.loginRequired);assert.equal(mine.context,first.context);
 const other=await send('找预算模板');
 const scoped=await send('上次 PPT 里的第二个怎么用？',other.context,[first.context]);
 assert.deepEqual(scoped.results,[first.results[1]]);
 assert.match((await send('上次 PPT 里的第二个怎么用？',other.context)).reply,/无法确定/);
 const earliest=await send('再讲讲最早那组的第二个',other.context,[first.context,other.context]);
 assert.deepEqual(earliest.results,[first.results[1]]);
 assert.equal(earliest.origin,0);
 const comparison=await send('比较最早那组的前两个',other.context,[first.context,other.context]);
 assert.deepEqual(comparison.results,first.results.slice(0,2));
 assert.ok(!(await send('你好，我想了解你能做什么',mine.context)).loginRequired);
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
 // A single displayed list is itself the first entry in the new protocol.
 const single=await send('你好',first.context,[first.context]);
 assert.deepEqual(single.revoked,[[2]]);assert.ok(!single.context);
 const stillVisible=await send('第一个怎么用',first.context,[first.context]);
 assert.ok(stillVisible.context);assert.deepEqual(stillVisible.results,[first.results[0]]);
 assert.equal((await send('第一个怎么用',first.context)).context,undefined);
 const independent=await send('第二个怎么用',other.context,[first.context,other.context]);
 assert.deepEqual(independent.results,[other.results[1]]);
 assert.doesNotMatch(JSON.stringify(independent),/PPT 练习/);
 const revoked=await send('上次 PPT 里的第二个怎么用？',other.context,[first.context]);
 const checked=await send('你好',other.context,[first.context,other.context]);
 assert.deepEqual(checked.revoked,[[2],[]]);assert.equal(checked.context,other.context);
 assert.ok(revoked.invalidated&&!revoked.context);
 assert.doesNotMatch(JSON.stringify(revoked),/先选模板|预算模板/);
 for(const text of [null,'第二个怎么用','我的资产']){
  const changed=await send(text,first.context);
  assert.equal(changed.invalidated,true);assert.equal(changed.context,undefined);
  assert.ok(!JSON.stringify(changed).includes(first.results[1].title));
 }
});
