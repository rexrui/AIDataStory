import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {csrfFor} from '../dist/identity/security.js';
import {choose} from '../dist/assets/chat-consent.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {appendEvent} from '../dist/assets/team-access.js';

test('Studio local dialog, visible revisions, stable selection and suspended saves',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://dialog.test',app=createApp(db,{origin});
 const old=process.env.ARK_API_KEY;
 t.after(async()=>{if(old===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=old;await app.close();await db.close();});
 const auth=identityStore(db),store=assetStore(db);
 const user=async name=>{const token=await auth.register(name+'@example.test',name,'fixture',name);return {token,id:(await auth.actor(token)).id};};
 const {token,id:account}=await user('reader'),other=(await user('author')).id;
 const content=title=>contentFrom('skill',{title,summary:'第一句。第二句。',body:'先选母版。',topic:'office'});
 const add=(owner,title,publish=false)=>store.create(owner,'skill',content(title),'draft',publish);
 const a=await add(account,'制作PPT提纲'),b=await add(account,'幻灯片排版'),p=await add(other,'PowerPoint 讲义',true);
 await add(other,'PPT 私密');const hidden=await add(account,'PPT 隐藏');
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[hidden]);
 const team=randomUUID(),id=await add(other,'演示文稿模板');
 await appendEvent(db,'create',other,{team,name:'合成'});const membership=await appendEvent(db,'assign',other,{team,member:other});
 await appendEvent(db,'assign',other,{team,member:account});
 const revision=(await db.query('SELECT working_revision_id FROM assets WHERE id=$1',[id])).rows[0].working_revision_id;
 await appendEvent(db,'publish',other,{team,asset:id,revision,membership});
 for(const aid of [p,id])await store.update(other,aid,1,content('PPT 未共享'),'draft',false);
 const {revision:permit}=await choose(db,account,true);
 const wire=[];
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  wire.push(JSON.parse(init.body).input[1].content);
  return Response.json({output:[{content:[{type:'output_text',text:'先列出结论和证据。'}]}]});
 });
 const post=(op,data={})=>app.inject({url:'/workspace/assistant/studio/'+op,method:'POST',
  headers:{origin,cookie:'ads_session='+token},payload:{protocol:3,csrf:csrfFor(token),account,...data}});
 const session=async()=>{
  let {chatId,seq}=(await post('open')).json();
  return async(text,extra={})=>{
   const response=await post('turn',{chatId,seq,text,requestId:randomUUID(),remote:true,revision:permit,...extra});
   const last=JSON.parse(response.body.trim().split('\n').at(-1));
   assert.equal(last.event,'done',response.body);seq=last.seq;return last;
  };
 };
 const q='帮我找一下制作PPT的资产';
 delete process.env.ARK_API_KEY;
 const cold=await (await session())(q);
 assert.equal(cold.matches.length,4,JSON.stringify(cold));
 assert.doesNotMatch(JSON.stringify(cold),/隐藏|私密|未共享|先定位/);
 process.env.ARK_API_KEY='synthetic';
 const turn=await session();
 assert.match((await turn('你好')).message,/你好/);
 assert.match((await turn('你是谁')).message,/AIDataStory/);
 assert.deepEqual((await turn(q)).matches,cold.matches);
 for(const s of ['找做 ppt 的','搜 PowerPoint','有没有能做幻灯片的资产'])assert.deepEqual((await turn(s)).matches,cold.matches);
 assert.match((await turn('介绍为一个 AI App')).message,/选择/);
 assert.equal((await turn('只看 Skill')).matches.length,4);
 assert.equal((await turn('只看我的')).matches.length,2);
 assert.equal((await turn('比较前两个')).matches.length,2);
 const second=(await turn('第二个怎么用')).matches[0];assert.match(second.excerpt,/母版/);
 const pub=await turn('再看公开库');assert.equal(pub.matches[0].href,'/assets/'+p);
 assert.match((await turn('把第一个的简介改短')).message,/只读/);
 assert.equal((await turn('只看团队')).matches[0].href,'/assets/'+id);
 await appendEvent(db,'remove',other,{member:account});await appendEvent(db,'assign',other,{team,member:account});
 assert.equal((await turn('打开第一个')).matches[0].unavailable,true);
 assert.equal((await turn('清除筛选')).matches.length,4);
 assert.equal((await turn('找火山口潜水课件')).matches.length,0);
 const fresh=await session();await fresh(q);
 const edit=await fresh('把第二个的简介改短，正文别动');
 assert.deepEqual(edit.draft.values,{summary:'第一句'});
 assert.equal('/workspace/'+edit.target.id,second.href);
 const save={chatId:edit.chatId,seq:edit.seq,proposalId:edit.proposalId,requestId:randomUUID(),confirmed:true};
 const lookup=await fresh(q);
 assert.equal(lookup.paused,true);assert.deepEqual(lookup.matches,cold.matches);
 assert.equal((await post('save',save)).statusCode,409);
 assert.equal((await post('save',{...save,seq:lookup.seq})).statusCode,409);
 const restored=await fresh('返回原稿');assert.deepEqual(restored.draft,edit.draft);
 const commit={...save,seq:restored.seq};
 const saved=(await post('save',commit)).json();
 assert.equal(saved.receipt.version,2);assert.deepEqual((await post('save',commit)).json().receipt,saved.receipt);
 assert.ok([a,b].includes(saved.receipt.assetId));
 assert.equal(wire.length,0);
 assert.match((await turn('怎样做一页汇报 PPT？')).message,/结论/);
 await turn('再短点');await turn('',{regenerate:true});
 assert.ok(wire.length>=3);assert.doesNotMatch(JSON.stringify(wire),/幻灯片排版|先选母版|潜水课件|帮我找/);
 const file=await session();
 const answer=await file('里面提到哪两项功能？',{remote:false,inputs:[{text:'功能一：核对受众。功能二：整理提纲。'}]});
 assert.match(answer.message,/核对受众/);assert.ok(!answer.proposalId);
 const card=await file('整理成 AI App',{remote:false});
 const patch=(await post('edit',{chatId:card.chatId,seq:card.seq,proposalId:card.proposalId,values:{title:'保留手改'}})).json();
 const resume=await post('turn',{chatId:card.chatId,seq:patch.seq,text:q,requestId:randomUUID()});
 const suspended=JSON.parse(resume.body.trim().split('\n').at(-1));
 assert.equal(suspended.paused,true);
 const back=await post('turn',{chatId:card.chatId,seq:suspended.seq,text:'返回原稿',requestId:randomUUID()});
 const result=JSON.parse(back.body.trim().split('\n').at(-1));
 assert.deepEqual(result.draft,patch.draft);assert.deepEqual(result.sources,card.sources);
});

test('search outage is distinct from no matches and never reuses old results',async()=>{
 const {lookupStudio}=await import('../dist/assets/studio-search.js');
 const owner=randomUUID(),prior={items:[{id:randomUUID()}],shown:1,q:'旧主题',scope:'我的'};
 const failure=await lookupStudio({query:async()=>{throw Error('fixture');}},owner,'找设备','search',prior);
 assert.equal(failure.failed,true);assert.deepEqual(failure.search.items,[]);
 assert.doesNotMatch(failure.message,/没有找到|fixture/);
 const empty=await lookupStudio({query:async()=>({rows:[]})},owner,'找设备','search',prior);
 assert.match(empty.message,/没有找到/);assert.deepEqual(empty.matches,[]);
});

test('repeated site references stay local and attachment edits preserve protected fields',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://dialog.test',app=createApp(db,{origin});
 const old=process.env.ARK_API_KEY;
 t.after(async()=>{if(old===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=old;await app.close();await db.close();});
 const auth=identityStore(db),store=assetStore(db);
 const user=async name=>{const token=await auth.register(name+'@example.test',name,'fixture',name);return {token,id:(await auth.actor(token)).id};};
 const {token,id:account}=await user('reader'),other=(await user('author')).id;
 const content=title=>contentFrom('skill',{title,summary:'第一句。第二句。',body:'先选母版。',topic:'office'});
 const add=(owner,title,publish=false)=>store.create(owner,'skill',content(title),'draft',publish);
 const {revision:permit}=await choose(db,account,true);
 const wire=[];
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  wire.push(JSON.parse(init.body).input[1].content);
  return Response.json({output:[{content:[{type:'output_text',text:'先列出结论和证据。'}]}]});
 });
 const post=(op,data={})=>app.inject({url:'/workspace/assistant/studio/'+op,method:'POST',
  headers:{origin,cookie:'ads_session='+token},payload:{protocol:3,csrf:csrfFor(token),account,...data}});
 const session=async()=>{
  let {chatId,seq}=(await post('open')).json();
  return async(text,extra={})=>{
   const response=await post('turn',{chatId,seq,text,requestId:randomUUID(),remote:true,revision:permit,...extra});
   const last=JSON.parse(response.body.trim().split('\n').at(-1));
   assert.equal(last.event,'done',response.body);seq=last.seq;return last;
  };
 };
 const q='帮我找一下制作PPT的资产';
 process.env.ARK_API_KEY='synthetic';
 await add(account,'制作PPT提纲');
 const random='Layout '+randomUUID();
 const title='幻灯片排版 | '+random;
 const id=await add(account,title);
 const turn=await session();
 const first=await turn(q);
 const n=first.matches.find(x=>x.title===title).n;
 const repeat='请介绍刚才那条幻灯片排版怎么用？';
 await turn('第'+n+'个怎么用');
 for(const question of [repeat,'请介绍刚才选的幻灯片排版怎么用？','刚才提到的幻灯片排版怎么用？',
   '请解释《幻灯片排版》的使用方法','讲讲'+random.toUpperCase(),'能讲一下'+title+'吗？','刚才选的怎么用？']){
  for(const r of [await turn(question),await turn('',{regenerate:true})]){
   assert.equal(r.matches[0].href,'/workspace/'+id);assert.match(r.matches[0].excerpt,/母版/);
  }
 }
 const edit=await session();await edit(q);
 const original=await edit('把第一个的简介改短，正文别动');
 const update=await edit('把摘要改为 核对受众再整理三页，正文别动',{inputs:[{text:'核对受众，再按三页组织。'}]});
 assert.equal(update.target.id,original.target.id);
 assert.deepEqual(update.draft.values,{summary:'核对受众再整理三页'});
 const patch=(await post('edit',{chatId:update.chatId,seq:update.seq,proposalId:update.proposalId,values:{body:'手改正文'}})).json();
 const res=await post('turn',{chatId:update.chatId,seq:patch.seq,text:'把摘要改成 新提纲，正文不要修改',inputs:[{text:'第二份材料。'}],requestId:randomUUID()});
 const revised=JSON.parse(res.body.trim().split('\n').at(-1));
 assert.equal(revised.draft.values.body,'手改正文');assert.equal(revised.draft.values.summary,'新提纲');
 await add(other,title,true);
 const dup=await session();await dup(q);await dup('第'+n+'个怎么用');
 assert.match((await dup(repeat)).message,/编号/);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[id]);
 for(const r of [await turn(repeat),await turn('',{regenerate:true})]){
  assert.equal(r.matches[0].unavailable,true);assert.doesNotMatch(JSON.stringify(r.matches),/排版|母版/);
 }
 assert.equal(wire.length,0);
 assert.match((await turn('怎样做一页汇报 PPT？')).message,/结论/);
 assert.equal(wire.length,1);assert.doesNotMatch(JSON.stringify(wire),/排版|母版|刚才那条|帮我找|Layout/);
 assert.equal((await turn('请解释《'+random+'》')).matches[0].unavailable,true);
 await turn('找库存查询');
 assert.match((await turn('请解释《'+random+'》')).message,/重新查找/);
 assert.equal(wire.length,1);
});

test('a standalone existing App update still goes through target selection',async()=>{
 const {dialogIntent}=await import('../../web/studio-dialog.mjs');
 assert.equal(dialogIntent('帮我更新之前那个 App，只补上效果复盘，其他不动。'),undefined);
 for(const s of ['请介绍刚才那条幻灯片排版怎么用？','讲讲上面那项资产','刚选中的那条怎么用？'])
  assert.equal(dialogIntent(s),'follow');
});

test('draft usage, ambiguous update and reloading cannot discard edits or reuse confirmation',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://dialog.test',app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const auth=identityStore(db),token=await auth.register('resume@example.test','resume','fixture','resume');
 const account=(await auth.actor(token)).id;
 const post=(op,data={})=>app.inject({url:'/workspace/assistant/studio/'+op,method:'POST',
  headers:{origin,cookie:'ads_session='+token},payload:{protocol:3,csrf:csrfFor(token),account,...data}});
 for(const ask of [true,false]){
  const {chatId}= (await post('open')).json();
  const turn=async(seq,text,extra={})=>{
   const reply=await post('turn',{chatId,seq,text,requestId:randomUUID(),...extra});
   const last=JSON.parse(reply.body.trim().split('\n').at(-1));
   assert.equal(last.event,'done',reply.body);return last;
  };
  const card=await turn(0,'整理成 AI App',{inputs:[{text:'巡检台。先检查阀门，再提交台账。'}]});
  const values={title:'巡检台'+Number(ask)+' | Inspection '+Number(ask),summary:'核对巡检',audience:'巡检员',body:'先检查阀门，再提交台账。',topic:'office'};
  const edit=(await post('edit',{chatId,seq:card.seq,proposalId:card.proposalId,values})).json();
  const save={chatId,seq:edit.seq,proposalId:edit.proposalId,confirmed:true,requestId:randomUUID()};
  let seq=edit.seq;
  if(ask){
   const answer=await turn(seq,'刚才那个怎么用');
   assert.match(answer.message,/检查阀门/);seq=answer.seq;
  }
  const switcher=await turn(seq,'帮我更新之前那个 App');
  assert.equal(switcher.paused,true);assert.ok(!switcher.targets);
  const state=(await post('state',{chatId,restore:true})).json();
  assert.equal(state.paused,true);assert.ok(!state.draft);
  const resume=await turn(state.seq,ask?'返回原稿':'继续编辑原稿');
  assert.deepEqual(resume.draft,edit.draft);assert.deepEqual(resume.sources,edit.sources);
  assert.notEqual(resume.proposalId,edit.proposalId);
  assert.equal((await post('save',save)).statusCode,409);
  const changed=(await post('edit',{chatId,seq:resume.seq,proposalId:resume.proposalId,values:{summary:'复核台账'+Number(ask)}})).json();
  assert.equal(changed.draft.values.audience,'巡检员');
  const commit={...save,requestId:randomUUID(),seq:changed.seq,proposalId:changed.proposalId};
  const saved=(await post('save',commit)).json();
  assert.ok(saved.receipt,JSON.stringify(saved));assert.deepEqual((await post('save',commit)).json().receipt,saved.receipt);
  await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[saved.receipt.assetId]);
  assert.notEqual((await post('state',{chatId,restore:true})).statusCode,200);
 }
});
