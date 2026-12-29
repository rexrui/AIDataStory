import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {csrfFor} from '../dist/identity/security.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {choose} from '../dist/assets/chat-consent.js';
import {dialogIntent,explicitCreation,freshAttachment} from '../../web/studio-dialog.mjs';

async function session(t){
 const db=await openDb({dataDir:'memory://'}),origin='https://studio.test',app=createApp(db,{origin});
 const prior={ARK_API_KEY:process.env.ARK_API_KEY,ARK_EXTRACT_MODEL:process.env.ARK_EXTRACT_MODEL};
 process.env.ARK_API_KEY='test-double';
 delete process.env.ARK_EXTRACT_MODEL;
 t.after(async()=>{
  for(const [k,v] of Object.entries(prior))if(v===undefined)delete process.env[k];else process.env[k]=v;
  await app.close();await db.close();
 });
 const calls=[];
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  const data=JSON.parse(JSON.parse(init.body).input[1].content);
  calls.push(data);
  if(data.text.includes('失败')||data.stage==='draft'&&data.text.includes('分组'))return new Response(null,{status:503});
  const text=data.stage==='answer'?'合成回答。':JSON.stringify(data.stage==='plan'?
   data.text.includes('分组')?{action:'create',type:'ai_app'}:{action:'answer'}:
   data.text.includes('采纳')?{values:{summary:'核对库存。'},evidence:[{field:'summary',source:'S1',page:1,quote:'核对库存。'}]}:
   {values:{},evidence:[]});
  return Response.json({output:[{content:[{type:'output_text',text}]}]});
 });
 const store=identityStore(db),token=await store.register('studio@example.test','studio','fixture','studio');
 const {id:account}=await store.actor(token),csrf=csrfFor(token),{revision}=await choose(db,account,true);
 const post=async(op,data={})=>{
  const res=await app.inject({url:'/workspace/assistant/studio/'+op,method:'POST',headers:{origin,cookie:'ads_session='+token},
   payload:{protocol:3,account,csrf,...data}});
  const last=JSON.parse(res.body.trim().split('\n').at(-1));
  assert.equal(res.statusCode,200,res.body.slice(-300));
  return last;
 };
 const turn=({chatId,seq},text,extra)=>post('turn',{chatId,seq,requestId:randomUUID(),text,remote:true,revision,...extra});
 const guest=async(text,context)=>(await app.inject({url:'/workspace/chats/guest',method:'POST',headers:{origin},payload:{text,context}})).json();
 return {db,post,turn,guest,calls,auth:store};
}

test('model identity uses a public alias only, usage follows the requested committed turn',async t=>{
 const {post,turn,calls,guest}=await session(t);
 let s=await post('open');
 for(const text of ['你用的什么模型','现在的AI助手用的什么模型','AI 助手现在用的是哪个模型？']){
  s=await turn(s,text);
  assert.match(s.message,/AIDataStory.*豆包/);
  assert.doesNotMatch(s.message,/260915|ARK|test-double/);
 }
 process.env.ARK_EXTRACT_MODEL='private-deployment-id';
 s=await turn(s,'你是什么模型？');
 assert.match(s.message,/自定义.*无法确认/);
 assert.doesNotMatch(JSON.stringify(s),/private-deployment-id|豆包/);
 delete process.env.ARK_API_KEY;
 s=await turn(s,'你用的是什么模型？');
 assert.match(s.message,/未启用/);
 process.env.ARK_API_KEY='test-double';
 const question='你在使用PPT资产查询的时候用了大模型吗';
 assert.match((await turn(await post('open'),question)).message,/无法确认/);
 s=await turn(s,'帮我查询PPT资产');
 const lookup=s.seq;
 s=await turn(s,'上一轮有没有调用模型？');
 assert.match(s.message,/资产查询.*未调用大模型/);
 s=await turn(s,'哦');
 assert.equal(s.message,'好的。');
 s=await turn(s,question);
 assert.ok(s.message.includes('第 '+lookup+' 轮'));
 assert.match(s.message,/查询.*未调用大模型/);
 const wrong=await turn(s,'上一轮查询PPT资产时用了模型吗？');
 assert.match(wrong.message,/无法确认/);
 s=wrong;
 assert.match((await turn(s,'上次检索器材时用了模型吗？')).message,/无法确认/);
 assert.equal(calls.length,0);
 const g=await guest('你用的什么模型');
 assert.match(g.reply,/游客.*站内/);
 assert.match((await guest(question)).reply,/无法确认/);
 for(const text of ['帮我查找大模型资产','查询模型使用资产'])assert.equal(dialogIntent(text),'search');
 for(const text of ['怎样使用语言模型？','大模型是什么','创建一个模型评估工具'])assert.ok(!['usage','model'].includes(dialogIntent(text)));
});

test('only dispatched requests count, adoption and fallback survive history without exposing configuration',async t=>{
 const {turn,post,calls}=await session(t);
 let s=await turn(await post('open'),'为什么要做记录？');
 assert.equal(s.message,'合成回答。');
 const recover=await post('state',{chatId:s.chatId,requestId:s.requestId,seq:0});
 assert.equal(recover.completed,true);
 assert.equal(recover.result.message,s.message);
 process.env.ARK_EXTRACT_MODEL='other-model';
 const restored=await post('state',{chatId:s.chatId,restore:true});
 assert.doesNotMatch(JSON.stringify(restored),/activity|calls|standard|other-model/);
 s=await turn(restored,'上一轮用到模型了吗？');
 assert.match(s.message,/豆包.*1 次请求.*采用 1 次.*回答/);
 s=await turn(s,'为什么会失败？');
 s=await turn(s,'刚才使用了大模型吗？');
 assert.match(s.message,/外部模型.*失败/);
 s=await turn(s,'整理为 AI App',{inputs:[{text:'AI App | 中性排班台\n用途：汇总轮班。'}]});
 assert.equal(s.draft.values.title,'中性排班台');
 s=await turn(s,'上一轮有没有用模型');
 assert.match(s.message,/2 次请求.*未采用 2 次/);
 assert.deepEqual(calls.map(c=>c.stage),['answer','answer','plan','draft']);
});

test('topic and type complete a local unsaved draft across an interlude with no guessed facts',async t=>{
 const {post,turn,calls,db}=await session(t);
 let s=await turn(await post('open'),'帮我创建一个 关于Orchid的资产');
 assert.ok(s.awaitingTopic&&!s.proposalId);
 assert.match(s.message,/Orchid.*AI App/);
 s=await turn(s,'第二项怎么用');
 assert.ok(!s.proposalId&&s.awaitingTopic);
 const restored=await post('state',{chatId:s.chatId,restore:true});
 assert.equal(restored.turns[0].user,'帮我创建一个 关于Orchid的资产');
 s=await turn(restored,'AI App，用于整理会议要点');
 assert.ok(s.proposalId&&!s.saved&&!s.awaitingTopic);
 assert.equal(s.draft.type,'ai_app');
 assert.deepEqual(s.draft.values,{title:'Orchid',summary:'用于整理会议要点',body:'用于整理会议要点'});
 const again=await turn(s,'',{regenerate:true});
 assert.deepEqual(again.draft,s.draft);
 const fresh=await turn(await post('open'),'创建一个关于模型分析的提示词');
 assert.equal(fresh.draft.type,'prompt');
 assert.equal(fresh.draft.values.title,'模型分析');
 assert.equal(calls.length,0);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM assets')).rows[0].n,0);
});

test('another attachment never silently joins an earlier draft or a pending topic',async t=>{
 const {post,turn,db,calls}=await session(t);
 const first=await turn(await post('open'),'整理为 AI App',{remote:false,inputs:[{text:'AI App | 排班演示台\n用途：整理旧班次。\n早班 17 人。'}]});
 const inputs=[{text:'AI App | 展具演示台\n用途：维护展具。\n蓝架 23 件。'}];
 const vague='帮我维护这个资产',create='请根据这份 PDF 创建一个 AI App 资产';
 for(const text of [vague,create]){
  assert.equal(freshAttachment(text),true);
  assert.equal(explicitCreation(text),text===create);
  const res=await turn(first,text,{inputs});
  assert.equal(res.event,'error');
  assert.match(res.error,/新建/);
  assert.doesNotMatch(JSON.stringify(res),/班次|蓝架/);
 }
 const kept=await post('state',{chatId:first.chatId});
 assert.deepEqual(kept.draft,first.draft);
 assert.equal(kept.proposalId,first.proposalId);
 const append='追加到当前预览，'+vague;
 assert.ok(!freshAttachment(append));
 const extra=await turn(kept,append,{inputs,remote:false});
 assert.equal(extra.sources.length,2);
 assert.match(extra.draft.values.body,/17.*23/s);
 assert.equal(calls.length,0);
 let s=await turn(await post('open'),'帮我创建一个 关于Orchid的资产');
 s=await turn(s,vague,{inputs});
 assert.doesNotMatch(JSON.stringify([s,calls]),/Orchid|班次/);
 assert.equal(s.draft.values.title,'展具演示台');
 assert.ok(s.draft.evidence.some(e=>e.field==='title'&&e.source===s.sources[0].id));
 assert.ok(!s.awaitingTopic&&!s.target);
 let uncertain=await turn(await post('open'),vague,{inputs:[{text:'展具数量\n蓝架有 23 件。'}]});
 assert.match(uncertain.message,/已读取.*1 页.*回复类型/);
 assert.ok(!uncertain.draft);
 const typed=await turn(uncertain,'AI App',{remote:false});
 assert.equal(typed.draft.type,'ai_app');
 assert.match(typed.draft.values.body,/23/);
 assert.equal((await db.query('SELECT count(*)::int AS n FROM assets')).rows[0].n,0);
});

test('a reply can adopt a plan but fall back locally for a failed draft, or adopt a verified draft alone',async t=>{
 const {post,turn,calls}=await session(t);
 const inputs=[{text:'库存整理台\n用途：核对库存。'}];
 const plan=await turn(await post('open'),'帮我维护这个资产，按分组展示',{inputs});
 assert.equal(plan.draft.type,'ai_app');
 assert.match((await turn(plan,'上一轮有没有调用模型')).message,/2 次请求.*采用 1 次.*规划.*失败.*1 次/);
 const draft=await turn(await post('open'),'整理为 AI App，采纳原文',{inputs});
 assert.equal(draft.draft.values.summary,'核对库存。');
 assert.match((await turn(draft,'上一轮有没有用大模型')).message,/2 次请求.*采用 1 次.*整理预览.*未采用 1 次/);
 assert.deepEqual(calls.map(c=>c.stage),['plan','draft','plan','draft']);
});

test('no completed turn means no evidence even when an older turn succeeded',async t=>{
 const {post,turn,calls}=await session(t);
 const first=await turn(await post('open'),'为什么要记录工作？');
 const failed=await turn(first,'不要读取附件',{inputs:[{text:'待处理的附件'}]});
 assert.equal(failed.event,'error');
 const answer=await turn(first,'上一轮用过模型吗');
 assert.match(answer.message,/无法确认/);
 assert.deepEqual(calls.map(c=>c.stage),['answer']);
});

test('acknowledging keeps an existing proposal intact but cannot expose a withdrawn source',async t=>{
 const {post,turn,db,auth,calls}=await session(t);
 const author=(await auth.actor(await auth.register('author@example.test','author','fixture','author'))).id;
 const id=await assetStore(db).create(author,'skill',contentFrom('skill',{title:'展厅核对',topic:'office',body:'每日核对展品数量。'}),'draft',true);
 const {items}=await post('references',{query:'展厅核对'});
 const inputs=[{assetId:id,version:items[0].version}];
 const card=await turn(await post('open'),'整理为 AI App',{inputs,remote:false});
 assert.ok(card.proposalId);
 const reply=await turn(card,'哦');
 assert.equal(reply.proposalId,card.proposalId);
 assert.deepEqual(reply.draft,card.draft);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[id]);
 const denied=await turn(reply,'嗯');
 assert.equal(denied.event,'error');
 assert.doesNotMatch(JSON.stringify(denied),/展厅|展品/);
 assert.equal(calls.length,0);
});
