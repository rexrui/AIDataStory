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
 for(const record of draft){
  assert.equal(record.requestId,draft[0].requestId);
  assert.ok(Number.isInteger(record.elapsedMs)&&record.elapsedMs>=0);
  if(record.event==='phase')assert.ok(record.summary);
 }
 assert.match(draft.at(-1).workSummary,/站内处理.*第 1 页.*尚未保存/);
 assert.doesNotMatch(draft.at(-1).workSummary,/排班|明细|内部过程/);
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
 assert.match(stopped.at(-1).workSummary,/回答.*停止.*重新发送/);
 assert.doesNotMatch(JSON.stringify(stopped),/再核对数据|内部过程/);
 assert.ok(aborted&&cancelled);
 assert.equal((await post('state',{chatId,seq:4,requestId})).statusCode,409);
 const state=(await post('state',{chatId})).json();
 assert.equal(state.seq,4);assert.ok(state.paused);assert.equal(state.draft,undefined);
 const restored=events(await turn(4,'返回原稿')).at(-1);
 assert.equal(restored.proposalId,draft.at(-1).proposalId);
 assert.deepEqual(restored.draft,draft.at(-1).draft);assert.deepEqual(restored.sources,draft.at(-1).sources);
 const earlyId=randomUUID(),early=turn(5,'怎么检查进展？',{requestId:earlyId}).then(events);
 const upstream=await started.promise;
 assert.equal((await post('state',{chatId,seq:5,requestId:earlyId})).statusCode,409);
 assert.equal((await post('state',{chatId,seq:5,requestId:randomUUID()})).statusCode,409);
 const concurrent=await turn(5,'怎么检查进展？',{requestId:earlyId});
 assert.equal(concurrent.statusCode,409);assert.equal(calls,3);
 assert.equal((await post('stop',{chatId,requestId:earlyId})).json().seq,5);
 assert.ok(upstream.aborted);
 release.resolve();
 const beforeFirst=await early;
 assert.deepEqual(trace(beforeFirst),['start','answer','error']);assert.equal(beforeFirst.at(-1).status,408);
 const afterStop=(await post('state',{chatId})).json();
 assert.equal(afterStop.seq,5);assert.deepEqual(afterStop.draft,restored.draft);assert.equal(calls,3);
 assert.doesNotMatch(JSON.stringify([beforeFirst,afterStop]),/迟到的回答/);
 assert.deepEqual((await db.query('SELECT (SELECT count(*)::int FROM assets) AS assets,(SELECT count(*)::int FROM asset_revisions) AS revisions')).rows,[{assets:0,revisions:0}]);
 // The browser or its proxy may repeat the POST when no headers arrived.
 slow=false;
 const repeat=await turn(5,'怎么检查进展？',{requestId:earlyId});
 t.diagnostic(JSON.stringify({afterStopRetry:repeat.statusCode,callsBefore:3,callsAfter:calls}));
 assert.equal(repeat.statusCode,409);assert.equal(calls,3);
 assert.equal((await turn(5,'另一问题？',{requestId})).statusCode,409);
 const prior=randomUUID();
 for(let i=0;i<2;i++)assert.equal((await post('stop',{chatId,requestId:prior})).json().seq,5);
 assert.equal((await post('state',{chatId,seq:5,requestId:prior})).statusCode,409);
 const late=await turn(5,'怎么验证新方案？',{requestId:prior});
 assert.equal(late.statusCode,409);assert.equal(calls,3);
 const fresh=events(await turn(5,'怎么验证新方案？'));
 assert.equal(fresh.at(-1).event,'done');assert.equal(fresh.at(-1).seq,6);assert.equal(calls,4);
 const separate=(await post('open')).json();
 const independent=events(await turn(0,'怎么验证新方案？',{chatId:separate.chatId,requestId:prior}));
 assert.equal(independent.at(-1).event,'done');assert.equal(calls,5);
 t.diagnostic(JSON.stringify({concurrent:concurrent.statusCode,late:late.statusCode,newTurn:trace(fresh),separateChat:trace(independent)}));
 t.diagnostic(JSON.stringify({search:trace(search),draft:trace(draft),answer:trace(answer),stopped:trace(stopped),beforeFirst:trace(beforeFirst),seq:afterStop.seq,aborted,cancelled}));
});

async function editorSession(t){
 const {assetStore}=await import('../dist/assets/store.js');
 const {contentFrom}=await import('../dist/assets/model.js');
 const db=await openDb({dataDir:'memory://'}),origin='https://editor.test',app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const store=assetStore(db),auth=identityStore(db),token=await auth.register('editor@example.test','editor','fixture','editor');
 const account=(await auth.actor(token)).id;
 const post=async(op,data={},status=200,session=token)=>{
  const r=await app.inject({url:'/workspace/assistant/studio/'+op,method:'POST',
   headers:{origin,cookie:'ads_session='+session},payload:op==='local'?{csrf:csrfFor(session),...data}:{protocol:3,csrf:csrfFor(session),account,...data}});
  const result=JSON.parse(r.body.trim().split('\n').at(-1));
  assert.equal(result.status&&result.event==='error'?result.status:r.statusCode,status,r.body.slice(-300));
  if(status!==200){
   assert.ok(!result.draft&&!result.groups&&!result.target&&!result.receipt&&!result.versionConflict&&!result.result);
  }else if('completed' in result){
   assert.equal(op,'state');
   assert.match(r.headers['cache-control'],/private, no-store/);
   assert.equal(result.completed,!!result.result);
  }else if(result.versionConflict){
   assert.equal(op,'state');
   assert.deepEqual(Object.keys(result).sort(),['chatId','proposalId','seq','versionConflict']);
   assert.match(r.headers['cache-control'],/private, no-store/);
  }else if(!['references','local','stop'].includes(op))assert.ok(Array.isArray(result.groups));
  return result;
 };
 const turn=(card,text,extra={})=>post('turn',{chatId:card.chatId,seq:card.seq,text,requestId:randomUUID(),...extra});
 const key=({chatId,seq,proposalId})=>({chatId,seq,proposalId});
 const save=card=>({...key(card),confirmed:true,requestId:randomUUID()});
 const snapshot=async()=>(await db.query("SELECT (SELECT count(*)::int FROM assets) AS assets,"+
  "(SELECT count(*)::int FROM asset_revisions) AS revisions,(SELECT count(*)::int FROM asset_events) AS events,"+
  "(SELECT count(*)::int FROM document_drafts) AS drafts,(SELECT count(*)::int FROM document_uploads) AS uploads,"+
  "(SELECT count(*)::int FROM assistant_requests WHERE op='save-draft') AS receipts")).rows[0];
 const read=async id=>(await db.query('SELECT a.version,a.published_revision_id,r.content FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id WHERE a.id=$1',[id])).rows[0];
 return {db,auth,store,contentFrom,account,post,turn,key,save,snapshot,read};
}

test('temporary editor keeps exact text in the proposal, confirms once, and never rebases unsaved edits',async t=>{
 const {auth,store,account,post,turn,key,save,snapshot,read}=await editorSession(t);
 const initial=await snapshot();
 const opened=await post('open'),{chatId}=opened;
 const first=await turn(opened,'整理成 AI App',{local:true,inputs:[{text:'管理台\n调度员核实每日明细，再分配任务。'},{withheldImage:true}]});
 assert.ok(first.proposalId);
 const visible=await post('state',{chatId});
 assert.deepEqual(key(visible),key(first));
 await post('state',key(first),409);
 const title='回访'.repeat(60),body='\n　首段，Ａ列。\r\n'+Array.from({length:80},(_,i)=>'  '+i+' 号\n'+'逐字保留空格及缩进。'.repeat(8)).join('\n\n')+'\n\t尾段  \n ';
 const values={title,body,summary:'待分配的任务',audience:'调度员',topic:'office'};
 for(const invalid of [{title:title+'超限'},{body:' '.repeat(40000)+'x'},{body:'前\0后'},{bodyHtml:'<p>文本</p>'}])
  await post('edit',{...key(first),values:invalid},400);
 const edit=await post('edit',{...key(first),values});
 assert.equal(edit.draft.values.body.length,body.length);
 for(const [k,v] of Object.entries(values))assert.equal(edit.draft.values[k],v);
 assert.equal(edit.saved,false);assert.equal(edit.bodyLocked,false);assert.ok(edit.draft.manual.includes('body'));
 assert.notEqual(first.proposalId,edit.proposalId);assert.equal(edit.seq,first.seq+1);
 assert.deepEqual(edit.sources,first.sources);assert.ok(edit.local);
 await post('edit',{...key(first),values:{body:'迟到'}},409);
 await post('save',save(first),409);
 await post('save',{...save(edit),confirmed:false},400);
 const rotated=await post('state',{chatId,restore:true});
 assert.notEqual(rotated.proposalId,edit.proposalId);assert.deepEqual(rotated.draft,edit.draft);
 await post('save',save(edit),409);
 const pause=await turn(rotated,'你好');
 assert.ok(pause.paused);assert.ok(!pause.draft);
 assert.equal(pause.parkedPreview.proposalId,rotated.proposalId);
 assert.deepEqual(pause.parkedPreview.sources,[]);
 assert.deepEqual(pause.parkedPreview.draft.values,{title:values.title});
 await post('save',save(pause.parkedPreview),409);
 const returned=await turn(pause,'返回原稿');
 assert.deepEqual(returned.draft,edit.draft);assert.deepEqual(returned.sources,first.sources);
 const review=await turn(returned,'保存吧');
 assert.ok(review.review&&!review.receipt);assert.deepEqual(review.draft,returned.draft);
 const before=await snapshot();
 assert.deepEqual(before,initial);
 const request=save(review);
 const [saved,concurrent]=await Promise.all([post('save',request),post('save',request)]);
 const retry=await post('save',request);
 assert.deepEqual(concurrent.receipt,saved.receipt);assert.deepEqual(retry.receipt,saved.receipt);
 assert.ok(saved.saved&&retry.saved);
 const id=saved.receipt.assetId,stored=await read(id);
 assert.equal(stored.version,1);assert.equal(stored.published_revision_id,null);
 for(const [k,v] of Object.entries(values))assert.equal(stored.content[k],v);
 const after=await snapshot();
 assert.deepEqual(after,{...initial,assets:1,revisions:1,receipts:1});
 t.diagnostic(JSON.stringify({before,after,bodyLength:body.length,exact:true}));
 const otherLogin=await auth.issue(account,'');
 await post('state',{chatId,restore:true},409,otherLogin);
 await post('save',request,409,otherLogin);
 assert.ok(await store.update(account,id,1,{...stored.content,summary:'工作版新用途'},'draft',false));
 await post('state',{chatId},409);
 await post('state',key(saved),409);
 await post('edit',{...key(saved),values:{summary:'旧用途'}},409);
 await post('save',request,409);
 const latest=await post('state',{chatId,restore:true});
 assert.equal(latest.target.id,id);assert.equal(latest.target.version,2);
 assert.ok(latest.saved);assert.equal(latest.draft.values.summary,'工作版新用途');assert.equal(latest.draft.values.body,body);
 assert.ok(!latest.canUndo&&!latest.canRevert&&latest.local);
 assert.notEqual(latest.proposalId,saved.proposalId);
 assert.deepEqual(latest.sources,first.sources);
 const unsaved=await post('edit',{...key(latest),values:{summary:'临时用途',audience:''}});
 assert.equal(unsaved.draft.values.body,body);assert.equal(unsaved.draft.values.audience,'');assert.equal(unsaved.saved,false);
 assert.ok(await store.update(account,id,2,{...stored.content,summary:'其他标签写入'},'draft',false));
 await post('state',{chatId,restore:true},409);
 await post('save',save(unsaved),409);
 assert.equal((await read(id)).content.summary,'其他标签写入');
 assert.deepEqual(await snapshot(),{...after,revisions:3});
});

test('temporary editor protects rich content, keeps the public revision and rechecks groups on receipt replay',async t=>{
 const {db,store,account,contentFrom,post,turn,key,save,snapshot,read}=await editorSession(t);
 const content={...contentFrom('ai_app',{title:'巡检班次 | Inspection',topic:'office',audience:'调度员',summary:'核对班次。登记出勤。',body:'保留段落'}),
  bodyHtml:'<p><strong>保留段落</strong></p>',
  attachment:{id:randomUUID(),name:'internal.txt',size:1,objectKey:'synthetic-key'}};
 const id=await store.create(account,'ai_app',content,'private',true);
 const other=await store.create(account,'skill',contentFrom('skill',{title:'排版指引',body:'另一个列表'}),'draft',false);
 const original=await read(id),initial=await snapshot();
 assert.ok(original.content.bodyHtml);
 const first=await turn(await post('open'),'查找巡检班次');
 const second=await turn(first,'查找排版指引');
 const card=await turn(second,'把第一个的简介改短，正文别动',{groupId:first.groupId});
 const {chatId}=card;
 assert.equal(card.target.id,id);assert.ok(card.bodyLocked&&!card.saved);assert.equal(card.files,1);
 assert.doesNotMatch(JSON.stringify(card),/bodyHtml|objectKey|synthetic-key|internal\.txt|<strong>|refs/);
 await post('edit',{...key(card),values:{body:''}},422);
 assert.deepEqual(await post('state',key(card)),await post('state',{chatId}));
 const paused=await turn(card,'你好');
 await post('state',{...key(card),seq:paused.seq},409);
 const resumed=await turn(paused,'返回原稿');
 const edit=await post('edit',{...key(resumed),values:{summary:'仅核对班次'}});
 assert.equal(edit.bodyLocked,true);assert.deepEqual(edit.groups,card.groups);
 assert.deepEqual(await snapshot(),initial);assert.deepEqual(await read(id),original);
 const request=save(edit),saved=await post('save',request);
 assert.ok(saved.saved&&saved.bodyLocked);assert.equal(saved.receipt.assetId,id);
 assert.deepEqual(saved.groups[0].matches,[{n:1,unavailable:true}]);
 assert.equal(saved.groups[1].matches[0].href,'/workspace/'+other);
 const applied=await read(id);
 assert.deepEqual(applied.content,{...original.content,summary:'仅核对班次'});
 assert.equal(applied.published_revision_id,original.published_revision_id);
 assert.deepEqual((await db.query('SELECT content FROM asset_revisions WHERE id=$1',[original.published_revision_id])).rows[0].content,original.content);
 const after=await snapshot();
 assert.deepEqual(after,{...initial,revisions:initial.revisions+1,receipts:1});
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[other]);
 const replay=await post('save',request);
 assert.deepEqual(replay.receipt,saved.receipt);assert.deepEqual(replay.groups[1].matches,[{n:1,unavailable:true}]);
 assert.ok(!JSON.stringify(replay).includes(other));assert.deepEqual(await snapshot(),after);
 await db.query("INSERT INTO document_drafts(owner_id,doc_id,base_version,kind,content,visibility) VALUES ($1,$2,2,'ai_app','{}','draft')",[account,id]);
 await post('state',{chatId,restore:true},409);await post('save',request,409);
 assert.deepEqual(await read(id),applied);
 t.diagnostic(JSON.stringify({initial,after,publicUnchanged:true,richUnchanged:true,replayed:replay.groups.map(g=>g.matches[0].unavailable)}));
});

test('a withdrawn reference blocks editor reopening, late edits, confirmation and receipt replay',async t=>{
 const {db,auth,store,contentFrom,post,turn,key,save,snapshot}=await editorSession(t);
 const author=(await auth.actor(await auth.register('author@example.test','author','fixture','author'))).id;
 const id=await store.create(author,'skill',contentFrom('skill',{title:'月度核对',topic:'office',body:'先统计台账，再核对当月明细。'}),'draft',true);
 const {items}=await post('references',{query:'月度核对'});
 const input={assetId:id,version:items[0].version};
 const preview=async title=>{
  const card=await turn(await post('open'),'整理为 AI App',{inputs:[input]});
  assert.equal(card.local,true);
  return post('edit',{...key(card),values:{title,body:'处理库存数字。'}});
 };
 const saved=await preview('库存管理台'),pending=await preview('另一应用'),request=save(saved);
 await post('save',request);
 const before=await snapshot();
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[id]);
 await post('state',{chatId:pending.chatId},404);
 await post('state',{chatId:saved.chatId,restore:true},404);
 await post('edit',{...key(pending),values:{body:'迟到'}},404);
 await post('save',save(pending),404);await post('save',request,404);
 assert.deepEqual(await snapshot(),before);
});

test('only an exact active proposal can compare a newer working version without rebasing or confirming it',async t=>{
 const {db,auth,store,account,contentFrom,post,turn,key,save,snapshot,read}=await editorSession(t);
 const {contentKeys}=await import('../dist/assets/model.js');
 const base=contentFrom('ai_app',{title:'排班台',summary:'初始用途',topic:'office',audience:'调度员',body:'原工作版正文'});
 const id=await store.create(account,'ai_app',base,'draft',false);
 const opened=await post('open'),{chatId}=opened;
 const proposed=await turn(opened,'标题改成排班复核台',{target:{id,version:1},remote:false});
 const manual={title:'本页标题',body:'  本页手改正文\n保留结尾  \n',audience:'本页受众'};
 const draft=await post('edit',{...key(proposed),values:manual});
 assert.equal(draft.draft.values.body,manual.body);
 const paused=await turn(draft,'你好');
 const resumed=await turn(paused,'返回原稿');
 const current=await post('state',{chatId,restore:true}),probe=key(current),oldConfirm=save(current);
 assert.notEqual(current.proposalId,resumed.proposalId);
 assert.deepEqual(current.draft,draft.draft);
 const newer={...base,title:'另一页标题',body:'\n另一页的正式正文\n  分行保留  \n',summary:'新版用途',audience:'新受众',
  attachment:{id:randomUUID(),name:'internal.txt',objectKey:'private-binding',size:1},refs:[randomUUID()]};
 assert.ok(await store.update(account,id,1,newer,'draft',false,false,false,[],true));
 const initial=await snapshot(),actual=await read(id);
 assert.equal(actual.version,2);assert.notEqual(actual.content.body,manual.body);
 const denied=async(data,status=409,session)=>{
  const result=await post('state',data,status,session);
  assert.doesNotMatch(JSON.stringify(result),/本页|另一页|新版用途|原工作版|private-binding/);
 };
 await denied({chatId});
 await denied({chatId,restore:true});
 await post('edit',{...probe,values:manual},409);
 t.diagnostic(JSON.stringify({ordinaryState:409,restore:409,edit:409,baseVersion:current.target.version,newVersion:actual.version}));
 const expected={...probe,versionConflict:{id,version:2,
  values:Object.fromEntries(contentKeys('ai_app').map(k=>[k,actual.content[k]]))}};
 const first=await post('state',probe);
 assert.deepEqual(first,expected);
 assert.doesNotMatch(JSON.stringify(first),/本页|原工作版|private-binding|internal\.txt|bodyHtml|refs/);
 assert.deepEqual(await post('state',probe),first);
 await post('save',oldConfirm,409);await post('save',oldConfirm,409);
 for(const bad of [{chatId,seq:probe.seq},{chatId,proposalId:probe.proposalId},{...probe,seq:probe.seq-1},
   {...probe,seq:String(probe.seq)},{...probe,proposalId:resumed.proposalId},{...probe,restore:true},
   {...probe,chatId:(await post('open')).chatId}])await denied(bad);
 await denied({...probe,target:{id,version:2}},400);
 await denied(probe,409,await auth.issue(account,''));
 const other=await auth.register('peer@example.test','peer','fixture','peer');
 await denied(probe,403,other);
 await denied({...probe,account:(await auth.actor(other)).id},409,other);
 assert.deepEqual(await snapshot(),initial);
 assert.deepEqual(await read(id),actual);
 const third={...newer,body:'再次保存的第三版'};
 assert.ok(await store.update(account,id,2,third,'draft',false,false,false,[],true));
 const refreshed=await post('state',probe);
 assert.equal(refreshed.versionConflict.version,3);assert.equal(refreshed.versionConflict.values.body,third.body);
 await denied({chatId});await post('save',oldConfirm,409);
 await db.query("INSERT INTO document_drafts(owner_id,doc_id,base_version,kind,content,visibility) VALUES ($1,$2,3,'ai_app','{}','draft')",[account,id]);
 await denied(probe);
 await db.query('DELETE FROM document_drafts WHERE owner_id=$1 AND doc_id=$2',[account,id]);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[id]);
 await denied(probe,404);
 await db.query('UPDATE assets SET hidden_at=NULL,deleted_at=now() WHERE id=$1',[id]);
 await denied(probe,404);
 assert.deepEqual(await snapshot(),{...initial,revisions:initial.revisions+1});
 t.diagnostic(JSON.stringify({normal:409,compared:[first.versionConflict.version,refreshed.versionConflict.version],
  distinctBodies:new Set([base.body,manual.body,first.versionConflict.values.body]).size,oldSave:409,initial,after:await snapshot()}));
});

test('source revision changes and withdrawal block an otherwise valid version comparison',async t=>{
 const {db,auth,store,contentFrom,account,post,turn,key,save,snapshot}=await editorSession(t);
 const author=(await auth.actor(await auth.register('other@example.test','other','fixture','other'))).id;
 const source=contentFrom('skill',{title:'校对依据',topic:'office',body:'按原始清单复核。'});
 const assetId=await store.create(author,'skill',source,'private',true);
 const {items}=await post('references',{query:'校对依据'});
 const base=contentFrom('ai_app',{title:'核对台',body:'核对初始数据。',topic:'office'});
 const id=await store.create(account,'ai_app',base,'draft',false);
 const proposal=await turn(await post('open'),'标题改成复核台',{target:{id,version:1},inputs:[{assetId,version:items[0].version}]});
 const draft=await post('edit',{...key(proposal),values:{body:'本页保留数据'}});
 assert.ok(draft.local&&draft.sources.some(s=>s.kind==='asset'));
 assert.ok(await store.update(account,id,1,{...base,body:'新版核对内容'},'draft',false));
 const exposed=await post('state',key(draft));
 assert.equal(exposed.versionConflict.values.body,'新版核对内容');
 assert.ok(await store.update(author,assetId,1,{...source,body:'来源换版'},'private',true));
 const before=await snapshot();
 for(const status of [409,404]){
  if(status===404)await db.query('UPDATE assets SET published_revision_id=NULL WHERE id=$1',[assetId]);
  const failure=await post('state',key(draft),status);
  assert.doesNotMatch(JSON.stringify(failure),/保留数据|新版核对内容|校对依据|来源换版/);
  await post('save',save(draft),status);
 }
 assert.deepEqual(await snapshot(),before);
 t.diagnostic(JSON.stringify({versionChanged:409,permissionLost:404,unchanged:before}));
});

test('material questions preserve both uploads for local conversion and a title-only edit without saving',async t=>{
 const {db,account,post,turn,snapshot}=await editorSession(t);
 const previous=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(()=>{if(previous===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=previous;});
 const wire=t.mock.method(globalThis,'fetch',async()=>Response.json({output:[]}));
 const initial=await snapshot(),{revision}=await choose(db,account,true);
 const inputs=['# 巡查工作台\n用途：核对巡查记录。\n已登记 320 台，16 台待复核，复核率 5%。','分母为已登记台数，排除注销设备。']
  .map((data,index)=>({filename:index?'notes.txt':'inspection.md',data:Buffer.from(data).toString('base64')}));
 const begin=await post('open');
 const first=await turn(begin,'先说说复核率怎么算，别保存。',{inputs,remote:false});
 assert.ok(first.localResult&&!first.local&&!first.draft&&!first.proposalId);
 assert.match(first.message,/16 ÷ 320 = 5%/);
 assert.match(first.message,/材料 2 第 1 页 · 分母为已登记台数/);
 assert.equal(first.sources.length,2);
 const retry=await turn(first,'',{regenerate:true,remote:false});
 assert.equal(retry.message,first.message);
 assert.deepEqual(retry.sources,first.sources);
 await post('local',{chatId:first.chatId});
 const draft=await turn(retry,'转成 ai_app',{type:'ai_app',remote:false});
 assert.ok(draft.proposalId&&draft.local&&draft.draft.values.body);
 assert.equal(draft.draft.type,'ai_app');
 const edited=await turn(draft,'只把名称换成设备复核台',{remote:true,revision});
 assert.deepEqual(edited.draft.values,{...draft.draft.values,title:'设备复核台'});
 assert.deepEqual(edited.sources,first.sources);
 assert.equal(edited.local,true);
 const other=await post('open');
 const refused=await post('turn',{chatId:other.chatId,seq:other.seq,requestId:randomUUID(),inputs,
  text:'不要读取附件，复核率怎么算？',remote:true,revision},400);
 assert.match(refused.error,/未读取材料/);
 const local=await turn(other,'复核率怎么算，不能外发。',{inputs,remote:true,revision});
 assert.ok(local.local&&local.localResult&&!local.draft);
 assert.match(local.message,/16 ÷ 320 = 5%/);
 assert.equal(wire.mock.callCount(),0);
 assert.deepEqual(await snapshot(),initial);
});

test('authorized material questions plan before answering, while independent questions stay direct on retry',async t=>{
 const {db,account,post,turn,snapshot}=await editorSession(t);
 const previous=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(()=>{if(previous===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=previous;});
 const packets=[];
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  const packet=JSON.parse(JSON.parse(init.body).input[1].content);
  packets.push(packet);
  // Even an incorrect suggestion to create an asset cannot override a question.
  const text=packet.stage==='plan'?JSON.stringify({action:'create',type:'skill'}):'已按问题回答。';
  return Response.json({output:[{content:[{type:'output_text',text}]}]});
 });
 const before=await snapshot(),{revision}=await choose(db,account,true);
 const permit={remote:true,revision};
 const inputs=[{text:'收件 50 份，合格 40 份，合格率 80%。'},{text:'分母为收件份数。'}];
 let current=await post('open');
 for(const [text,extra,stages] of [
  ['先讲讲合格率怎么算，别保存。',{inputs},['plan','answer']],
  ['',{regenerate:true},['plan','answer']],
  ['怎么写一份提纲？',{},['answer']],
  ['',{regenerate:true},['answer']]
 ]){
  packets.length=0;
  current=await turn(current,text,{...permit,...extra});
  assert.deepEqual(packets.map(p=>p.stage),stages);
  assert.ok(!current.local&&!current.localResult&&!current.proposalId&&!current.draft);
  assert.equal(current.sources.length,2);
  if(stages.length===2){
   for(const p of packets)assert.deepEqual(p.pages.map(page=>page.source),['S1','S2']);
  }else assert.doesNotMatch(JSON.stringify(packets),/收件|合格率/);
 }
 assert.deepEqual(await snapshot(),before);
});

test('only fixed local replies keep their wording after an attachment preview',async t=>{
 const {post,turn}=await editorSession(t);
 let state=await post('open');
 state=await turn(state,'帮我快速维护这个资产',{inputs:[{text:'AI App | 清点面板\n核对库存和货架编号。\n不可重放的附件内容。'}]});
 assert.ok(state.proposalId);
 const replies=[];
 for(const text of ['你好','谢谢','你是谁']){
  state=await turn(state,text);
  replies.push(state.message);
 }
 const {turns}=await post('state',{chatId:state.chatId,restore:true});
 assert.match(turns[0].assistant,/仅保留摘要/);
 assert.deepEqual(turns.slice(1).map(t=>t.assistant),replies);
 assert.doesNotMatch(JSON.stringify(turns),/不可重放的附件内容/);
});

test('mixed turns restore the actual originating groups and preview; retries keep one bookmark',async t=>{
 const {post,turn,snapshot,store,contentFrom,account,db}=await editorSession(t);
 const add=(title,summary='简介')=>store.create(account,'skill',contentFrom('skill',{title,summary,body:'不要重放原文。',topic:'office'}),'draft',false);
 await add('PPT 排版');await add('营销报价表');
 const slideId=await add('操作说明','PPT 排版'),adId=await add('操作说明','营销报价');
 const initial=await snapshot();
 const wire=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected call');});
 const list=[];
 let card=await post('open');
 async function send(text,extra={}){
  card=await turn(card,text,extra);
  if(!extra.regenerate)list.push(card.turnId);
  assert.ok(card.workSummary&&card.elapsedMs>=0);
  return card;
 }
 await send('你好');
 const slides=await send('帮我查询PPT资产'),ads=await send('帮我查询营销相关资产');
 await send('你好');
 await send('你是谁');
 assert.equal(slides.matches[1].title,ads.matches[1].title);
 assert.equal(slides.matches[1].href,'/workspace/'+slideId);
 assert.equal(ads.matches[1].href,'/workspace/'+adId);
 const draft=await send('帮我快速维护这个资产',{inputs:[{text:'AI App | 清点面板\n核对库存和货架编号。\n不可重放的附件内容。'}]});
 assert.equal(draft.draft.values.title,'清点面板');
 assert.match(draft.workSummary,/第 1 页标明 AI App.*名称取自第 1 页.*尚未保存/);
 const again=await send('',{regenerate:true});
 assert.equal(again.turnId,draft.turnId);assert.notEqual(again.requestId,draft.requestId);
 await send('第二个怎么用',{groupId:slides.groupId});
 assert.equal((await send('营销那组第二个呢')).groupId,ads.groupId);
 assert.equal((await send('比较最早那组的前两个')).groupId,slides.groupId);
 assert.equal((await send('我自己的呢')).scope,'我的');
 assert.match((await send('周报开头怎么写')).message,/无法使用模型/);
 await send('返回原稿');
 const restore=()=>post('state',{chatId:card.chatId,restore:true});
 const a=await restore();
 assert.deepEqual(a.turns.map(t=>t.id),list);assert.equal(new Set(list).size,12);
 assert.deepEqual(a.turns.slice(1,3).map(t=>t.groupId),[slides.groupId,ads.groupId]);
 assert.equal(a.turns[5].proposalId,a.proposalId);
 assert.equal(a.turns.filter(t=>t.proposalId).length,1);
 assert.doesNotMatch(JSON.stringify(a.turns),/不可重放的附件|不要重放原文|工作版编号/);
 card=a;
 for(const group of [slides,ads]){
  for(const phrase of ['第2个','第二个','第 2 条']){
   const answer=await send(phrase+'怎么用？',{groupId:group.groupId});
   assert.equal(answer.groupId,group.groupId);
   assert.match(answer.message,/已选第 2 项/);
   assert.equal(answer.matches[0].href,group.matches[1].href);
   assert.ok(answer.matches[0].excerpt);
   assert.ok(!answer.draft);
  }
 }
 const unrelated=await send('怎么写一段自我介绍？');
 assert.ok(!unrelated.groupId&&!unrelated.matches);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[slides.matches[1].href.split('/').at(-1)]);
 const b=await restore();
 assert.deepEqual(b.groups[0].matches[1],{n:2,unavailable:true});
 const refused=await turn(b,'第二个怎么用？',{groupId:slides.groupId});
 assert.match(refused.message,/不可用/);
 assert.deepEqual(refused.matches[0],{n:2,unavailable:true});
 assert.match(b.turns[6].assistant,/变更/);
 assert.equal(b.turns[2].user,'帮我查询营销相关资产');
 assert.equal(wire.mock.callCount(),0);
 assert.deepEqual(await snapshot(),initial);
});

test('authorized everyday rewrites use only the preceding conversation, with no planner call',async t=>{
 const {post,turn,account,db}=await editorSession(t);
 const prior=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='synthetic';
 t.after(()=>{if(prior===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=prior;});
 const {revision}=await choose(db,account,true);
 const calls=[];
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  calls.push(JSON.parse(JSON.parse(init.body).input[1].content));
  return Response.json({output:[{content:[{type:'output_text',text:'本周完成排查。'}]}]});
 });
 let card=await post('open');
 for(const text of ['你好','你是谁','周报开头怎么写','换个轻松的说法','能把上句说得口语一点吗？']){
  card=await turn(card,text,{remote:true,revision});
  assert.ok(!card.proposalId);
 }
 assert.deepEqual(calls.map(c=>c.stage),['answer','answer','answer']);
 assert.deepEqual(calls.map(c=>c.history.length),[0,1,1]);
 assert.equal(calls[2].history[0].user,'换个轻松的说法');
 assert.ok(calls.every(c=>!c.pages.length&&!c.previous));
 const again=await turn(card,'重新生成',{remote:true,revision,regenerate:true});
 assert.equal(again.turnId,card.turnId);
 assert.deepEqual(calls[3].history,calls[2].history);
 assert.match(again.workSummary,/上一轮问答.*授权模型/);
 const restored=await post('state',{chatId:card.chatId,restore:true});
 assert.equal(restored.turns.length,5);
});

test('explicit inline capture preserves the supplied body after chat, without processing disallowed inputs or saving',async t=>{
 const {turn,post,snapshot,db,account}=await editorSession(t);
 const key=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(()=>{if(key===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=key;});
 const {revision}=await choose(db,account,true);
 const before=await snapshot();
 const wire=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected call');});
 for(const [prefix,type] of [['帮我记录一个 Prompt：','prompt'],['整理成 Prompt：','prompt'],['新建一个 Skill:','skill'],['请录入工具\n','tool'],['禁止外发，创建一个 AI App：','ai_app'],
  ['帮我快速录入一个 AI App 资产：','ai_app'],['只在站内处理，帮我记下一份提示词：','prompt'],['仅站内，请快速录入智能体资产：','agent']]){
  const body='请列出 4 项检查，另附 2 个例子。';
  const first=await turn(await post('open'),'你好');
  const result=await turn(first,prefix+body,{remote:true,revision});
  if(prefix.includes('站内')||prefix.includes('禁止外发'))assert.equal(result.local,true);
  assert.equal(result.draft.type,type);
  assert.equal(result.draft.values.body,body);
  assert.equal(result.draft.values.title,'列出 4 项检查');
  assert.ok(result.proposalId&&!result.saved&&!result.target);
  assert.deepEqual(result.draft.evidence,[]);
  const again=await turn(result,'',{regenerate:true,remote:true,revision});
  assert.equal(again.turnId,result.turnId);assert.equal(again.draft.values.body,body);
  const restored=await post('state',{chatId:again.chatId,restore:true});
  assert.equal(restored.turns.at(-1).user,prefix+body);
  assert.equal(restored.draft.values.body,body);
 }
 for(const text of ['如何写一个 Prompt：概括重点？','别保存，我只是想问如何写一个 Prompt？','更新之前的 Prompt：表达更简洁','帮我修改之前那个应用：格式改为表格']){
  const reply=await turn(await post('open'),text);
  assert.ok(!reply.draft&&!reply.proposalId);
 }
 const masked=await turn(await post('open'),'记录一个 Prompt：按地址 https://synthetic.invalid/hidden 复核。');
 assert.doesNotMatch(JSON.stringify(masked),/synthetic\.invalid/);
 const fresh=await post('open');
 await post('turn',{chatId:fresh.chatId,seq:0,requestId:randomUUID(),text:'不要读取附件。记录一个 Prompt：概括重点。',inputs:[{text:'不应读到'}]},400);
 assert.deepEqual(await snapshot(),before);
 assert.equal(wire.mock.callCount(),0);
});

test('turn receipt recovers a truncated first terminal frame only for its original session and sequence',async t=>{
 const {db,auth,post,turn,account,snapshot}=await editorSession(t);
 const {readEvents}=await import('../../web/chat-studio.mjs');
 const key=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(()=>{if(key===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=key;});
 const {revision}=await choose(db,account,true);
 const before=await snapshot();
 let broken=false;
 const wire=t.mock.method(globalThis,'fetch',async()=>{
  const delta='data: '+JSON.stringify({type:'response.output_text.delta',delta:'先看资料，再核对。'})+'\n\n';
  return new Response(delta+(broken?'':'data: {"type":"response.completed"}\n\n'),{headers:{'Content-Type':'text/event-stream'}});
 });
 const open=await post('open');
 const id={chatId:open.chatId,seq:0,requestId:randomUUID()};
 const original={...id,revision,remote:true};
 await post('state',{...original,revision:randomUUID()},403);
 for(let i=0;i<2;i++)assert.deepEqual(await post('state',original),{completed:false,notReceived:true});
 assert.equal(wire.mock.callCount(),0);
 const request={...original,text:'请问材料写了什么？',inputs:[{text:'本期需要复查。'}]};
 const done=await post('turn',request);
 await post('turn',request,409);
 const frame=JSON.stringify(done);
 await assert.rejects(readEvents(new Response(frame.slice(0,24)),()=>{}),/中断/);
 assert.deepEqual(await readEvents(new Response(frame),()=>{}),done);
 assert.equal(wire.mock.callCount(),1);
 for(let i=0;i<2;i++)assert.deepEqual(await post('state',id),{completed:true,result:done});
 const again=await auth.issue(account,'');
 await post('state',id,409,again);
 const peer=await auth.register('visitor@example.test','visitor','fixture','visitor');
 await post('state',id,403,peer);
 const separate=await post('open');
 // A different, authorized chat has no record of this ID and receives no result.
 assert.deepEqual(await post('state',{...id,chatId:separate.chatId}),{completed:false,notReceived:true});
 for(const mismatch of [{seq:1},{requestId:randomUUID()},{restore:true},{proposalId:randomUUID()}]){
  await post('state',{...id,...mismatch},409);
 }
 await post('state',{chatId:id.chatId,requestId:id.requestId},409);
 assert.equal(wire.mock.callCount(),1);
 const next=await turn(done,'',{regenerate:true,revision,remote:true});
 assert.equal(next.turnId,done.turnId);
 assert.notEqual(next.requestId,id.requestId);
 await post('state',id,409);
 const newer={chatId:id.chatId,seq:done.seq,requestId:next.requestId};
 assert.deepEqual((await post('state',newer)).result,next);
 assert.equal(wire.mock.callCount(),2);
 await post('stop',{chatId:id.chatId,requestId:next.requestId});
 await post('state',newer,409);
 broken=true;
 const attempt={chatId:separate.chatId,seq:0,requestId:randomUUID()};
 const payload={text:'如何写周报？',revision,remote:true};
 await post('turn',{...attempt,...payload},502);
 assert.deepEqual(await post('state',attempt),{completed:false});
 assert.equal(wire.mock.callCount(),3);
 broken=false;
 const requestId=randomUUID();
 const fresh=await post('turn',{...attempt,...payload,requestId});
 assert.equal(fresh.seq,1);
 assert.equal(wire.mock.callCount(),4);
 await post('state',attempt,409);
 await choose(db,account,false);
 await post('state',{...attempt,requestId},403);
 await post('state',{...original,seq:next.seq,requestId:randomUUID()},403);
 await post('state',{...original,seq:next.seq+1,requestId:randomUUID()},409);
 assert.equal(wire.mock.callCount(),4);
 assert.deepEqual(await snapshot(),before);
 t.diagnostic(JSON.stringify({partial:24,recovered:done.message===next.message,stale:409,withdrawn:403,upstream:wire.mock.callCount(),before,after:await snapshot()}));
});

test('turn receipt revalidates source grants, result slots and workspace versions before exposing text',async t=>{
 const {db,account,auth,post,turn,store,contentFrom,snapshot}=await editorSession(t);
 const owner=(await auth.actor(await auth.register('origin@example.test','origin','fixture','origin'))).id;
 const data=contentFrom('skill',{title:'汇总仪表',topic:'office',summary:'重复姓名对照',body:'仅限原版本的正文。'});
 const source=await store.create(owner,'skill',data,'draft',true);
 const target=await store.create(account,'skill',data,'draft',false);
 const items=(await post('references',{query:'汇总仪表'})).items;
 const reference=items.find(item=>item.id===source);
 const checks=[];
 for(const [text,extra] of [
  ['整理为 AI App',{inputs:[{assetId:source,version:reference.version}]}],
  ['查找汇总仪表',{}],
  ['只把名称改成新版仪表',{target:{id:target,version:1}}]
 ]){
  const opened=await post('open');
  const done=await turn(opened,text,extra);
  const query={chatId:opened.chatId,seq:0,requestId:done.requestId};
  assert.deepEqual((await post('state',query)).result,done);
  checks.push(query);
 }
 assert.ok(await store.update(account,target,1,{...data,title:'新版本'},'draft',false,false,false,[],true));
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[source]);
 const before=await snapshot();
 for(const [i,query] of checks.entries()){
  const denied=await post('state',query,i===0?404:409);
  assert.doesNotMatch(JSON.stringify(denied),/汇总仪表|原版本|新版仪表|重复姓名/);
  if(i!==1)await post('state',{...query,seq:1,requestId:randomUUID()},i===0?404:409);
 }
 assert.deepEqual(await snapshot(),before);
});

test('a new inline capture never inherits a selected target, pending choice, draft or previous sources',async t=>{
 const {db,store,account,contentFrom,post,turn,snapshot,key}=await editorSession(t);
 const prior=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(()=>{if(prior===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=prior;});
 const {revision}=await choose(db,account,true);
 const wire=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected call');});
 const text='帮我快速录入一个 Prompt：列出两个改进点。';
 async function blocked(card){
  const before=await post('state',{chatId:card.chatId});
  const result=await post('turn',{chatId:card.chatId,seq:card.seq,requestId:randomUUID(),text,remote:true,revision},400);
  assert.match(result.error,/新建对话/);
  assert.doesNotMatch(JSON.stringify(result),/原稿资料|旧标题|列出两个改进点/);
  assert.deepEqual(await post('state',{chatId:card.chatId}),before);
 }
 for(const type of ['prompt','ai_app']){
  const id=await store.create(account,type,contentFrom(type,{title:'旧标题',body:'原稿资料',summary:'原有任务'}),'draft',false);
  const before=await snapshot();
  const current=await turn(await post('open'),'用途改成检查交接记录',{target:{id,version:1}});
  assert.ok(current.proposalId&&current.target.id===id);
  await blocked(current);
  const manual=await post('edit',{...key(current),values:{summary:'手改仍可继续'}});
  assert.equal(manual.draft.values.summary,'手改仍可继续');
  assert.deepEqual(await snapshot(),before);
 }
 const before=await snapshot();
 const pending=await turn(await post('open'),'更新之前的 Prompt');
 assert.ok(pending.selectTarget);
 await blocked(pending);
 const reading=await turn(await post('open'),'请解释这份材料',{inputs:[{text:'原稿资料'}]});
 assert.equal(reading.sources.length,1);
 await blocked(reading);
 const fresh=await turn(await post('open'),text);
 await blocked(fresh);
 const retry=await turn(fresh,'',{regenerate:true,remote:true,revision});
 assert.equal(retry.turnId,fresh.turnId);
 assert.equal(retry.draft.values.body,'列出两个改进点。');
 assert.equal(wire.mock.callCount(),0);
 assert.deepEqual(await snapshot(),before);
});

test('an unreadable file names its original input slot and blocks the entire batch until manual resubmission',async t=>{
 const {post,turn,snapshot,db,account}=await editorSession(t);
 const prior=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(()=>{if(prior===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=prior;});
 const {revision}=await choose(db,account,true);
 const wire=t.mock.method(globalThis,'fetch',async()=>{throw Error('unexpected call');});
 const before=await snapshot();
 const good={filename:'fixture.md',data:Buffer.from('名称：预约助手\n用途：整理场地预约。').toString('base64')};
 const bad={filename:'private-name.pdf',data:Buffer.from('%PDF-broken').toString('base64')};
 const text='整理为 AI App';
 for(const inputs of [[good,bad],[bad,good]]){
  const open=await post('open');
  const failed=await post('turn',{chatId:open.chatId,seq:open.seq,requestId:randomUUID(),text,inputs,remote:true,revision},400);
  assert.equal(failed.error,'第 '+(inputs.indexOf(bad)+1)+' 份材料无法读取，请移除或替换后重新发送。');
  assert.doesNotMatch(JSON.stringify(failed),/private-name|fixture|预约助手/);
  const state=await post('state',{chatId:open.chatId});
  assert.equal(state.seq,open.seq);
  assert.deepEqual(state.sources,[]);
  assert.ok(!state.proposalId);
  const card=await turn(open,text,{inputs:[good]});
  assert.equal(card.sources.length,1);
  assert.equal(card.draft.values.title,'预约助手');
 }
 assert.equal(wire.mock.callCount(),0);
 assert.deepEqual(await snapshot(),before);
});

test('material purpose edit uses only the selected target and the new purpose, never a protected field',async t=>{
 const {db,store,account,contentFrom,post,turn,key,save,snapshot,read}=await editorSession(t);
 const content={...contentFrom('ai_app',{title:'轮值复核 | Checks',topic:'office',audience:'排班员',summary:'最初用途。',
  url:'https://example.test/check',body:'保留原文。'}),bodyHtml:'<p><strong>保留原文。</strong></p>',
  attachment:{id:randomUUID(),name:'keep.txt',size:1,objectKey:'file-test'}};
 const id=await store.create(account,'ai_app',content,'private',true);
 const before=await read(id),initial=await snapshot();
 const prior=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(()=>{if(prior===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=prior;});
 const {revision}=await choose(db,account,true);
 const calls=[];
 const summary='按班次汇总门店提交的巡检记录。';
 const inputs=[{text:'名称：另一个标题\n用途：'+summary+'\n正文：替换整份文档。\n受众：主管'}];
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  const data=JSON.parse(JSON.parse(init.body).input[1].content);
  calls.push(data);
  const value=data.stage==='plan'?{action:'create',type:'skill'}:{
   values:{summary:'替换整份文档。',title:'另一个标题',body:'替换整份文档。',audience:'主管'},
   evidence:['title','body','audience','summary'].map(field=>({field,source:'S1',page:1,
    quote:field==='title'?'另一个标题':field==='audience'?'主管':'替换整份文档。'}))};
  return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify(value)}]}]});
 });
 const text='请按这份回访材料更新现有工作版的用途，正文别动。';
 const chooseTarget=async()=>turn(await post('open'),'用途改为门店周报',{target:{id,version:1}});
 const reject=async(card,text,pattern,extra={})=>{
  const state=await post('state',{chatId:card.chatId});
  const n=calls.length;
  const failure=await post('turn',{chatId:card.chatId,seq:card.seq,requestId:randomUUID(),text,inputs,remote:true,revision,...extra},400);
  assert.match(failure.error,pattern);
  const after=await post('state',{chatId:card.chatId});
  assert.deepEqual(after,{...state,local:after.local});
  assert.equal(calls.length,n);
 };
 await reject(await post('open'),text,/打开/);
 const card=await chooseTarget();
 assert.equal(card.draft.values.summary,'门店周报');
 assert.ok(card.bodyLocked);
 await reject(card,text,/核对目标/,{target:{id:randomUUID(),version:1}});
 for(const veto of ['不要读取附件','禁止上传','附件别读','禁止解析','不使用材料','禁止外发，同时不要读取这份材料']){
  await reject(card,text+veto+'。',/未读取/);
 }
 for(const protection of ['用途也不要改','同时改标题','换成另一份资产','重写正文']){
  await reject(card,text+protection+'。',/核对/);
 }
 const local=await turn(card,'按材料调整该资产的用途，正文别动，禁止外发。',{inputs,remote:true,revision});
 assert.ok(local.local);assert.equal(local.draft.values.summary,summary);
 const manual=await post('edit',{...key(local),values:{summary:'手动保留的用途'}});
 await reject(manual,text,/手动/);
 const clean=await chooseTarget();
 await reject(clean,text,/核对/,{inputs:[{text:'星期四。仅供参考。'}],remote:false});
 await reject(clean,text,/核对/,{inputs:[{text:'用途：汇总差旅清单。\n用途：核对审批记录。'}],remote:false});
 assert.equal(calls.length,0);
 const original=await post('edit',{...key(clean),values:{title:'核对台 | Review',audience:'轮值负责人'}});
 const updated=await turn(original,text,{inputs,remote:true,revision});
 assert.deepEqual(calls.map(c=>c.stage),['plan','draft']);
 assert.doesNotMatch(JSON.stringify(calls),/核对台|轮值负责人|保留原文|门店周报/);
 assert.equal(updated.target.id,id);
 assert.deepEqual(updated.draft.values,{...original.draft.values,summary});
 assert.deepEqual(updated.draft.manual,original.draft.manual);
 assert.notEqual(updated.proposalId,original.proposalId);
 assert.equal(updated.draft.evidence.length,1);
 assert.equal(updated.draft.evidence[0].source,updated.sources[0].id);
 assert.equal(updated.draft.evidence[0].field,'summary');
 assert.ok(updated.draft.evidence[0].quote.includes(summary));
 assert.match(updated.workSummary,/用途依据第 1 页/);
 const again=await turn(updated,'',{regenerate:true});
 assert.deepEqual(again.draft,updated.draft);
 assert.equal(again.turnId,updated.turnId);
 assert.deepEqual(await snapshot(),initial);
 assert.deepEqual(await read(id),before);
 await post('save',save(original),409);
 await post('save',save(local),409);
 const concurrent=await chooseTarget();
 const saved=await post('save',save(again));
 assert.equal(saved.receipt.assetId,id);
 const latest=await read(id);
 assert.deepEqual(latest.content,{...before.content,...original.draft.values,summary});
 assert.equal(latest.published_revision_id,before.published_revision_id);
 assert.equal(latest.version,before.version+1);
 assert.deepEqual(await snapshot(),{...initial,revisions:initial.revisions+1,receipts:initial.receipts+1});
 t.diagnostic(JSON.stringify({initial,after:await snapshot(),unchangedPublic:latest.published_revision_id===before.published_revision_id,
  phases:calls.map(c=>c.stage),onlyPurposeChanged:true}));
 const count=calls.length;
 await post('turn',{chatId:concurrent.chatId,seq:concurrent.seq,text,inputs,remote:true,revision,requestId:randomUUID()},409);
 assert.equal(calls.length,count);
});

test('material purpose edit handles reversed clauses, direct wording and retained manual text',async t=>{
 const {store,account,contentFrom,post,turn,key,snapshot}=await editorSession(t);
 const id=await store.create(account,'ai_app',contentFrom('ai_app',{title:'值班表',body:'原稿'}),'draft',false);
 const initial=await snapshot();
 const text='请按这份回访材料更新现有工作版的用途，正文别动。';
 const summary='汇总班次和调休时段。';
 const inputs=[{text:'用途：'+summary+'\n正文：另一篇。'}];
 const body='  ① 保留。\n\n  第二段！\n';
 const chooseTarget=async()=>{
  const draft=await turn(await post('open'),'用途改为门店周报',{target:{id,version:1}});
  return post('edit',{...key(draft),values:{body}});
 };
 for(const instruction of [text,'按这份材料更新现有工作版的用途，正文别动','正文别动，按附件修改已有资产的简介','正文保持不变；完善工作版摘要','按材料调整该资产的用途，正文别动']){
  const current=await chooseTarget();
  const result=await turn(current,instruction,{inputs});
  assert.deepEqual(result.draft.values,{...current.draft.values,summary});
  assert.equal(result.target.id,id);assert.equal(result.saved,false);
 }
 const current=await chooseTarget();
 const direct=await turn(current,'用途改为汇总门店信息，正文别动',{inputs});
 assert.deepEqual(direct.draft.values,{...current.draft.values,summary:'汇总门店信息'});
 assert.equal(direct.draft.values.body,body);
 assert.deepEqual(await snapshot(),initial);
});

test('quantity evidence, local conversion and a single literal rename preserve the original attachment and other fields',async t=>{
 const {post,turn,snapshot,key}=await editorSession(t);
 const initial=await snapshot(),wire=t.mock.method(globalThis,'fetch',async()=>Response.json({output:[]}));
 const inputs=[{filename:'stock.txt',data:Buffer.from('AI App | 物料登记簿\n用途：清点灯具。\n白灯 17 台。').toString('base64')}];
 const answer=await turn(await post('open'),'白灯有多少台？先别保存。',{inputs,remote:false});
 assert.match(answer.message,/材料 1 第 1 页 · 白灯 17 台/);
 assert.ok(!answer.draft&&!answer.proposalId);
 await post('local',{chatId:answer.chatId});
 const draft=await turn(answer,'转成 ai_app',{type:'ai_app',remote:false});
 assert.equal(draft.draft.type,'ai_app');
 const original=await post('edit',{...key(draft),values:{body:'  ①　明细，含 17 台。\n\n'}});
 const edited=await turn(original,'只改名称为照明清点',{remote:false});
 assert.notEqual(edited.proposalId,original.proposalId);
 assert.deepEqual(edited.draft.values,{...original.draft.values,title:'照明清点'});
 assert.deepEqual(edited.sources,answer.sources);
 assert.deepEqual(edited.draft.evidence,original.draft.evidence.filter(e=>e.field!=='title'));
 assert.equal(edited.saved,false);
 const other=await turn(edited,'仅修改标题为照明工具');
 assert.equal(other.draft.type,'ai_app');
 assert.deepEqual(other.draft.values,{...edited.draft.values,title:'照明工具'});
 for(const text of ['不要改名称为新记录','只改名称为未确认吗？']){
  await post('turn',{chatId:other.chatId,seq:other.seq,text,requestId:randomUUID()},400);
 }
 const state=await post('state',{chatId:other.chatId});
 assert.deepEqual(state.draft,other.draft);
 assert.equal(wire.mock.callCount(),0);
 assert.deepEqual(await snapshot(),initial);
});

test('literal purpose follows only an offered working version and never a different or revoked target',async t=>{
 const {db,store,account,contentFrom,post,turn,snapshot,read}=await editorSession(t);
 const create=title=>store.create(account,'ai_app',contentFrom('ai_app',{title,summary:'原用途',body:'保留书目正文。'}),'draft',false);
 const a=await create('期刊台'),b=await create('期刊台副本');
 const initial=await snapshot(),old=await read(a),wire=t.mock.method(globalThis,'fetch',async()=>Response.json({output:[]}));
 const opened=await post('open');
 const ask='更新我名下的期刊台，只改用途为统计新刊';
 const select='更新所选工作版';
 const reject=(c,id,status=409,version=1,text=select)=>post('turn',{chatId:c.chatId,seq:c.seq,text,target:{id,version},requestId:randomUUID()},status);
 const negative='更新我名下的期刊台，不要改用途为统计新刊';
 await post('turn',{chatId:opened.chatId,seq:opened.seq,text:negative,requestId:randomUUID()},400);
 const found=await turn(opened,ask);
 assert.equal(found.fixedTargets,true);
 assert.deepEqual(found.targets.map(t=>t.id),[a]);
 assert.ok(!found.proposalId);
 await reject(found,b);
 await reject(found,a,409,2);
 await reject(found,a,409,1,'修改其他工作版');
 const card=await turn(found,select,{target:{id:a,version:1}});
 assert.equal(card.target.id,a);
 assert.deepEqual(card.draft.values,{summary:'统计新刊'});
 assert.equal(card.fixedTargets,undefined);
 assert.ok(card.proposalId&&!card.saved);
 assert.deepEqual(await read(a),old);
 const next=await turn(await post('open'),ask);
 const empty=await turn(next,'更新我名下的图书台，只改用途为年度借阅');
 assert.equal(empty.fixedTargets,true);
 assert.equal(empty.targets.length,0);
 assert.doesNotMatch(empty.message,/选择新建/);
 await reject(empty,a);
 const changed=await turn(empty,'更新我名下的期刊台副本，只改用途为季度新刊');
 await reject(changed,a);
 const second=await turn(changed,select,{target:{id:b,version:1}});
 assert.equal(second.target.id,b);
 assert.deepEqual(second.draft.values,{summary:'季度新刊'});
 assert.deepEqual(await snapshot(),initial);
 const revoked=await turn(await post('open'),ask);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[a]);
 await reject(revoked,a,404);
 assert.equal(wire.mock.callCount(),0);
 assert.deepEqual(await snapshot(),initial);
});
