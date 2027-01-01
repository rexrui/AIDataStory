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
 const teamList=await turn('只看团队');assert.equal(teamList.matches[0].href,'/assets/'+id);
 await appendEvent(db,'remove',other,{member:account});await appendEvent(db,'assign',other,{team,member:account});
 const revoked=await turn('打开第一个');assert.equal(revoked.matches[0].unavailable,true);
 assert.deepEqual(revoked.groups.find(g=>g.groupId===teamList.groupId).matches,[{n:1,unavailable:true}]);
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

test('historical groups bind numbers to the original visible revision, not to a new list or a namesake',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://dialog.test',app=createApp(db,{origin});
 const auth=identityStore(db),store=assetStore(db),key=process.env.ARK_API_KEY;
 t.after(async()=>{if(key===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=key;await app.close();await db.close();});
 process.env.ARK_API_KEY='synthetic';
 const wire=[];
 t.mock.method(globalThis,'fetch',async(_,init)=>{wire.push(init.body);return Response.json({output:[]});});
 const token=await auth.register('viewer@example.test','viewer','fixture','viewer'),account=(await auth.actor(token)).id;
 const author=(await auth.actor(await auth.register('owner@example.test','owner','fixture','owner'))).id;
 const {revision}=await choose(db,account,true);
 const content=(title,body)=>contentFrom('skill',{title,body,summary:'概要 '+title,topic:'office'});
 const add=(title,body,owner=author,publish=true)=>store.create(owner,'skill',content(title,body),'draft',publish);
 for(let i=1;i<=6;i++)await add('PPT 方案'+i,'先列提纲 '+i);
 for(let i=1;i<=4;i++)await add('营销活动'+i,'先设计活动 '+i);
 await add('PPT 私有','不可见',author,false);
 const post=(op,data={},cookie=token)=>app.inject({url:'/workspace/assistant/studio/'+op,method:'POST',
  headers:{origin,cookie:'ads_session='+cookie},payload:{protocol:3,csrf:csrfFor(cookie),account,...data}});
 const {chatId}=(await post('open')).json();
 let seq=0;
 const step=async(text,extra={},status=200)=>{
  const response=await post('turn',{chatId,seq,text,requestId:randomUUID(),revision,remote:true,...extra});
  const events=response.body.trim().split('\n').map(s=>JSON.parse(s)),last=events.at(-1);
  assert.equal(last.status??response.statusCode,status,response.body);
  if(status===200){
   assert.equal(last.event,'done');assert.equal(last.seq,++seq);
   assert.ok(Array.isArray(last.groups));
  }
  return last;
 };
 await step('你好');
 const slides=await step('帮我查询PPT资产'),ads=await step('帮我查询营销相关资产');
 const first=slides.groupId,second=ads.groupId;
 assert.ok(first&&second&&first!==second);
 const all=(await step('你好')).groups;
 assert.deepEqual(all,[{groupId:first,matches:slides.matches},{groupId:second,matches:ads.matches}]);
 assert.deepEqual(all.map(g=>g.matches.length),[5,4]);
 const original=slides.matches[1],other=ads.matches[1];
 assert.notEqual(original.href,other.href);
 const natural=await step('上次 PPT 里的第二个怎么用？');
 assert.equal(natural.groupId,first);assert.equal(natural.matches[0].href,original.href);
 assert.match(natural.matches[0].excerpt,/先列提纲/);
 assert.doesNotMatch(JSON.stringify(natural.groups),/先列提纲|先设计活动|不可见/);
 assert.equal((await step('营销里的第二个怎么用？')).matches[0].href,other.href);
 const earlier=await step('比较最早那组的前两个');
 assert.equal(earlier.groupId,first);assert.match(earlier.message,/对比第 1 和第 2 项/);
 assert.deepEqual(earlier.matches.map(m=>m.href),slides.matches.slice(0,2).map(m=>m.href));
 assert.ok(earlier.matches.every(m=>m.excerpt.includes('先列提纲')));
 const compare=await step('比较前两条',{groupId:first});
 assert.equal(compare.groupId,first);assert.deepEqual(compare.matches.map(m=>m.href),slides.matches.slice(0,2).map(m=>m.href));
 const more=await step('展开更多',{groupId:first});
 assert.equal(more.groupId,first);assert.equal(more.matches.length,6);
 assert.deepEqual((await step('',{regenerate:true})).matches,more.matches);
 await step('第二个怎么用',{groupId:randomUUID()},409);
 const otherLogin=await auth.issue(account,'');
 assert.equal((await post('state',{chatId},otherLogin)).statusCode,409);
 assert.equal((await post('turn',{chatId,seq,requestId:randomUUID(),groupId:first,text:'第一个怎么用'},otherLogin)).statusCode,409);
 const unknown=(await post('open')).json();
 await step('第二个怎么用',{chatId:unknown.chatId,seq:0,groupId:first},409);
 const ambiguous=await step('上次 财务 的第二个怎么用？');
 assert.ok(!ambiguous.matches);assert.match(ambiguous.message,/指定/);
 assert.equal((await step('',{regenerate:true})).message,ambiguous.message);
 await step('打开营销第一项');
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[original.href.split('/').at(-1)]);
 await add(original.title,'同名替补',account);
 const state=(await post('state',{chatId})).json();
 assert.deepEqual(state.groups[0].matches[1],{n:2,unavailable:true});
 assert.deepEqual(state.groups[0].matches[2],slides.matches[2]);
 assert.deepEqual(state.groups[1].matches,ads.matches);
 const revoked=await step('上次 PPT 里的第二个怎么用？');
 for(const result of [revoked,await step('',{regenerate:true})]){
  assert.equal(result.groupId,first);
  assert.deepEqual(result.matches,[{n:2,unavailable:true}]);
  for(const hidden of [original.title,original.href,'同名替补'])assert.ok(!JSON.stringify(result).includes(hidden));
 }
 await step('',{regenerate:true,groupId:second},409);
 await step('第二项怎么用',{groupId:second});
 const earliest=await step('再讲讲最早那组的第二个');
 assert.equal(earliest.groupId,first);assert.deepEqual(earliest.matches,[{n:2,unavailable:true}]);
 const numbered=await step('第二组的第二项怎么用');
 assert.equal(numbered.groupId,second);assert.equal(numbered.matches[0].href,other.href);
 assert.ok(!(await step('第七组的第二个怎么用')).matches);
 const partial=await step('比较前两个',{groupId:first});
 assert.ok(partial.matches.every(m=>!m.excerpt));assert.match(partial.message,/不可用/);
 const noHit=await step('找未命中内容');
 assert.deepEqual(noHit.matches,[]);assert.equal(noHit.groups.length,2);
 assert.equal((await step('第二个怎么用',{groupId:second})).matches[0].href,other.href);
 await store.update(author,other.href.split('/').at(-1),1,content(other.title,'替换内容'),'draft',true);
 const revised=await step('第二个怎么用',{groupId:second});
 assert.deepEqual(revised.matches,[{n:2,unavailable:true}]);
 assert.deepEqual(revised.groups[1].matches[1],{n:2,unavailable:true});
 const owned=await add('培训手册','仅本人可见',account,false);
 const mine=await step('查找我的培训手册');
 assert.equal(mine.matches[0].href,'/workspace/'+owned);
 await store.update(account,owned,1,content('培训手册','另一版本'),'draft',false);
 const changed=await step('第一个怎么用',{groupId:mine.groupId});
 assert.deepEqual(changed.matches,[{n:1,unavailable:true}]);
 assert.deepEqual(changed.groups.at(-1).matches,changed.matches);
 assert.doesNotMatch(JSON.stringify(changed),/仅本人可见|另一版本|替换内容/);
 const replacement=await step('你好帮我查询PPT资产');
 assert.notEqual(replacement.groupId,first);assert.ok(replacement.matches.length);
 assert.match((await step('上次 PPT 里的第二个怎么用？')).message,/选择|指定|重新查找/);
 assert.equal(wire.length,0);
 t.diagnostic(JSON.stringify({before:all.map(g=>g.matches.map(m=>m.n)),
  after:changed.groups.map(g=>g.matches.map(m=>m.unavailable?null:m.n)),modelCalls:wire.length}));
});

test('expired group numbers are never reassigned and compound ordinals do not select their last digit',async()=>{
 const {mentionedGroup,lookupStudio}=await import('../dist/assets/studio-search.js');
 const groups=Array.from({length:12},(_,i)=>({order:i+2,q:'主题'+(i+2)}));
 const resolve=text=>mentionedGroup(groups,text,new Set());
 assert.equal(resolve('最早那组的第一个'),null);
 assert.equal(resolve('第1组的第一个'),null);
 assert.equal(resolve('第十组的第四条'),groups[8]);
 assert.equal(resolve('第十一组的第二个'),groups[9]);
 const row={id:randomUUID(),revision:randomUUID(),title:'首项',type:'skill',body:'只选第一条时可见',summary:'摘要',grant:null,version:null};
 const list={items:[row],shown:1,q:'',scope:'公开'};
 const invalid=await lookupStudio({query:async()=>({rows:[row]})},randomUUID(),'第十一项怎么用','follow',list);
 assert.match(invalid.message,/编号/);assert.ok(!invalid.matches[0].excerpt);
});
