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

test('a long single page and a second source are split safely and merged under one proposal',async()=>{
 const pages=[{page:9,text:'甲'.repeat(39999)+'😀末段内容'}];
 const sources=[{...file,pages},{...file,id:'other',name:'internal.md',pages:[{page:9,text:'第二来源说明。'}]}];
 const seen=[];
 const result=await planTurn(input(appTurn,{sources}),remote(async body=>{
  const p=payload(body);
  if(p.stage==='plan')return response({action:'create',type:'ai_app'});
  seen.push(p);
  const evidence=p.pages.map(page=>({field:'body',source:page.source,page:page.page,quote:page.text.slice(-4)}));
  return response({values:{body:evidence.map(e=>e.quote).join('\n')},evidence});
 }));
 assert.equal(result.local,false);
 assert.equal(seen.length,2);
 assert.equal(seen.flatMap(p=>p.pages).filter(p=>p.source==='S1').map(p=>p.text).join(''),pages[0].text);
 assert.deepEqual(seen.map(p=>p.part),[1,2]);
 assert.ok(seen.every(p=>p.pages.reduce((n,page)=>n+page.text.length,0)<=40000));
 assert.doesNotMatch(JSON.stringify(seen),/private-id|other|internal\.md/);
 assert.match(result.draft.values.body,/末段内容/);
 assert.deepEqual([...new Set(result.draft.evidence.map(e=>e.source))],['private-id','other']);
});

test('auth loss on a later part and stop during send discard prior output and cancel late bodies',async()=>{
 const sources=[{...file,pages:[{page:1,text:'可引用'.repeat(14500)}]}];
 let requests=0;
 const denied=remote(async body=>{
  const p=payload(body);
  requests++;
  if(p.stage==='plan')return response({action:'create',type:'ai_app'});
  if(p.part===1)return response({values:{body:'可引用'},evidence:[{field:'body',page:1,source:'S1',quote:'可引用'}]});
  return new Response(null,{status:403});
 });
 await assert.rejects(planTurn(input(appTurn,{sources}),denied),e=>e instanceof StudioError&&e.status===403);
 assert.equal(requests,3);
 const control=new AbortController(),late=Promise.withResolvers();
 let cancelled=false;
 const work=planTurn(input(appTurn),remote(()=>late.promise,undefined,control.signal));
 control.abort();
 await assert.rejects(work,e=>e instanceof StudioError&&e.status===409);
 late.resolve(new Response(new ReadableStream({cancel(){cancelled=true;}})));
 await new Promise(resolve=>setImmediate(resolve));
 assert.ok(cancelled);
});

test('mask spans sources, aliases hide metadata and a real quote cannot justify a fabricated metric',async()=>{
 const sources=[{...file,pages:[{page:1,text:'客户:示范甲\n用途:管理工单。'}]},
  {...file,id:'internal',name:'示范甲',pages:[{page:1,text:'示范甲的补充需要复核。'}]}];
 const seen=[];
 const r=await planTurn(input(appTurn,{sources,history:[{user:'示范甲的工单',assistant:'确认'}]}),remote(async body=>{
  seen.push(body);
  return payload(body).stage==='plan'?response({action:'create',type:'ai_app'}):response({
   values:{summary:'提升99%',title:'工单工具'},evidence:[{source:'S1',page:1,field:'summary',quote:'管理工单'},
    {source:'S1',page:1,field:'title',quote:'管理工单'}]});
 }));
 assert.equal(seen.length,2);
 assert.doesNotMatch(JSON.stringify(seen),/示范甲|private-id|hidden\.pdf/);
 assert.doesNotMatch(JSON.stringify(r),/示范甲|99%/);
 assert.match(r.message,/冲突/);
});

test('ten successive edits preserve selected fields, remove only the example and never restore names',async()=>{
 const source={...file,pages:[{page:1,text:'蓝湾运营台\n用途:核对排班和到岗情况。\n适用人群:主管'},
  {page:2,text:'02 到岗情况\n按 5 天为周期。到岗率以应到人数为分母。\n演示结果\n应到 50 人，实到 25 人，到岗率为 50%。'}]};
 const history=[];
 let previous=(await planTurn(input(appTurn,{sources:[source]}),remote())).draft;
 const anon=await planTurn(input('去掉客户名称，业务别删。',{previous,sources:[source]}),remote());
 assert.doesNotMatch(JSON.stringify(anon),/蓝湾/);
 assert.match(anon.draft.values.body,/到岗率/);
 const edits=['改叫到岗台。','把客户名都拿掉。','主要给值班主管用，负责人看报告。','开头短一点，一句话就行。',
  '补充到岗情况。','算清楚分母。','放个算例。','入口先空着。','提醒一下，审批另行办理。','只把算例删掉。'];
 for(const [i,text] of edits.entries()){
  const {draft,message}=await planTurn(input(text,{history,previous,sources:[source]}),remote());
  assert.equal(draft?.values.title,'到岗台',text);
  if(i>=2)assert.match(draft.values.audience,/值班主管/);
  if(i===6)assert.match(draft.values.body,/25 ÷ 50 = 50%/);
  if(i>0)assert.doesNotMatch(JSON.stringify(draft),/蓝湾/);
  history.push({user:text,assistant:message});
  previous=draft;
 }
 assert.match(previous.values.body,/应到人数为分母/);
 assert.match(previous.values.body,/5 天/);
 assert.doesNotMatch(previous.values.body,/25 人|25 ÷/);
});

test('split sensitive text is buffered, malformed or incomplete streams never become valid answers',async()=>{
 for(const [parts,completed] of [[['客户','名称:测试品牌。','已处理。'],true],[['{"values":','"bad"}'],true],[['前半句'],false]]){
  const output=[];
  const stream=new ReadableStream({start(c){
   for(const part of parts)c.enqueue(encode(event('response.output_text.delta',part)));
   if(completed)c.enqueue(encode(event('response.completed')));
   c.close();
  }});
  const work=planTurn(input('怎么使用？'),streamApi(stream,async d=>output.push(d)));
  if(completed)await work;
  else await assert.rejects(work,e=>e instanceof StudioError&&e.status===502);
  assert.doesNotMatch(output.join(''),/测试品牌|values|bad/);
 }
});

test('a private reference stays local and unreadable images get a contextual suggestion',async()=>{
 let calls=0;
 const docs=[{...file,kind:'asset',assetId:'asset-key'},{...file,id:'image',kind:'image',pages:[],warnings:['看不清']}];
 const result=await planTurn(input(appTurn,{sources:docs}),remote(async()=>{calls++;return response({});}));
 assert.equal(calls,0);
 assert.ok(result.suggestions.some(s=>s.includes('清晰截图')));
 assert.ok(result.suggestions.some(s=>s.includes('入口')));
 assert.match(result.message,/无法读取/);
});

const schedule={...file,pages:[{page:5,text:'值班看板\n适用人群:仓库主管\n用途:查看值班情况\n按周导出排班表\n应用入口尚未确定\n不得修改权限。'}]};
const ref=(field,quote,source='S1',page=5)=>({field,quote,source,page});
function propose(values,evidence,sources=[schedule]){
 return planTurn(input(appTurn,{sources}),remote(async body=>payload(body).stage==='plan'?
  response({action:'create',type:'ai_app'}):response({values,evidence})));
}

test('each proposed field requires matching content, not just a quote somewhere on the right page',async()=>{
 for(const [field,valid,invented] of [
  ['title','值班看板','星际采购系统'],['audience','仓库主管','药房专员'],
  ['summary','查看值班情况','统一采购耗材'],['body','按周导出排班表','自动采购耗材并扣款']
 ]){
  const accepted=await propose({[field]:valid},[ref(field,valid)]);
  assert.equal(accepted.draft.values[field],valid,field);
  assert.deepEqual(accepted.draft.evidence.filter(e=>e.field===field),[{...ref(field,valid),source:schedule.id}]);
  for(const quote of [invented,'应用入口尚未确定']){
   const rejected=await propose({[field]:invented},[ref(field,quote)]);
   assert.ok(!rejected.draft.values[field]?.includes(invented));
   assert.match(rejected.message,/待确认|请核对原文/);
   assert.ok(rejected.draft.values[field].includes(valid),field);
  }
 }
});

test('wrong file, wrong page, mixed evidence and unsupported deductions cannot be promoted',async()=>{
 const extra={...file,id:'second',pages:[{page:5,text:'其他说明'}]};
 const field='summary',approved='查看值班情况',wrong='应用入口尚未确定';
 for(const bad of [ref(field,approved,'S2'),ref(field,approved,'S1',6),ref('body',approved)]){
  const r=await propose({summary:approved},[bad],[schedule,extra]);
  assert.ok(r.local);
  assert.ok(r.draft.evidence.every(e=>e.field!=='summary'||e.source===schedule.id&&e.page===5));
 }
 const mixed=await propose({summary:approved},[ref(field,wrong),ref(field,approved),ref(field,'不存在')]);
 assert.deepEqual(mixed.draft.evidence.filter(e=>e.field===field).map(e=>e.quote),[approved]);
 const ungrounded=await propose({summary:approved+'，自动采购物资',body:'修改权限'},
  [ref(field,approved),ref(field,wrong),ref('body','不得修改权限')]);
 assert.ok(!ungrounded.draft.values.summary.includes('采购'));
 assert.notEqual(ungrounded.draft.values.body,'修改权限');
});

test('a translated name remains a suggestion. Supported paraphrases can combine multiple quotes',async()=>{
 const value='按周导出排班表，同时查询值班情况';
 const r=await propose({title:'值班看板 | Shift Board',summary:value},
  [ref('title','值班看板'),ref('summary','查看值班情况'),ref('summary','按周导出排班表')]);
 assert.equal(r.draft.values.title,'值班看板');
 assert.equal(r.draft.values.summary,value.normalize('NFKC'));
 assert.match(r.message,/Shift Board.*待确认/);
 assert.deepEqual(new Set(r.draft.evidence.filter(e=>e.field==='summary').map(e=>e.quote)),new Set(['查看值班情况','按周导出排班表']));
 assert.doesNotMatch(JSON.stringify(r.draft.evidence),/Shift Board/);
 const unavailable=await propose({title:'推测名称',audience:'不详'},[ref('title','应用入口尚未确定'),ref('audience','应用入口尚未确定')],
  [{...file,pages:[{page:5,text:'应用入口尚未确定'}]}]);
 assert.equal(unavailable.draft?.values.title,undefined);
 assert.equal(unavailable.draft?.values.audience,undefined);
 assert.ok(!unavailable.draft?.evidence.some(e=>['title','audience'].includes(e.field)));
});

test('SSE keeps multi-line sensitive fields together even when the label and value arrive in distinct events',async()=>{
 for(const parts of [['已处理。客','户名称：\n','模拟商号。'],['已处理。secret:','\n','dummy-value','。'],['已处理。api ','key:\n','dummy-value。']]){
  const seen=[];
  const stream=new ReadableStream({start(c){
   for(const part of parts)c.enqueue(encode(event('response.output_text.delta',part)));
   c.enqueue(encode(event('response.completed')));
   c.close();
  }});
  const result=await planTurn(input('如何处理？'),streamApi(stream,async text=>seen.push(text)));
  assert.equal(seen.join(''),result.message);
  assert.match(result.message,/已处理。.*已遮蔽/);
  assert.doesNotMatch(result.message,/模拟商号|dummy-value/);
 }
});

test('inline filenames, source IDs and local paths stay out of every model stage',async()=>{
 const seen=[];
 const named={...file,id:'fixture-ref-a',name:'demo(2).pdf',pages:[{page:1,text:'资料 demo(2).pdf\n用途:安排会议时间'}]};
 const previous={type:'skill',values:{title:'Demo(2).PDF',body:'fixture-ref-a'},evidence:[]};
 const first=input('不对，我要把 Demo(2).PDF 沉淀为 AI App 资产',{
  sources:[named],previous,history:[{user:'参考 fixture-ref-a',assistant:'读取 file:///fixture/material.pdf'}]
 });
 const r=await planTurn(first,remote(async b=>{
  seen.push(b);
  return payload(b).stage==='plan'?response({action:'edit',type:'ai_app'}):
   response({values:{summary:'安排会议时间'},evidence:[ref('summary','安排会议时间','S1',1)]});
 }));
 assert.deepEqual(seen.map(b=>payload(b).stage),['plan','draft']);
 assert.doesNotMatch(JSON.stringify(seen),/demo\(2\)\.pdf|fixture-ref-a|fixture\/material/i);
 assert.equal(payload(seen[1]).pages[0].source,'S1');
 assert.ok(r.draft.evidence.some(e=>e.source===named.id&&e.quote==='安排会议时间'));
});

test('model stages bound generation before dispatch with no hidden retries',async()=>{
 const calls=[];
 const send=async body=>{
  const {stage}=payload(body);
  assert.equal(body.store,false);
  assert.equal(body.thinking.type,'disabled');
  calls.push([stage,body.max_output_tokens]);
  return response(stage==='plan'?{action:'create',type:'ai_app'}:{values:{}});
 };
 await planTurn(input(appTurn),remote(send));
 assert.deepEqual(calls,[['plan',512],['draft',4096]]);
});
