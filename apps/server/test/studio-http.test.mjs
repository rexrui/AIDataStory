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

test('studio integrates additions from untouched proposals through retries and private saves',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://studio.test',app=createApp(db,{origin});
 const oldKey=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(async()=>{if(oldKey===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=oldKey;await app.close();await db.close();});
 const store=identityStore(db),token=await store.register('test@example.test','editor','fixture','editor');
 const {id:account}=await store.actor(token),csrf=csrfFor(token),{revision}=await choose(db,account,true);
 const calls=[],figure='库存曲线向上';
 let complete=false;
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  const {input}=JSON.parse(init.body);
  const vision=Array.isArray(input[0].content),payload=vision?{stage:'vision'}:JSON.parse(input[1].content);
  calls.push(payload.stage);
  assert.ok(!Object.hasOwn(payload,'addedSourceIds'));
  if(!complete)return Response.json({output:[]});
  if(payload.pages?.some(p=>p.text.includes('回店率'))){
   const quote=payload.pages.find(p=>p.text.includes('回店率')).text;
   const result=payload.stage==='plan'?{action:'create',type:'ai_app'}:
    {values:{summary:quote},evidence:[{field:'summary',source:'S2',page:1,quote}]};
   return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify(result)}]}]});
  }
  const chart=payload.pages?.some(p=>p.source==='S3');
  const quote=chart?figure:'库存核对台';
  const value=vision?{text:figure,unit:'件',range:'本周'}:payload.stage==='plan'?{action:'create',type:'ai_app'}:
   {values:{summary:quote},evidence:[{field:'summary',source:chart?'S3':'S1',page:1,quote}]};
  return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 });
 const post=async(op,data={})=>{
  const r=await app.inject({url:'/workspace/assistant/studio/'+op,method:'POST',
   headers:{origin,cookie:'ads_session='+token},payload:{protocol:3,csrf,account,...data}});
  assert.equal(r.statusCode,200,r.body);
  if(op!=='turn')return r.json();
  const result=JSON.parse(r.body.trim().split('\n').at(-1));
  assert.equal(result.event,'done',r.body);
  return result;
 };
 const textFile=s=>({filename:'notes.txt',data:Buffer.from(s).toString('base64')});
 const original=textFile('排班台\n用途:规划周值班\n适用人群:值班主管\n自动生成排班计划。');
 const extra=textFile('复核台\n用途:核实入库清单\n适用人群:复核员\n逐件核实已入库凭证。');
 const schedule='交付安排\n每周二 16 点发布简报。\n下一次复核在 9 月 18 日。';
 const picture={filename:'trend.png',data:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAGHRFWHRDb21tZW50AHByaXZhdGUtbWV0YWRhdGFvg3uxAAAAEUlEQVR4nGPgUbJg4BKR+w8ABEYBorV/NcUAAAAASUVORK5CYII='};
 const hold=await post('open');
 calls.length=0;
 const withheld=await post('turn',{chatId:hold.chatId,seq:0,text:'别识别图表',inputs:[picture],requestId:randomUUID(),remote:true,revision,imageAllowed:true});
 assert.equal(withheld.sources[0].count,0);
 assert.doesNotMatch(withheld.message,/勾选/);
 for(const limited of [false,true]){
  const {chatId}=await post('open');
  const data={chatId,text:limited?'请识别图表，但禁止外发':'请识别图表',remote:true,revision};
  calls.length=0;
  const result=await post('turn',{...data,seq:0,inputs:[{withheldImage:true}],requestId:randomUUID()});
  assert.equal(result.message,limited?'图片未发送。可以直接输入图中文字。':'本次未授权识图，图片未发送。可以直接输入图中文字，或在发送时勾选本次图片识别。');
  assert.deepEqual(result.suggestions,[]);
  assert.equal(result.local,limited);
  const again=await post('turn',{...data,seq:result.seq,regenerate:true,requestId:randomUUID()});
  assert.equal(again.message,result.message);
  assert.deepEqual(calls,[]);
 }
 const unread=await post('turn',{chatId:(await post('open')).chatId,seq:0,text:'请识别图表',inputs:[picture],requestId:randomUUID(),remote:true,revision,imageAllowed:true});
 assert.match(unread.message,/未能可靠识别/);
 assert.deepEqual(calls,['vision']);
 calls.length=0;
 assert.ok(!calls.includes('vision'));
 for(const mode of ['empty','full','local']){
  complete=mode==='full';
  const {chatId}=await post('open');
  calls.length=0;
  const turn=(seq,text,more={})=>post('turn',{chatId,seq,text,requestId:randomUUID(),remote:true,revision,...more});
  const initial=await turn(0,'请识别图表',{inputs:[{withheldImage:true}],local:mode==='local'});
  const first=await turn(initial.seq,'图中文字：本期回店率8%，上期6%。请据此整理一个 AI App。');
  const retry=await turn(first.seq,'重新生成',{regenerate:true});
  for(const result of [first,retry]){
   assert.equal(result.local,mode==='local');
   assert.equal(result.draft.type,'ai_app');
   assert.match(result.draft.values.body,/本期回店率8%.*上期6%/);
   assert.ok(!result.draft.values.title&&!result.draft.values.url&&!result.draft.values.audience);
   assert.equal(result.sources.length,2);
   assert.equal(result.sources[1].name,'用户输入');
   assert.ok(result.draft.evidence.length&&result.draft.evidence.every(e=>e.source===result.sources[1].id));
  }
  assert.ok(!calls.includes('vision'));
  if(mode==='local')assert.deepEqual(calls,[]);
  if(complete)assert.deepEqual(calls,['plan','draft','plan','draft']);
 }
 for(const scenario of ['calendar','append','chart','manual']){
  complete=scenario==='chart';
  const {chatId}=await post('open');
  const turn=(seq,text,more={})=>post('turn',{chatId,seq,text,requestId:randomUUID(),remote:true,revision,...more});
  const seed=complete?[{text:'库存核对台\n用途:核查仓库货物\n适用人群:审核员\n核对每一批库存。'},{withheldImage:true}]:
   scenario==='calendar'?[textFile('简报台\n用途:整理简报\n适用人群:值班主管\n算例\n总计 125 件。\n上期为 20%。\n\n'+schedule)]:[original];
  calls.length=0;
  let first=await turn(0,complete||scenario==='calendar'?'整理为 AI App':'不是 Skill，改成 AI App',{inputs:seed});
  assert.ok(!calls.includes('vision'));
  if(complete){
   assert.match(first.message,/未读取图片/);
   assert.doesNotMatch(JSON.stringify(first.suggestions),/清晰截图/);
   assert.match(first.draft.values.body,/库存/);
  }
  assert.ok(!first.draft.manual?.length);
  if(scenario==='manual'){
   first=await post('edit',{chatId,seq:first.seq,proposalId:first.proposalId,values:{body:'人工确认的正文。'}});
  }
  if(scenario==='calendar')assert.ok(first.draft.values.body.includes('\n\n'+schedule));
  const second=complete?await turn(first.seq,'整理为 AI App',{inputs:[picture],imageAllowed:true}):
   scenario==='calendar'?await turn(first.seq,'仅删掉算例'):await turn(first.seq,'追加这份附件，重新生成全部字段',{inputs:[extra]});
  assert.equal(calls.filter(s=>s==='vision').length,complete?1:0);
  if(scenario==='manual'){
   assert.equal(second.draft.values.body,'人工确认的正文。');
   assert.ok(!second.draft.evidence.some(e=>e.field==='body'));
   continue;
  }
  calls.length=0;
  const again=await turn(second.seq,'',{regenerate:true,imageAllowed:true});
  assert.ok(!calls.includes('vision'));
  for(const card of [second,again]){
   const {values,evidence}=card.draft;
   assert.deepEqual(card.sources.slice(0,first.sources.length),first.sources);
   assert.equal(new Set(evidence.map(e=>JSON.stringify(e))).size,evidence.length);
   if(scenario==='calendar'){
    assert.ok(values.body.includes(schedule));assert.doesNotMatch(values.body,/算例|125 件|20%/);
   }else{
    const addition=complete?figure:'逐件核实已入库凭证';
    if(!complete)assert.match(values.body,/自动生成排班计划/);
    const citation=evidence.find(e=>e.source===card.sources.at(-1).id&&e.page===1&&e.quote.includes(complete?figure:'入库'));
    assert.ok(citation,JSON.stringify(card.draft));
    assert.equal(values[citation.field].split(addition).length,2);
   }
  }
  const save={chatId,seq:again.seq,proposalId:again.proposalId,confirmed:true,requestId:randomUUID()};
  const {receipt}=await post('save',save);
  assert.deepEqual((await post('save',save)).receipt,receipt);
  const [row]=(await db.query('SELECT a.version,a.published_revision_id,r.content FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id WHERE a.id=$1',[receipt.assetId])).rows;
  assert.equal(row.version,1);assert.equal(row.published_revision_id,null);
  for(const [k,v] of Object.entries(again.draft.values))assert.equal(row.content[k],v);
 }
});

test('stop consumes click activation before abort can restore submit on the shared button',async()=>{
 const {stopActivation}=await import('../../web/chat-studio.mjs');
 const button=new EventTarget();
 button.type='button';
 let stops=0;
 button.addEventListener('click',stopActivation(()=>{
  stops++;
  button.type='submit';
 }));
 const runDefault=button.dispatchEvent(new Event('click',{cancelable:true}));
 assert.equal(stops,1);
 assert.equal(button.type,'submit');
 assert.equal(runDefault,false);
});

test('anonymous inspections keep business facts but not labelled codes in transport, citations or saved revisions',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://studio.test',app=createApp(db,{origin});
 const old=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(async()=>{if(old===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=old;await app.close();await db.close();});
 const store=identityStore(db),token=await store.register('check@example.test','check','fixture','check');
 const {id:account}=await store.actor(token),csrf=csrfFor(token),{revision}=await choose(db,account,true);
 const post=async(op,data={})=>{
  const r=await app.inject({url:'/workspace/assistant/studio/'+op,method:'POST',
   headers:{origin,cookie:'ads_session='+token},payload:{protocol:3,csrf,account,...data}});
  if(op==='save'&&r.statusCode===409&&r.json().duplicate&&!data.acceptDuplicate){
   return post('save',{...data,requestId:randomUUID(),acceptDuplicate:true});
  }
  assert.equal(r.statusCode,200,r.body);
  return op==='turn'?JSON.parse(r.body.trim().split('\n').at(-1)):r.json();
 };
 const wire=[];
 let complete=false;
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  wire.push(init.body);
  if(!complete)return Response.json({output:[]});
  const payload=JSON.parse(init.body).input;
  const stage=JSON.parse(payload[1].content).stage;
  const quote='每月检查密封件';
  const value=stage==='plan'?{action:'create',type:'ai_app'}:
   {values:{summary:quote},evidence:[{field:'summary',source:'S1',page:1,quote}]};
  return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 });
 for(const mode of ['full','fallback','local']){
  complete=mode==='full';wire.length=0;
  const code='Demo-'+randomUUID().slice(0,8);
  const text='巡检台'+mode+'\n客户名称：示例机电厂。\n核对码：'+code+'\n设备编号 P-17，9 月 18 日。\n轴承温度 62℃，入口压力 0.34MPa。\n每月检查密封件，每季度换油。';
  const {chatId}=await post('open');
  const card=await post('turn',{chatId,seq:0,text:'去掉客户名称，保留设备维护业务信息并摘要，整理为 AI App',
   requestId:randomUUID(),inputs:[{filename:'inspection.txt',data:Buffer.from(text).toString('base64')}],remote:mode!=='local',revision});
  assert.equal(card.event,'done');
  assert.equal(wire.length,complete?2:mode==='local'?0:1);
  assert.ok(card.draft.evidence.length);
  const result=await post('save',{chatId,seq:card.seq,proposalId:card.proposalId,requestId:randomUUID(),confirmed:true});
  const [row]=(await db.query('SELECT a.published_revision_id,r.content FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id WHERE a.id=$1',[result.receipt.assetId])).rows;
  assert.equal(row.published_revision_id,null);
  for(const value of [...wire,card,result,row]){
   const json=JSON.stringify(value);
   assert.ok(!json.includes(code)&&!json.includes('示例机电厂'));
   for(const fact of ['P-17','9 月 18 日','62','0.34MPa','每季度'])assert.ok(json.includes(fact),fact);
  }
 }
});

test('studio NDJSON reports actual stages and stops an in-flight answer without a late commit',{timeout:15000},async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://stream.test',app=createApp(db,{origin});
 const key=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(async()=>{
  if(key===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=key;
  await app.close();await db.close();
 });
 const auth=identityStore(db),token=await auth.register('stream@example.test','stream','fixture','stream');
 const {id:account}=await auth.actor(token),{revision}=await choose(db,account,true);
 const post=(op,data={})=>app.inject({url:'/workspace/assistant/studio/'+op,method:'POST',
  headers:{origin,cookie:'ads_session='+token},payload:{protocol:3,csrf:csrfFor(token),account,...data}});
 const events=r=>r.body.trim().split('\n').map(line=>JSON.parse(line));
 const trace=list=>list.map(e=>e.stage??e.event);
 let slow=false,aborted=false,cancelled=false,calls=0;
 const waiting=Promise.withResolvers(),started=Promise.withResolvers(),release=Promise.withResolvers();
 const packet=(type,delta)=>new TextEncoder().encode('data: '+JSON.stringify({type,delta})+'\n\n');
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  calls++;
  init.signal.addEventListener('abort',()=>{aborted=true;});
  if(calls===3){
   started.resolve(init.signal);
   await release.promise;
   return Response.json({output:[{content:[{type:'output_text',text:'迟到的回答。'}]}]});
  }
  const frames=[packet('response.reasoning.delta','内部过程'),packet('response.output_text.delta','先检查假设。'),
   packet('response.output_text.delta','再核对数据。'),packet('response.completed')];
  return new Response(new ReadableStream({
   pull(controller){
    if(slow&&frames.length===2){waiting.resolve();return;}
    controller.enqueue(frames.shift());
   },
   cancel(){if(slow)cancelled=true;}
  },{highWaterMark:0}),{headers:{'Content-Type':'text/event-stream'}});
 });
 const {chatId}=(await post('open')).json();
 const turn=(seq,text,extra={})=>post('turn',{seq,text,chatId,requestId:randomUUID(),revision,remote:true,...extra});
 const search=events(await turn(0,'查找排班资产'));
 assert.deepEqual(trace(search),['start','search','verify','done']);
 const hello=events(await turn(1,'你好呀'));
 assert.deepEqual(trace(hello),['start','done']);
 const draft=events(await turn(2,'整理为 AI App',{remote:false,inputs:[{text:'排班台\n排班员核对排班明细。'},{withheldImage:true}]}));
 assert.deepEqual(trace(draft),['start','read','read','plan','draft','verify','done']);
 assert.equal(draft[2].readable,1);assert.equal(draft[2].unreadable,1);
 assert.doesNotMatch(JSON.stringify(draft.slice(0,-1)),/排班|明细|内部过程/);
 assert.equal(calls,0);
 const answer=events(await turn(3,'怎么判断一个假设是否合理？'));
 assert.deepEqual(trace(answer),['start','answer','delta','delta','done']);
 assert.equal(answer.filter(e=>e.event==='delta').map(e=>e.text).join(''),answer.at(-1).message);
 assert.doesNotMatch(JSON.stringify(answer),/内部过程/);
 slow=true;
 const requestId=randomUUID(),pending=turn(4,'怎么核对数据？',{requestId}).then(events);
 await waiting.promise;
 assert.equal((await post('stop',{chatId,requestId})).json().seq,4);
 const stopped=await pending;
 assert.deepEqual(trace(stopped),['start','answer','delta','error']);
 assert.equal(stopped.at(-1).status,408);
 assert.doesNotMatch(JSON.stringify(stopped),/再核对数据|内部过程/);
 assert.ok(aborted&&cancelled);
 const state=(await post('state',{chatId})).json();
 assert.equal(state.seq,4);assert.ok(state.paused);assert.equal(state.draft,undefined);
 const restored=events(await turn(4,'返回原稿')).at(-1);
 assert.equal(restored.proposalId,draft.at(-1).proposalId);
 assert.deepEqual(restored.draft,draft.at(-1).draft);assert.deepEqual(restored.sources,draft.at(-1).sources);
 const earlyId=randomUUID(),early=turn(5,'怎么检查进展？',{requestId:earlyId}).then(events);
 const upstream=await started.promise;
 assert.equal((await post('stop',{chatId,requestId:earlyId})).json().seq,5);
 assert.ok(upstream.aborted);
 release.resolve();
 const beforeFirst=await early;
 assert.deepEqual(trace(beforeFirst),['start','answer','error']);assert.equal(beforeFirst.at(-1).status,408);
 const afterStop=(await post('state',{chatId})).json();
 assert.equal(afterStop.seq,5);assert.deepEqual(afterStop.draft,restored.draft);assert.equal(calls,3);
 assert.doesNotMatch(JSON.stringify([beforeFirst,afterStop]),/迟到的回答/);
 assert.deepEqual((await db.query('SELECT (SELECT count(*)::int FROM assets) AS assets,(SELECT count(*)::int FROM asset_revisions) AS revisions')).rows,[{assets:0,revisions:0}]);
 t.diagnostic(JSON.stringify({search:trace(search),draft:trace(draft),answer:trace(answer),stopped:trace(stopped),beforeFirst:trace(beforeFirst),seq:afterStop.seq,aborted,cancelled}));
});
