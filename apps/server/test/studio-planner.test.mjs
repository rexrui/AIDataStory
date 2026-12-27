import test from 'node:test';
import assert from 'node:assert/strict';
import {planTurn} from '../dist/assets/studio-planner.js';
import {StudioError} from '../dist/assets/studio-protocol.js';

const file={id:'private-id',name:'hidden.pdf',kind:'file',warnings:[],pages:[
 {page:1,text:'01 应用概况\n排班台\n用途:规划周值班并查看汇总\n适用人群:值班主管'},
 {page:4,text:'02 排班管理\n输入:本周可用时间。冲突时先确认。'},
 {page:7,text:'03 周报汇总\n按班组整理本周出勤情况。生成周报。'}
]};
const input=(text,extra={})=>({text,history:[],sources:[file],...extra});
const remote=(send,delta=async()=>{},signal=new AbortController().signal)=>({send,delta,signal});
const response=value=>Response.json({output:[{type:'message',content:[{type:'output_text',text:typeof value==='string'?value:JSON.stringify(value)}]}]});
const payload=b=>JSON.parse(b.input[1].content);
const appTurn='请根据这份 PDF 帮我维护一个 AI App 资产。';

test('one editable App includes field-level original page evidence, corrects a Skill and focuses using displayed order',async()=>{
 const app=await planTurn(input(appTurn),remote());
 assert.equal(app.plan.action,'create');
 assert.equal(app.draft.type,'ai_app');
 assert.equal(app.draft.values.title,'排班台');
 assert.equal(app.draft.values.audience,'值班主管');
 assert.equal(app.draft.values.url,undefined);
 assert.match(app.draft.values.body,/排班管理[\s\S]+周报汇总/);
 assert.deepEqual([...new Set(app.draft.evidence.map(e=>e.field))].sort(),['audience','body','summary','title']);
 for(const e of app.draft.evidence){
  assert.equal(e.source,file.id);
  assert.ok(file.pages.find(p=>p.page===e.page).text.includes(e.quote));
 }
 const split=await planTurn(input('第二个功能拆成 Skill。',{previous:app.draft}),remote());
 assert.equal(split.draft.type,'skill');
 assert.match(split.draft.values.body,/按班组/);
 assert.doesNotMatch(split.draft.values.body,/本周可用时间/);
 assert.deepEqual([...new Set(split.draft.evidence.map(e=>e.page))],[7]);
 const reversed=structuredClone(app.draft);
 reversed.values.body='1. 周报汇总\n2. 排班管理';
 const other=await planTurn(input('第二个功能拆成 Skill。',{previous:reversed}),remote());
 assert.ok(other.draft.evidence.every(e=>e.page===4));
 const corrected=await planTurn(input('不对，我要沉淀为AI App资产',{previous:split.draft}),remote());
 assert.equal(corrected.draft.type,'ai_app');
 assert.deepEqual(corrected.draft.values,app.draft.values);
});

test('five local previews use type-specific content, unresolved sources remain gaps',async()=>{
 for(const [type,term] of [['prompt','{{输入材料}}'],['skill','核对输入'],['tool','生成周报'],['agent','按班组'],['ai_app','排班管理']]){
  const {draft}=await planTurn(input('生成预览',{type}),remote());
  assert.equal(draft.type,type);
  assert.ok(draft.values.body.includes(term));
 }
 const result=await planTurn(input(appTurn,{sources:[{...file,pages:[],warnings:['未识别']}]}),remote());
 assert.equal(result.draft,undefined);
 assert.match(result.message,/文字/);
});

test('natural corrections allow planning. Explicit constraints override model claims and untrusted provenance',async()=>{
 const calls=[],deltas=[];
 const previous={type:'skill',values:{title:'旧稿',url:'hidden-url'},evidence:[]};
 const r=await planTurn(input('不对，我要沉淀为AI App资产',{previous}),remote(async body=>{
  calls.push(body);
  const p=payload(body);
  if(p.stage==='plan')return response({action:'update',type:'skill',target:'spoofed'});
  return response({values:{summary:'班次安排与报告',title:'虚构名称',url:'unsafe',permissions:'unsafe',topic:'unsafe'},
   evidence:[{field:'summary',source:'S1',page:1,quote:'规划周值班并查看汇总'},{field:'title',source:'S1',page:4,quote:'排班台'}]});
 },async d=>deltas.push(d)));
 assert.deepEqual(calls.map(c=>payload(c).stage),['plan','draft']);
 assert.doesNotMatch(JSON.stringify(calls),/private-id|hidden.pdf|hidden-url/);
 assert.equal(payload(calls[1]).type,'ai_app');
 assert.equal(r.draft.values.summary,'班次安排与报告');
 assert.equal(r.draft.values.title,'排班台');
 assert.equal(r.draft.values.url,undefined);
 assert.equal(r.draft.values.permissions,undefined);
 assert.equal(r.draft.values.topic,undefined);
 assert.equal(r.local,false);
 assert.doesNotMatch(deltas.join(''),/output_text|source.*S1/);
});

test('privacy veto dominates all remote stages, including corrections and subsequent turns',async()=>{
 let calls=0;
 const api=remote(async()=>{calls++;return response({});});
 for(const text of ['不要外发','不要发给模型','只在本地处理','别上传','Do not send']){
  for(const data of [input(text+'，不对，我要 App'),input(appTurn,{history:[{user:text,assistant:'好'}]})]){
   const result=await planTurn(data,api);
   assert.ok(result.local);
   assert.equal(result.draft.type,'ai_app');
  }
 }
 assert.equal(calls,0);
});

test('update requires a selected work version and only revises the requested field',async()=>{
 const lookup=await planTurn(input('更新之前那个 App'),remote());
 assert.equal(lookup.plan.action,'update');
 assert.equal(lookup.draft,undefined);
 const target={type:'ai_app',values:{title:'测试',summary:'旧摘要',body:'保留',url:'原入口'},evidence:[]};
 const edit=await planTurn(input('把摘要改为新摘要',{target}),remote());
 assert.deepEqual(edit.draft.values,{summary:'新摘要'});
 assert.equal(target.values.summary,'旧摘要');
});

const encode=s=>new TextEncoder().encode(s);
const event=(type,delta)=>'event: '+type+'\r\ndata: '+JSON.stringify({type,delta})+'\r\n\r\n';
function streamApi(stream,delta,signal){
 return remote(async body=>{
  if(payload(body).stage==='plan')return response({action:'answer'});
  assert.equal(body.stream,true);
  return new Response(stream,{headers:{'content-type':'text/event-stream; charset=utf-8'}});
 },delta,signal);
}
test('real SSE forwards the first visible delta before completion, handles split UTF-8 and ignores tools', {timeout:3000},async()=>{
 const seen=[],first=Promise.withResolvers();
 let writer;
 const stream=new ReadableStream({start(c){writer=c;}});
 const result=planTurn(input('怎么使用？'),streamApi(stream,async d=>{seen.push(d);first.resolve();}));
 writer.enqueue(encode(event('response.reasoning_text.delta','不可见')+event('response.function_call_arguments.delta','{"secret":true}')));
 const bytes=encode(event('response.output_text.delta','第一段'));
 const mid=bytes.indexOf(encode('第')[0])+1;
 writer.enqueue(bytes.slice(0,mid));
 writer.enqueue(bytes.slice(mid));
 await first.promise;
 assert.deepEqual(seen,['第一段']);
 writer.enqueue(encode(event('response.output_text.delta','第二段')+event('response.completed')));
 assert.equal((await result).message,'第一段第二段');
 assert.deepEqual(seen,['第一段','第二段']);
});

test('stop cancels a pending read and prevents late text or preview', {timeout:3000},async()=>{
 const ctrl=new AbortController(),started=Promise.withResolvers(),seen=[];
 let cancelled=false;
 const stream=new ReadableStream({start(c){c.enqueue(encode(event('response.output_text.delta','前半句')));},cancel(){cancelled=true;}});
 const result=planTurn(input('怎么使用？'),streamApi(stream,async d=>{seen.push(d);started.resolve();},ctrl.signal));
 await started.promise;
 ctrl.abort();
 await assert.rejects(result,e=>e instanceof StudioError&&e.status===409);
 assert.ok(cancelled);
 assert.deepEqual(seen,['前半句']);
});

test('a revoked session between plan and draft cannot degrade into a valid preview',async()=>{
 const error=new StudioError(403,'授权变化');
 await assert.rejects(planTurn(input(appTurn),remote(async body=>{
  if(payload(body).stage==='plan')return response({action:'create',type:'ai_app'});
  throw error;
 })),e=>e===error);
});
