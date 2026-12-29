import test from 'node:test';
import assert from 'node:assert/strict';
import {previewTop} from '../../web/chat-timeline.mjs';
import {checkTurnResponse,readEvents,workLabel,attachmentQuestion,followsSelection,blocksSubmission,quickEntry} from '../../web/chat-studio.mjs';

test('a complete final event can end at EOF, a partial one cannot complete a turn',async()=>{
 const partial='{"event":"delta","text":"已读"}\r\n';
 const messages=[];
 const read=tail=>readEvents(new Response(partial+tail),e=>messages.push(e.text));
 assert.equal((await read('{"event":"done","message":"完成"}')).message,'完成');
 await assert.rejects(read('{"event":"done","message":"截'),/中断/);
 await assert.rejects(read('{"event":"error","status":400,"error":"材料不可读"}'),{status:400,message:'材料不可读'});
 assert.deepEqual(messages,['已读','已读','已读']);
});

test('completed and restored work uses the same measured elapsed time',()=>{
 assert.equal(workLabel({workSummary:'核对两份材料',elapsedMs:12900}),'查看处理依据 · 服务用时 12 秒');
 assert.equal(workLabel({workSummary:'已读取',elapsedMs:720}),'查看处理依据');
 assert.equal(workLabel({}),'查看处理过程');
});

test('a question can decline saving without granting any reading or remote exception',()=>{
 for(const q of ['七日回店率怎么算？先别保存','先说说回店率怎么算，别保存。','不用读取附件，回店率怎么算？先别保存']){
  assert.equal(attachmentQuestion(q),!q.startsWith('不用'));
  for(const veto of ['不读取附件','禁止外发','仅本地','别上传','不要解析','停止使用附件','禁止保存并提炼'])
   assert.equal(attachmentQuestion(veto+'，'+q),false);
 }
 assert.equal(attachmentQuestion('先别保存'),false);
});

test('a retyped ordinal stays scoped to the selected group, but unrelated text does not',()=>{
 for(const line of ['第2个怎么用','第二个怎么用','第 2 条的用途','把第2个的简介改成简版'])
  assert.equal(followsSelection(line,'第2个'),true,line);
 for(const line of ['你好','帮我查询营销资产','第二个环节是什么','第2页','第二个步骤','比较最早那组的前两个'])
  assert.equal(followsSelection(line,'第2个'),false,line);
});

test('quick entry needs an explicit new item and a body',()=>{
 for(const q of ['帮我快速录入一个 AI App 资产：保留 0。','只在站内处理，帮我记下一份提示词：保留 12、34。','帮我记录一个 Prompt：请用三句话总结本周任务，缺少数据先提问。','整理成 Prompt：正文','创建一个 Skill: 检查材料','录入 AI App\n逐项检查'])
  assert.ok(quickEntry(q),q);
 for(const q of ['怎么记录一个 Prompt：给个例子','修改已有 Prompt：正文','先别保存','记录 Prompt：'])
  assert.ok(!quickEntry(q),q);
});

test('local processing never overrides an explicit upload veto',()=>{
 for(const q of ['不要提交','只在站内，禁止上传','请勿上 传材料','录入 Prompt：仅本机处理','never upload'])
  assert.ok(blocksSubmission(q),q);
 for(const q of ['只在站内处理，帮我记下一份提示词：保留 0。','先别保存','不要外发'])
  assert.ok(!blocksSubmission(q),q);
});

test('turn preview clears visible results or falls back when no band fits',()=>{
 const bounds={top:50,bottom:600};
 const group=(top,bottom)=>({top,bottom,height:bottom-top});
 assert.equal(previewTop(bounds,[group(130,350)],141,38),84);
 assert.equal(previewTop(bounds,[group(130,350)],300,38),358);
 assert.equal(previewTop(bounds,[group(10,200),group(254,700)],220,38),208);
 assert.equal(previewTop(bounds,[group(10,200),group(253,700)],220,38),undefined);
 assert.equal(previewTop(bounds,[group(0,35),group(660,710)],215,38),215);
});

test('proxy rejection is distinct from a lost response or malformed UTF-8',async()=>{
 for(const status of [413,429,408,502,503,504]){
  const response=new Response('<html>proxy</html>',{status});
  assert.throws(()=>checkTurnResponse(response),e=>!e.message.includes('proxy')&&
   e.status===([413,429].includes(status)?status:undefined));
 }
 await assert.rejects(readEvents(new Response(Uint8Array.of(255))),/编码/);
 await assert.rejects(readEvents(new Response(null)),/未收到/);
});

test('large turns split UTF-8 bytes, require each receipt and never fall back to a legacy turn',async()=>{
 const {sendStudioTurn}=await import('../../web/chat-studio.mjs');
 const options={signal:new AbortController().signal,progress:()=>{},describe:()=>{}};
 const short={text:'a'.repeat(196608-11)};
 assert.equal(await sendStudioTurn(short,{...options,post:op=>op}),'turn');
 const payload={...short,text:short.text+'汉字'.repeat(22000),requestId:'example'};
 const raw=Buffer.from(JSON.stringify(payload));
 const calls=[],parts=[];
 let info;
 const post=async(op,body)=>{
  calls.push(op);
  assert.equal(body.bytes,raw.length);
  assert.ok(Buffer.byteLength(JSON.stringify(body))<256*1024);
  if(op==='complete'){
   assert.ok(!('text' in body)&&!('data' in body));
   assert.deepEqual(Buffer.concat(parts),raw);
   return 'complete';
  }
  assert.equal(op,'part');
  assert.equal(body.index,parts.length);
  parts.push(Buffer.from(body.data,'base64'));
  return {requestId:body.requestId,next:body.index+1};
 };
 await assert.rejects(sendStudioTurn(payload,{...options,describe:v=>{info=v;},post:async(op,b)=>{
  const ack=await post(op,b);
  return {...ack,requestId:'other'};
 }}),/分片确认/);
 assert.deepEqual(calls,['part']);
 const resume={...info,next:1};
 await assert.rejects(sendStudioTurn({...payload,text:payload.text+'!'}, {...options,resume,post}),/变化/);
 assert.equal(await sendStudioTurn(payload,{...options,resume,post}),'complete');
 assert.deepEqual(calls,['part','part','part','complete']);
 const controller=new AbortController();
 await assert.rejects(sendStudioTurn(payload,{...options,signal:controller.signal,post:async(op,body)=>{
  assert.equal(op,'part');assert.equal(body.index,0);controller.abort();
  return {requestId:body.requestId,next:1};
 }}),{name:'AbortError'});
});
