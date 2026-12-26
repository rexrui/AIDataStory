import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb} from '../dist/db.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {allowDialogue,allowDialogueReply,decide,routingVersion} from '../dist/assets/chat-intent.js';
import {localIntent} from '../dist/assets/chat-local.js';
import {lookup} from '../dist/assets/chat-search.js';

const empty={query:async()=>({rows:[]})};
const question='帮我查查PPT相关的资产';

test('standalone spoken requests need an identifiable question or task, including topic-first phrasing',async()=>{
 for(const text of ['请教一下，海水为啥咸？','帮忙推荐三本书','可以帮忙出点主意吗','周末晚餐，推荐两道素菜','晚餐建议？','关于读书会，你有什么看法','简历优化，给点意见吧','旅行行程，帮我排一下','做个活动方案','请帮我写一封感谢信','Can you help me plan a trip?', 'Any tips for public speaking?', 'Best way to learn French?', 'How about tea?', 'Please recommend a dessert']){
  assert.ok(allowDialogue(text),text);
  assert.equal(await decide(empty,'owner',text),undefined,text);
 }
 const prior={search:{q:'夏日',items:[],public:false,shown:0}};
 for(const text of ['请教一下我的读书会方案','你对我上周整理的清单有什么看法','请帮忙推荐我存过的那份','帮我看看之前的夏日计划','我自己的简历，给点意见吧','Any tips on my saved notes?', 'Recommend a previous item','Please recommend one from our collection','读书会？','海岛攻略','能帮忙吗']){
  assert.ok(!allowDialogue(text),text);
  const r=await decide(empty,'owner',text);
  assert.ok(r&&!r.compose&&!r.source&&!r.preview,text);
 }
 for(const text of ['晚餐建议？','给点意见吧','Any tips for a trip?']){
  const r=await decide(empty,'owner',text,prior);
  assert.ok(r&&!r.compose&&!r.source&&!r.preview,text);
 }
});

test('creation target labels do not hide a site source or require a past answer',async()=>{
 for(const text of ['把以下内容存为我的提示词草稿：周一提醒交稿','创建一个写诗的Prompt，收进我的资产库','新建一个关于红茶的 Skill 资产','create a prompt draft for a garden plan']){
  for(const answer of [undefined,'不相关的旧聊天']){
   const r=await decide(empty,'owner',text,undefined,answer);
   assert.ok(r?.compose&&!r.preview&&!r.source,text);
  }
 }
 for(const text of ['把我的周报存为我的提示词草稿','新建一个来自我上周笔记的 Skill 资产','新建一个源自我的清单的 Prompt，收进我的资产库','create a prompt draft for my saved outline','create a prompt draft for the previous results','新建一个 Prompt 草稿']){
  const r=await decide(empty,'owner',text);
  assert.ok(r&&!r.compose&&!r.preview&&!r.source,text);
 }
});

test('PPT lookup and follow-ups are read-only, scoped and free of draft prompts',async t=>{
 const db=await openDb({dataDir:'memory://'});
 t.after(()=>db.close());
 const owner=randomUUID(),other=randomUUID();
 const store=assetStore(db),allowed=[],published=[];
 for(const id of [owner,other]){
  await db.query("INSERT INTO users(id,email,password_hash,nickname) VALUES($1,$2,'fixture','测试作者')",[id,id+'@example.test']);
  for(const publish of [true,false]){
   const asset=await store.create(id,'prompt',contentFrom('prompt',{title:publish?'PPT 图例':'ppt 讲义',summary:'练习',body:'合成练习',topic:'office'}),'private',publish);
   if(publish)published.push(asset);
   if(publish||id===owner)allowed.push(asset);
  }
 }
 const count=async()=>Number((await db.query('SELECT count(*) FROM assets')).rows[0].count);
 const before=await count();
 const first=await decide(db,owner,question);
 assert.equal(first.search.q,'PPT');
 assert.equal(first.search.public,false);
 assert.equal(first.search.shown,3);
 assert.deepEqual(first.search.items.map(i=>i.id).sort(),allowed.sort());
 assert.equal((await lookup(db,owner,question)).search.q,'PPT');
 const guest=await localIntent(db,other,question,undefined,true);
 assert.equal(guest.search.public,true);
 assert.equal(guest.search.q,'PPT');
 assert.equal(guest.search.shown,2);
 assert.deepEqual(guest.search.items.map(i=>i.id).sort(),published.sort());
 for(const text of ['我的PPT','把第二个另存','我好像放过一份松果表']){
  assert.ok((await localIntent(db,other,text,guest.search,true)).loginRequired,text);
 }
 let prior=first;
 for(const text of [question,'选择第一个','打开第二条','比较前两项','哪个更适合演讲？','再把第二个讲清楚','详细一点','它讲什么','第九条','继续问']){
  prior=await decide(db,owner,text,prior);
  assert.ok(prior?.search&&!prior.preview&&!prior.source&&!prior.compose,text);
  assert.doesNotMatch(prior.reply,/另存|创建|新建|整理摘记|保存为/);
 }
 const selected=await decide(db,owner,'打开第一条',first);
 for(const text of ['不要另存','可以另存吗？','第一个作为来源','第一个做精简版','它不要另存','请解释如何另存第一个']){
  const r=await decide(db,owner,text,selected);
  assert.ok(r&&!r.source&&!r.preview&&!r.compose,text);
 }
 assert.ok((await decide(db,owner,'用第一条另存',selected)).source);
 assert.ok((await decide(db,owner,'创建一个 Prompt，标题是月光，正文是写一句诗')).preview);
 assert.equal(await count(),before);
});

test('unresolved references stay local across retries and history revalidation',async()=>{
 assert.ok(routingVersion>4);
 for(const input of [question,'松果站那张表，我之前好像放过？','是不是存过杉木计划','帮我回忆我上周放的排班表','聊聊我之前写的春色计划','解释一下我的松果方案','请问我名下还有几份海岛清单','Did I ever save a pine plan?', 'Where did I put those notes?', 'What is my saved outline?', '那套图还留着没','松果清单 2026？','查一下我的PPT','解释我\u200b的松果方案']){
  for(let attempt=0;attempt<2;attempt++){
   const r=await decide(empty,'owner',input,undefined,attempt?'普通答复':undefined);
   assert.ok(r&&!r.compose&&!r.preview,input);
  }
  assert.equal(allowDialogue(input),false,input);
 }
 assert.match((await decide(empty,'owner','松果站那张表，我之前好像放过？')).reply,/关键词/);
 for(const reply of ['我的资产里有松果计划','公开库查询结果','请看第二条记录','我上周放的那张表']){
  assert.equal(allowDialogueReply(reply),false,reply);
 }
 assert.ok(allowDialogueReply('可以从三个自然段开始。'));
});

test('clear conversational questions and creative instructions remain eligible',async()=>{
 for(const input of ['你好','为什么天空是蓝色的？','换个话题，请解释松果为什么会张开。','写两句周末问候','请给我讲个笑话','怎么写一段开场白','帮我想一个新年活动主题','Explain how clouds form','Tell me a story']){
  assert.ok(allowDialogue(input),input);
  assert.equal(await decide(empty,'owner',input),undefined,input);
 }
});

test('an approved conversational answer can be drafted explicitly without relaxing source isolation',async()=>{
 const answer='欢迎来到小岛读书会。';
 const chat={dialogueText:true,reply:answer};
 const local={search:{q:'小岛',public:false,items:[],shown:0}};
 for(const text of ['帮我写一段欢迎词','PPT 怎么排版更清楚？','你对春游有什么建议？','给我一些学习英语的建议','能介绍一下你自己吗？','我想知道海为什么是蓝色的','请帮我想几个名字','新店开业，来一句宣传语','讲一个笑话']){
  assert.ok(allowDialogue(text),text);
  assert.equal(await decide(empty,'owner',text),undefined,text);
 }
 for(const text of ['换个语气','再简洁一点','更短一点','上面那句换个说法']){
  assert.equal(await decide(empty,'owner',text,chat,answer),undefined,text);
  const stay=await decide(empty,'owner',text,local,answer);
  assert.ok(stay&&!stay.compose&&!stay.source&&!stay.preview,text);
 }
 for(const text of ['把刚才那句存成一个提示词草稿','把刚才那句另存为一个提示词草稿']){
  assert.equal((await decide(empty,'owner',text,chat,answer)).compose,'prompt',text);
  for(const prior of [local,undefined,{...chat,reply:'另一个回复'}]){
   const r=await decide(empty,'owner',text,prior,answer);
   assert.ok(r&&!r.compose&&!r.source&&!r.preview,text);
  }
 }
 for(const text of ['创建一个提示词草稿，用来校对段落','新建一个写诗的 Prompt 草稿','创建草稿：类型 Prompt，用于阅读']){
  assert.equal((await decide(empty,'owner',text)).compose,'prompt',text);
 }
 for(const text of ['用我上周整理的海岛计划写一段话','我留的名单是什么','新建一个提示词草稿，内容从我的库里取','把我的提示词草稿保存为 Skill','用之前存过的清单做一个分享']){
  const r=await decide(empty,'owner',text,chat,answer);
  assert.ok(r&&!r.compose&&!r.source&&!r.preview,text);
 }
});
