import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {csrfFor} from '../dist/identity/security.js';
import {choose} from '../dist/assets/chat-consent.js';

test('studio HTTP isolates context, local veto and confirmed working revisions',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://studio.test';
 let app=createApp(db,{origin});
 const oldKey=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(async()=>{if(oldKey===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=oldKey;await app.close();await db.close();});
 const calls=[];
 let model=false;
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  const {input}=JSON.parse(init.body);
  if(Array.isArray(input[0].content)){
   calls.push({stage:'vision'});
   return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify({text:'库存数量',unit:'件',range:'本周'})}]}]});
  }
  calls.push(JSON.parse(input[1].content));
  if(model){
   const stage=calls.at(-1).stage;
   const text=stage==='answer'?'已核对。':JSON.stringify(stage==='plan'?{action:'edit',type:'ai_app'}:{values:{},evidence:[]});
   return Response.json({output:[{content:[{type:'output_text',text}]}]});
  }
  return Response.json({output:[]});
 });
 const store=identityStore(db),token=await store.register('studio@example.test','studio','fixture','studio');
 const {id:account}=await store.actor(token),csrf=csrfFor(token),{revision}=await choose(db,account,true);
 const post=(op,data={})=>app.inject({url:'/workspace/assistant/studio/'+op,method:'POST',
  headers:{origin,cookie:'ads_session='+token},payload:op==='local'?{csrf,...data}:{protocol:3,csrf,account,...data}});
 const request=async(op,data)=>{
  const r=await post(op,data);
  assert.equal(r.statusCode,200,r.body);
  if(op!=='turn')return r.json();
  const last=JSON.parse(r.body.trim().split('\n').at(-1));
  assert.equal(last.event,'done',r.body);
  return last;
 };
 const {chatId}=await request('open');
 const turn=(seq,text,extra)=>request('turn',{chatId,seq,text,requestId:randomUUID(),remote:true,revision,...extra});
 const key=({seq,proposalId})=>({chatId,seq,proposalId});
 const first=await turn(0,'提炼 Skill',{inputs:[{text:'库存管理台。核实库存。计算补货数量。生成补货报告。'}]});
 assert.equal(first.draft.type,'skill');
 calls.length=0;
 const card=await turn(first.seq,'不对，我要沉淀为AI App资产');
 assert.equal(card.draft.type,'ai_app');
 assert.equal(card.local,false);
 assert.ok(calls.length);
 assert.equal(card.sources[0].id,first.sources[0].id);
 assert.equal((await post('edit',{...key(first),values:{title:'过期'}})).statusCode,409);
 assert.equal((await db.query('SELECT id FROM assets')).rows.length,0);
 calls.length=0;
 const local=await turn(card.seq,'不要外发，精简内容');
 assert.equal(local.local,true);
 const retry=await turn(local.seq,'',{regenerate:true});
 assert.equal(calls.length,0);
 const edited=await request('edit',{...key(retry),values:{title:'补货清单',summary:retry.draft.values.summary??''}});
 assert.equal(edited.draft.values.title,'补货清单');
 assert.deepEqual(edited.draft.manual,['title']);
 assert.ok(!edited.draft.evidence.some(e=>e.field==='title'));
 const save={...key(edited),confirmed:true,requestId:randomUUID()};
 const [saved,concurrent]=await Promise.all([request('save',save),request('save',save)]);
 assert.deepEqual(saved.receipt,concurrent.receipt);
 assert.equal((await post('save',{...save,acceptDuplicate:false})).statusCode,409);
 assert.deepEqual((await request('save',save)).receipt,saved.receipt);
 assert.equal((await db.query('SELECT id FROM assets')).rows.length,1);
 const patch=await request('edit',{...key(saved),values:{title:'补货清单第二版'}});
 const updated=await request('save',{...key(patch),confirmed:true,requestId:randomUUID()});
 assert.equal(updated.receipt.version,2);
 const reversal={...key(updated),confirmed:true,requestId:randomUUID()};
 const [undo,again]=await Promise.all([request('undo',reversal),request('undo',reversal)]);
 assert.deepEqual(undo.receipt,again.receipt);
 assert.equal(undo.draft.values.title,'补货清单');
 assert.equal(undo.receipt.version,3);
 await app.close();app=createApp(db,{origin});
 assert.equal((await post('save',save)).statusCode,409);
 assert.equal((await db.query('SELECT id FROM assets')).rows.length,1);
 const {assetStore}=await import('../dist/assets/store.js');
 const {contentFrom}=await import('../dist/assets/model.js');
 const original=contentFrom('ai_app',{title:'周排班 | Weekly Schedule',summary:'排班记录',topic:'office',audience:'排班员',body:'1. 排班管理\n保留原文，确认时间：10:30。'});
 const id=await assetStore(db).create(account,'ai_app',original,'private',true,randomUUID(),[],true);
 const read=async()=>(await db.query(`SELECT a.version,a.published_revision_id,r.content,p.content AS published
  FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id
  JOIN asset_revisions p ON p.id=a.published_revision_id WHERE a.id=$1`,[id])).rows[0];
 const base=await read();
 for(const veto of ['禁止外发。','']){
  calls.length=0;
  const {chatId}=await request('open');
  const data=Buffer.from('01 应用概况\n周排班\f02 排班管理\n编制值班表。\f03 效果复盘\n按班组整理出勤情况。生成周报。').toString('base64');
  const locate=await turn(0,'帮我更新之前那个 App，只补上效果复盘，其他不动。'+veto,{chatId,inputs:[{filename:'guide.txt',data}]});
  assert.equal(locate.targets.find(t=>t.id===id).version,1);
  assert.equal(locate.proposalId,undefined);
  assert.equal(calls.length,0);
  const preview=await turn(locate.seq,'更新所选工作版',{chatId,target:{id,version:1}});
  assert.equal(preview.local,!!veto);
  assert.equal(calls.length===0,!!veto);
  assert.deepEqual(Object.keys(preview.draft.values),['body']);
  const body=preview.draft.values.body;
  assert.ok(body.startsWith(base.content.body));
  assert.match(body.slice(base.content.body.length),/效果复盘/);
  assert.deepEqual(await read(),base);
  if(!veto){
   const result=await request('save',{...key(preview),chatId,confirmed:true,requestId:randomUUID()});
   assert.equal(result.receipt.assetId,id);
   assert.deepEqual(await read(),{...base,version:2,content:{...base.content,body}});
   assert.equal((await db.query('SELECT id FROM assets')).rows.length,2);
  }
 }
 await app.close();app=createApp(db,{origin});
 model=true;
 const opened=await request('open');
 const scope={chatId:opened.chatId};
 const initial=await turn(0,'生成 AI App',{...scope,inputs:[{text:'排班台。核实门店安排。'}]});
 const values={body:'模拟成员甲。核实门店。',audience:'联系人：'};
 let current=await request('edit',{...key(initial),...scope,values});
 for(const [text,stage] of [['精简标题','draft'],['','draft'],['简单解释这份材料的用途','answer'],['','answer']]){
  calls.length=0;
  current=await turn(current.seq,text,{...scope,regenerate:!text});
  assert.deepEqual(calls.map(c=>c.stage),['plan',stage]);
  for(const packet of calls){
   assert.doesNotMatch(JSON.stringify(packet),/模拟成员甲/);
   assert.match(packet.previous.values.body,/核实门店/);
  }
  assert.equal(current.draft.values.body,values.body);
 }
 model=false;
 await app.close();app=createApp(db,{origin});
 const picture={filename:'chart.png',data:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAGHRFWHRDb21tZW50AHByaXZhdGUtbWV0YWRhdGFvg3uxAAAAEUlEQVR4nGPgUbJg4BKR+w8ABEYBorV/NcUAAAAASUVORK5CYII='};
 for(const phrase of ['停止外发','禁用外部模型','关掉外发','关闭远程处理','停止发送给模型','不要外发','不对，我要沉淀为AI App资产']){
  const {chatId}=await request('open');
  let seq=0;
  const inputs=[picture,{text:'库存管理台。检查库存数量。'}];
  const blocked=!phrase.startsWith('不对');
  for(const change of [{text:phrase+'，生成 AI App',inputs},{regenerate:true},{text:'精简第一条'},{text:'生成 AI App',inputs}]){
   calls.length=0;
   const result=await turn(seq,'',{chatId,local:false,imageAllowed:true,...change});
   assert.equal(result.local,blocked,phrase);
   if(blocked)assert.deepEqual(calls,[],phrase);
   else{
    assert.equal(calls.some(c=>c.stage==='vision'),!!change.inputs);
    assert.ok(calls.some(c=>c.stage==='plan'));
   }
   seq=result.seq;
  }
 }
});

test('studio transport keeps UTF-8 deltas in order and rejects truncated responses',async()=>{
 const {readEvents}=await import('../../web/chat-studio.mjs');
 const chunks=[];
 const bytes=new TextEncoder().encode('{"event":"delta","text":"一"}\n{"event":"delta","text":"二"}\n{"event":"done","seq":1}\n');
 const stream=new ReadableStream({start(controller){
  for(const b of bytes)controller.enqueue(Uint8Array.of(b));
  controller.close();
 }});
 const done=await readEvents(new Response(stream),e=>chunks.push(e.text));
 assert.deepEqual(chunks,['一','二']);
 assert.equal(done.seq,1);
 await assert.rejects(readEvents(new Response('{"event":"start"}\n'),()=>{}),/中断/);
});

test('role predicates survive redaction while personnel values stay hidden',async()=>{
 const {mask}=await import('../dist/assets/extract-review.js');
 for(const text of ['运营人员可以收窄范围。','是否触达由运营人员审核。'])assert.equal(mask(text),text);
 for(const text of ['人员：模拟甲','人员模拟乙','运营人员：模拟丙'])assert.doesNotMatch(mask(text),/模拟/);
});

test('role lists do not relabel the next business sentence as a person',async()=>{
 const {Redactions}=await import('../dist/assets/extract-review.js');
 const mask=new Redactions();
 const summary='运营专员核对门店报表并复盘活动效果。';
 mask.learnFields({summary,audience:'主管、运营人员',body:summary+'再核对数量。'});
 assert.equal(mask.clean(summary),summary);
 mask.learnFields({summary:'联系人：',body:'示例甲。'});
 assert.doesNotMatch(mask.clean('示例甲'),/示例甲/);
});

test('model projections learn unsanitized labels in document order, not JSON insertion order',async()=>{
 const {learnDraft}=await import('../dist/assets/studio-protocol.js');
 const {Redactions}=await import('../dist/assets/extract-review.js');
 for(const [type,first,second] of [['ai_app','audience','body'],['skill','summary','body'],['prompt','summary','body'],['tool','permissions','dependencies'],['agent','audience','workflow']]){
  for(const label of ['联系人：','运营人员：','密码：']){
   const mask=new Redactions();
   const values={[second]:'模拟成员甲。核实门店。',[first]:label};
   learnDraft(mask,type,values);
   assert.equal(mask.clean(values[second]),'【已遮蔽】。核实门店。');
   assert.equal(values[second],'模拟成员甲。核实门店。');
  }
 }
});
