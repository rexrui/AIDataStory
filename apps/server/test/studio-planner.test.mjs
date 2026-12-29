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
 for(const parts of [['已处理。核','对码：\n','dummy-value。'],['已处理。客','户名称：\n','模拟商号。'],['已处理。secret:','\n','dummy-value','。'],['已处理。api ','key:\n','dummy-value。']]){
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

const unavailable=()=>remote(async()=>Response.json({output:[]}));
const toolText='余量查询工具为只读 API。仅授权库管专员可用，依赖物料编码。传入货号和库位，返回可用数量。库位无效时返回失败。禁止查询单据。';
const agentText='交接助手负责在库房主管要求下调用余量查询工具，核对退料，编写交接说明。缺少货号时先问主管。不得调整库存。输出交主管复核。';
const sourceOf=text=>({...file,pages:[{page:8,text:text.normalize('NFKC')}]});

test('Tool and Agent select their own named capabilities, including reversed same-page input',async()=>{
 for(const text of [toolText+'\n'+agentText,agentText+toolText]){
  const source=sourceOf('合成说明\n'+text);
  const data={sources:[source]};
  const tool=(await planTurn(input('登记查询工具',data),unavailable())).draft;
  const agent=(await planTurn(input('将交接助手整理成 Agent',data),unavailable())).draft;
  assert.equal(tool.values.title,'余量查询工具');
  assert.equal(agent.values.title,'交接助手');
  assert.notEqual(tool.values.summary,agent.values.summary);
  assert.match(tool.values.summary,/查询|返回/);
  assert.match(agent.values.summary,/交接说明/);
  assert.equal(tool.values.subtype,'api');
  assert.match(tool.values.permissions,/只读/);
  assert.match(tool.values.dependencies,/物料编码/);
  assert.match(tool.values.risks,/禁止查询单据/);
  assert.match(tool.values.body,/传入货号和库位.*返回可用数量/);
  assert.doesNotMatch(JSON.stringify(tool),/交接助手|不得调整库存/);
  assert.equal(agent.values.audience,'库房主管');
  assert.match(agent.values.workflow,/缺少货号/);
  assert.match(agent.values.bounds,/不得调整库存/);
  assert.match(agent.values.dependencies,/余量查询工具/);
  assert.doesNotMatch(JSON.stringify(agent),/库管专员|只读 API|禁止查询单据/);
  for(const d of [agent,tool]){
   for(const field of ['title','summary','body'])assert.ok(d.evidence.some(e=>e.field===field));
   assert.ok(d.evidence.every(e=>e.page===8&&source.pages[0].text.includes(e.quote)));
  }
 }
});

test('a partial model response cannot substitute the tool description for the requested assistant',async()=>{
 const sources=[sourceOf(toolText+'\n'+agentText)];
 const seen=[];
 const result=await planTurn(input('生成 Agent',{sources}),remote(async b=>{
  const p=payload(b);seen.push(p);
  return response(p.stage==='plan'?{action:'create',type:'agent'}:
   {values:{summary:'余量查询工具为只读 API'},evidence:[ref('summary','余量查询工具为只读 API','S1',8)]});
 }));
 assert.equal(result.draft.values.title,'交接助手');
 assert.match(result.draft.values.summary,/交接说明/);
 assert.doesNotMatch(seen[1].pages[0].text,/只读 API/);
});

test('Prompt turns data into fillable variables without carrying quoted example values into the template',async()=>{
 const page=sourceOf('质检看板\n用途:核对批次合格率。\n合格率以抽检件数为分母。\n演示结果\n抽检 240 件,其中 180 件合格,合格率为 75%。\n上期为 61.2%。');
 const data=input('写一份提示词，批次数据留空由同事填写。',{sources:[page]});
 for(const api of [unavailable(),remote(async b=>payload(b).stage==='plan'?response({action:'create',type:'prompt'}):
  response({values:{body:'上期为 61.2%。'},evidence:[ref('body','上期为 61.2%。','S1',8)]}))]){
  const {draft}=await planTurn(data,api);
  assert.equal(draft.type,'prompt');
  assert.match(draft.values.body,/\{\{批次\}\}/);
  assert.match(draft.values.body,/\{\{抽检件数\}\}/);
  assert.match(draft.values.body,/分母.*零|零.*分母/);
  assert.match(draft.values.body,/表格|列出/);
  assert.doesNotMatch(JSON.stringify(draft),/240|180|75%|61\.2%/);
  assert.ok(draft.evidence.some(e=>e.field==='body'&&page.pages[0].text.includes(e.quote)));
 }
});

test('append one requested feature to an existing working copy once, leaving other fields and source text intact',async()=>{
 const original='1. 排班管理\n保留本人调整的值班安排。';
 const target={type:'ai_app',values:{title:'周值班',summary:'未改',body:original,audience:'值班主管'},evidence:[]};
 for(const request of ['帮我更新之前的 App，只补上周报汇总，其他不动。','只补第二项功能，保留现有内容。']){
  const data=input(request,{target,action:'update'});
  const {draft}=await planTurn(data,unavailable());
  assert.deepEqual(Object.keys(draft.values),['body']);
  assert.ok(draft.values.body.startsWith(original));
  assert.match(draft.values.body,/周报汇总[\s\S]*按班组整理/);
  assert.doesNotMatch(draft.values.body,/本周可用时间/);
  assert.ok(draft.evidence.length&&draft.evidence.every(e=>e.page===7&&e.field==='body'));
  const existing={...target,values:{...target.values,body:draft.values.body}};
  const repeat=await planTurn({...data,target:existing},unavailable());
  assert.equal(repeat.plan.action,'update');
  assert.equal(repeat.draft,undefined);
  assert.match(repeat.message,/已包含|已有/);
  assert.equal(target.values.body,original);
 }
});

test('removing an example removes the dependent comparison, keeps thresholds and does not duplicate an existing denominator',async()=>{
 const source=sourceOf('作业周期为 4 至 15 天。\n完成率以接单量为分母。\n演示结果\n接单 250 单,完成 200 单,完成率 80%。\n比较口径\n上一期为 67.5%。两组口径不同,不可推断原因。\n验收阈值为 92%。');
 let previous={type:'ai_app',manual:['title'],values:{title:'已定名',summary:'保持摘要',body:source.pages[0].text},evidence:[]};
 for(const text of ['说明计算分母。','放个算例。','还是删掉算例，别动名称。']){
  const result=await planTurn(input(text,{sources:[source],previous}),unavailable());
  previous=result.draft;
  assert.equal(previous.values.title,'已定名');
  assert.equal(previous.values.summary,'保持摘要');
  assert.equal(previous.values.body.match(/以接单量为分母/g)?.length,1);
 }
 assert.doesNotMatch(previous.values.body,/67\.5%|80%|250|200/);
 assert.match(previous.values.body,/4 至 15 天/);
 assert.match(previous.values.body,/92%/);
});

test('a PDF wrap inside the first sentence does not truncate the Skill synopsis or manufacture a quote',async()=>{
 const page=sourceOf('03 周报汇总\n按日期与班组核对各工作站的有效工时和异常记录，生成本期工时\n核对报告。下一句应留在正文。');
 const {draft}=await planTurn(input('周报汇总整理成 Skill',{sources:[page]}),unavailable());
 assert.match(draft.values.summary,/生成本期工时核对报告。$/);
 assert.ok(draft.evidence.some(e=>e.field==='summary'&&e.quote.includes('\n')&&page.pages[0].text.includes(e.quote)));
});

test('a capability keeps its unlabeled continuation and stops at a new tool on the same source',async()=>{
 const fileDoc={...file,pages:[
  {page:3,text:'配送工具为只读 API。'},
  {page:4,text:'依赖出库编号。返回送达时间。'},
  {page:5,text:'退货工具为独立插件。\n依赖退货授权单。返回退款状态。'}
 ]};
 const request=text=>planTurn(input(text,{sources:[fileDoc]}),unavailable());
 const {draft}=await request('登记配送工具');
 assert.equal(draft.values.title,'配送工具');
 assert.match(draft.values.dependencies,/出库编号/);
 assert.match(draft.values.body,/返回送达时间/);
 assert.ok(draft.evidence.some(e=>e.field==='dependencies'&&e.page===4&&fileDoc.pages[1].text.includes(e.quote)));
 assert.doesNotMatch(JSON.stringify(draft),/退货|退款|独立插件/);
 const second=await request('只登记退货工具');
 assert.equal(second.draft.values.title,'退货工具');
 assert.match(second.draft.values.dependencies,/退货授权单/);
 assert.doesNotMatch(JSON.stringify(second.draft),/出库编号|配送工具/);
 assert.equal((await request('登记工具')).draft,undefined);
});

test('example removal preserves a separate schedule and applying the edit twice leaves it intact',async()=>{
 const schedule='交付安排\n每周二 16 点发布简报。\n下一次复核在 9 月 18 日。';
 const previous={type:'ai_app',values:{title:'排班台',summary:'保留说明',body:'算例\n总计 125 件。\n上期为 20%。\n\n'+schedule},evidence:[]};
 const remove=async prior=>(await planTurn(input('仅删掉算例',{sources:[],previous:prior}),unavailable())).draft;
 const first=await remove(previous);
 assert.deepEqual(first.values,{...previous.values,body:schedule});
 assert.deepEqual(await remove(first),first);
});

test('a valid old citation cannot overwrite unrelated latest edits',async()=>{
 const latest={type:'ai_app',values:{title:'轮岗台',summary:'短说明',body:'按天排班',audience:'协调员'},manual:['title','body'],evidence:[]};
 const calls=remote(async b=>payload(b).stage==='plan'?response({action:'edit',type:'ai_app'}):response({
  values:{title:'排班台',summary:'规划周值班并查看汇总',audience:'值班主管'},
  evidence:[ref('title','排班台','S1',1),ref('summary','规划周值班并查看汇总','S1',1),ref('audience','值班主管','S1',1)]
 }));
 const out=await planTurn(input('只修改摘要，标题和人群保持不动',{previous:latest}),calls);
 assert.deepEqual(out.draft.values,{...latest.values,summary:'规划周值班并查看汇总'});
 assert.deepEqual(out.draft.evidence.map(e=>e.field),['summary']);
});

test('the first local preview keeps paragraph boundaries so deleting examples preserves independent dates and evidence',async()=>{
 for(const [command,separator,schedule] of [
  ['仅删掉算例','\n\n','交付安排\n每周二 16 点发布简报。\n下一次复核在 9 月 18 日。'],
  ['请移除示例，保留后续安排','\n  \n','校验频率\n周五 09:30 开始复查。\n截止时间是 12 月 2 日。'],
  ['把演示去掉','\n\n','每月 15 日汇总。\n归档数量上限为 300 件。']
 ]){
  const material=sourceOf('巡检台\n用途:查看巡检任务\n适用人群:值班组\n示例\n本期共 42 组。\n上期为 13%。'+separator+schedule);
  const run=(text,previous)=>planTurn(input(text,{sources:[material],previous}),unavailable());
  const first=(await run('整理为 AI App')).draft;
  assert.ok(first.values.body.includes('\n\n'+schedule));
  const next=(await run(command,first)).draft;
  assert.deepEqual(next.values,{...first.values,body:'用途:查看巡检任务\n适用人群:值班组\n\n'+schedule});
  assert.doesNotMatch(JSON.stringify(next),/示例|42 组|13%/);
  assert.ok(next.evidence.some(e=>e.field==='body'&&schedule.includes(e.quote)&&/\d/.test(e.quote)));
  assert.deepEqual((await run(command,next)).draft,next);
 }
});

const desk={...sourceOf('巡检台\n用途:核对工单\n适用人群:稽核员\n每月汇总异常清单。'),kind:'text'};
const unread={id:'skipped-image',kind:'image',name:'skipped.png',pages:[],warnings:['未识别']};
const picture=text=>({...unread,id:'fresh-image',name:'incoming.png',pages:[{page:1,text:'图1(机器识别,待核对):'+text+'\n单位:组;范围:本月;不确定处:页脚模糊'}],warnings:['请核对原图']});
const citedPreview=(values,evidence)=>remote(async b=>{
 assert.doesNotMatch(JSON.stringify(b),/fresh-image|skipped-image|incoming\.png|private-id|addedSourceIds/);
 return response(payload(b).stage==='plan'?{action:'create',type:'ai_app'}:{values,evidence});
});
const firstPreview=async(source=desk)=>(await planTurn(input('整理为 AI App',{sources:[source,unread]}),
 citedPreview({summary:'核对工单'},[ref('summary','核对工单','S1',8)]))).draft;

test('a second same-type request uses the newly cited image once and preserves prior evidence',async()=>{
 const first=await firstPreview(),observation='待处理工单持续减少',image=picture(observation);
 const run=previous=>planTurn(input('整理为 AI App',{sources:[desk,unread,image],previous,addedSourceIds:[image.id]}),
  citedPreview({summary:observation,title:'巡检台'},[ref('summary',observation,'S3',1),ref('title','巡检台','S1',8)]));
 const {draft,message,local}=await run(first);
 assert.equal(local,false);
 assert.equal(draft.values.body,first.values.body);
 assert.ok(draft.values.summary.includes(first.values.summary)&&draft.values.summary.includes(observation));
 assert.ok(draft.evidence.some(e=>e.source===image.id&&e.page===1&&e.field==='summary'&&e.quote===observation));
 assert.ok(first.evidence.every(e=>draft.evidence.some(r=>r.field===e.field&&r.source===e.source&&r.quote===e.quote)));
 assert.doesNotMatch(message,/冲突/);
 assert.deepEqual((await run(draft)).draft,draft);
});

test('conflicting or unverifiable images and manual edits require an explicit choice before changing a field',async()=>{
 const sources=[desk,unread,picture('待处理工单下降')],original=await firstPreview();
 for(const [values,manual,source] of [
  [{summary:'待处理工单上升'},[],'S3'],
  [{summary:'人工校订的说明'},['summary'],'S3'],
  [{},[],'S2']
 ]){
  const previous={...original,manual,values:{...original.values,...values},evidence:original.evidence.filter(e=>!(e.field in values))};
  const out=await planTurn(input('把图也整理成 AI App',{sources,previous,addedSourceIds:[sources[2].id]}),
   citedPreview({summary:'待处理工单下降'},[ref('summary','待处理工单下降',source,1)]));
  assert.deepEqual(out.draft?.values??previous.values,previous.values);
  assert.ok(!out.draft?.evidence.some(e=>e.source===sources[2].id));
  assert.match(out.message,/新图/);
  assert.match(out.message,/保留|原稿/);
  assert.match(out.message,/？/);
 }
});

test('a local regeneration uses both old and added materials once while retaining hand-edited fields',async()=>{
 const extra={...sourceOf('审核清单\n用途:复查退件\n适用人群:审计员\n逐笔核实退件凭证。'),id:'new-document'};
 const sources=[desk,extra],initial=(await planTurn(input('不是 Skill，改成 AI App',{sources:[desk]}),unavailable())).draft;
 for(const text of ['追加这份附件，重新生成全部字段','把新文档也合进来，整份重新整理']){
  const run=previous=>planTurn(input(text,{previous,sources,addedSourceIds:[extra.id]}),unavailable());
  const {draft}=await run(initial);
  for(const [i,fact] of ['每月汇总异常清单。','逐笔核实退件凭证。'].entries()){
   assert.equal(draft.values.body.split(fact).length,2);
   assert.ok(draft.evidence.some(e=>e.field==='body'&&e.source===sources[i].id&&e.quote.includes(fact)));
  }
  assert.deepEqual((await run(draft)).draft,draft);
  const manual={...initial,manual:['title','body'],values:{...initial.values,title:'人工标题',body:'核准的正文'},evidence:initial.evidence.filter(e=>!['title','body'].includes(e.field))};
  const protectedDraft=(await run(manual)).draft;
  assert.equal(protectedDraft.values.title,manual.values.title);
  assert.equal(protectedDraft.values.body,manual.values.body);
  assert.ok(!protectedDraft.evidence.some(e=>manual.manual.includes(e.field)));
 }
});


test('a focused image edit can use a partial body without replacing the existing text or other fields',async()=>{
 const original=await firstPreview(),fact='送审数为 72 件。',image=picture(fact);
 const request={sources:[desk,unread,image],addedSourceIds:[image.id]};
 const add=previous=>planTurn(input('只补充正文，其他不动',{...request,previous}),
  citedPreview({body:fact,summary:fact},[ref('body',fact,'S3',1),ref('summary',fact,'S3',1)]));
 const next=await add(original);
 assert.equal(next.draft.values.body,original.values.body+'\n\n'+fact);
 assert.equal(next.draft.values.summary,original.values.summary);
 assert.deepEqual(next.draft.evidence.filter(e=>e.source===image.id).map(e=>e.field),['body']);
 const conflicting={...original,values:{...original.values,body:'送审数为 28 件。'}};
 const kept=await add(conflicting);
 assert.equal(kept.draft.values.body,conflicting.values.body);
 assert.match(kept.message,/新图.*72 件.*？/);
});

test('new source selection never overrides local-only processing or converts authorization loss to a fallback',async()=>{
 const extra={...sourceOf('统计每日出库记录。'),id:'fresh-note'};
 const base={previous:await firstPreview(),sources:[desk,extra],addedSourceIds:[extra.id]};
 const request='追加这份材料，重新生成全部字段';
 let calls=0;
 const api=remote(async b=>{
  calls++;
  if(payload(b).stage==='plan')return response({action:'edit',type:'ai_app'});
  return new Response('',{status:403});
 });
 const local=await planTurn(input(request,{...base,history:[{user:'不要外发',assistant:'仅在站内处理。'}]}),api);
 assert.ok(local.local);
 assert.match(local.draft.values.body,/每日出库记录/);
 assert.equal(calls,0);
 await assert.rejects(planTurn(input(request,base),api),e=>e instanceof StudioError&&e.status===403);
 assert.equal(calls,2);
});

test('a long first file cannot crowd the next source out of the citation limit',async()=>{
 const long={...file,pages:Array.from({length:70},(_,i)=>({page:i+1,text:'第 '+(i+1)+' 页记录。\n核对单据 '+(i+1)+'。'}))};
 const extra={...sourceOf('单独列出本月异常。'),id:'last-file'};
 const first=await planTurn(input('整理为 AI App',{sources:[long]}),unavailable());
 const data=input('合并后重新生成所有字段',{sources:[long,extra],previous:first.draft,addedSourceIds:[extra.id]});
 const {draft}=await planTurn(data,unavailable());
 assert.ok(draft.evidence.length<=60);
 assert.ok(draft.evidence.some(e=>e.field==='body'&&e.source===long.id));
 assert.ok(draft.evidence.some(e=>e.field==='body'&&e.source===extra.id&&e.page===8&&e.quote==='单独列出本月异常。'));
 assert.equal(draft.values.body.split('单独列出本月异常。').length,2);
});

test('material questions retrieve matching evidence beyond the page prefix and never combine unrelated counts',async()=>{
 const samples=Array.from({length:9},(_,i)=>({page:i+1,text:'只有巡检安排。'}));
 const pages=[...samples,{page:15,text:'排班说明。'.repeat(60)+'送检 2,400 件，退检 180 件，退检率 7.5%。缺少送检数据时无法计算。'}];
 const ask=(text,documents=pages)=>planTurn(input(text,{sources:[{...file,pages:documents},
  {...file,id:'note',name:'memo.md',pages:[{page:6,text:'分母为送检件数，不是订单量。分母为退款笔数。'}]}]}),remote());
 for(const text of ['先说说退检率怎么算，别保存。','根据附件，如何计算退检率？','退检率的分母是什么？先不保存。']){
  const r=await ask(text);
  assert.equal(r.plan.action,'answer');
  assert.ok(r.local&&!r.draft);
  assert.match(r.message,/180 ÷ 2400 = 7.5%/);
  assert.match(r.message,/材料 1 第 15 页 · 送检/);
  assert.match(r.message,/缺少送检数据时无法计算/);
  assert.match(r.message,/材料 2 第 6 页 · 分母为送检件数/);
  assert.doesNotMatch(r.message,/排班说明|退款笔数|memo.md/);
 }
 const reading=await ask('文中提到哪些规则？',[{page:4,text:'盘点规则：逐项核对。'}]);
 assert.match(reading.message,/材料 1 第 4 页 · 盘点规则.*逐项核对/);
 const absent=await ask('请告诉我退款率怎么算，不用保存。');
 assert.match(absent.message,/没有找到/);
 assert.doesNotMatch(absent.message,/180|7.5%|退检|送检|退款笔数/);
 for(const text of ['送检 0 件，退检 0 件，退检率 0%。','退检率 15%，送检 80 件，退检 4 件。','送检 80 件。退检 4 件，退检率 5%。']){
  const r=await ask('退检率怎么计算？',[{page:8,text}]);
  assert.doesNotMatch(r.message,/÷|NaN|Infinity/);
 }
});

test('PDF page furniture, CJK word breaks and masked entry keep exact original evidence',async()=>{
 const source={...file,pages:[
  {page:1,text:'PAGE\n晨 星 质 检 台\nAI APP | 晨星质检台\n质 检 人 员 用 它 复 核 货 品 。\n应用入口\n【凭证】\n只标记异常，不自动退货。\n01'},
  {page:2,text:'PAGE\n验货\n依据批次 09 与 PAGE-17 查找 Green Team。\n02'},
  {page:3,text:'PAGE\n出货\n按实际检查件数计算合格率。送检件数只供参考。\n算例为送检 350 件，实际检查 250 件，合格 200 件。\n实际检查为 0 时不计算。\n5 月 12 日复核。每周五 13 点汇报。\n03'}
 ]};
 const sources=[source];
 for(const text of ['请快速录入这份资产','帮我维护这个 AI App 资产']){
  const stages=[];
  const bad=remote(async body=>{
   const packet=payload(body);
   stages.push(packet.stage);
   assert.doesNotMatch(JSON.stringify(packet.pages),/"PAGE\\n|质 检 人/);
   return response(packet.stage==='plan'?{action:'search',type:'tool'}:
    {values:{title:'PAGE'},evidence:[{field:'title',quote:'PAGE',source:'S1',page:2}]});
  });
  for(const run of [remote(),bad]){
   const {draft,message}=await planTurn(input(text,{sources}),run);
   assert.equal(draft.type,'ai_app');
   assert.equal(draft.values.title,'晨星质检台');
   assert.equal(draft.values.audience,'质检人员');
   assert.match(draft.values.summary,/复核货品/);
   assert.match(draft.values.body,/批次 09 与 PAGE-17 查找 Green Team/);
   assert.match(draft.values.body,/200 ÷ 250 = 80%/);
   assert.doesNotMatch(draft.values.body,/^(?:PAGE|0[1-3])$|【凭证】/m);
   assert.equal(draft.values.url,undefined);
   assert.match(message,/第 1 页.*脱敏.*正式编辑页/);
   assert.deepEqual(new Set(draft.evidence.map(e=>e.page)),new Set([1,2,3]));
   for(const e of draft.evidence)assert.ok(source.pages[e.page-1].text.includes(e.quote));
   const renamed=await planTurn(input('只把名字改成夏季质检',{sources,previous:draft}),remote());
   assert.deepEqual(renamed.draft.values,{...draft.values,title:'夏季质检'});
   const removed=await planTurn(input('只删算例',{sources,previous:renamed.draft}),remote());
   assert.match(removed.draft.values.body,/实际检查为 0 时不计算。[\s\S]*5 月 12 日复核。每周五 13 点汇报/);
   assert.doesNotMatch(removed.draft.values.body,/350|250|200|80%/);
  }
  assert.deepEqual(stages,['plan','draft']);
 }
 const ask=async pages=>(await planTurn(input('合格率怎么算？先别保存',{sources:[{...source,pages}]}),remote())).message;
 assert.match(await ask(source.pages),/200 ÷ 250 = 80%[\s\S]+第 3 页/);
 for(const change of ['实际检查 0 件','实际检查 250 人','实际检查 250 件,实际检查 270 件']){
  assert.doesNotMatch(await ask([{page:1,text:source.pages[2].text.replace('实际检查 250 件',change)}]),/÷/);
 }
 const zero={...source,pages:[{page:1,text:'样本数\n0\n参考说明 【凭证】'}]};
 assert.match((await planTurn(input('样本数是多少？',{sources:[zero]}),remote())).message,/第 1 页 · 0/);
});

test('a material answer checks only the model batch, never cites an unsent page or guesses the denominator',async()=>{
 const first='按检验件数计算合格率。\n示例为检验 125 件，合格 100 件。';
 const long={...file,pages:[{page:3,text:first+'\n'+'附录。'.repeat(14000)},{page:8,text:'按检验件数计算合格率。\n示例为检验 180 件，合格 36 件。'}]};
 const wire=[];
 const fake=remote(async b=>{wire.push(payload(b));return response('请参照说明。');});
 const result=await planTurn(input('合格率如何计算？',{sources:[long],action:'answer'}),fake);
 assert.match(result.message,/^请参照说明。.*部分材料/);
 assert.deepEqual(wire.map(w=>w.stage),['answer']);
 assert.ok(result.partial&&result.check.calculated);
 assert.deepEqual(result.check.refs,[{source:'S1',page:3}]);
 assert.match(result.check.text,/100 ÷ 125 = 80%[\s\S]*第 3 页/);
 assert.doesNotMatch(result.check.text,/附录|180|第 8 页/);
 const ambiguous=await planTurn(input('合格率如何计算？',{action:'answer',
  sources:[{...file,pages:[{page:1,text:first.replace('合格 100','不合格 100')}]}]}),fake);
 assert.ok(!ambiguous.check.calculated);
 assert.doesNotMatch(ambiguous.check.text,/÷/);
});

test('answer SSE accepts a complete final record without newline and rejects a truncated first one',async()=>{
 const send=raw=>remote(async()=>new Response(raw,{headers:{'content-type':'text/event-stream'}}));
 const question=input('怎么选择？',{sources:[],action:'answer'});
 const complete='data: '+JSON.stringify({type:'response.completed',response:{status:'completed',output:[{content:[{type:'output_text',text:'先核对范围。'}]}]}});
 assert.equal((await planTurn(question,send(complete))).message,'先核对范围。');
 for(const frame of [complete.slice(0,-3),event('response.reasoning.delta','不可公开')]){
  await assert.rejects(planTurn(question,send(frame)),e=>e.status===502&&!e.message.includes('不可公开'));
 }
 const refused=remote(async()=>new Response('unpublished',{status:403}));
 await assert.rejects(planTurn(question,refused),e=>e.status===403&&!e.message.includes('unpublished'));
});

test('repeated PDF margins, ordered instructions and quantitative rules retain evidence and units',async()=>{
 const pages=[
  '松风质检板\n为 印 刷 巡 检 员 提 供 设 备 复 查 和 报 表\n入口 【凭证】',
  '处理流程\n01 值 班 交 接 查看 05 号机组与 PAGE-12 标签。\n02 结果归档 值班组长确认后移交。',
  '噪声限制\n超过 68 分贝持续满 6 分钟才报警。恢复后重新计时。',
  '抽样统计\n计划 250 件，复验 200 件，待验 50 件。\n复验件中有 14 件退检，退检率为 7%。\n复验为 0 时不计比例。'
 ].map((body,i)=>({page:i+1,text:'PAGE | 产品说明 / 发布稿\n'+body+'\n公开演示 / 版本 A '+(i+1)}));
 const run=(text,p=pages)=>planTurn(input(text,{sources:[{...file,pages:p}]}),remote());
 const {draft,message}=await run('请帮我建一个应用');
 assert.equal(draft.values.title,'松风质检板');
 assert.equal(draft.values.audience,'印刷巡检员');
 assert.match(draft.values.summary,/提供设备复查和报表/);
 assert.match(draft.values.body,/01 值班交接 查看 05 号机组与 PAGE-12[\s\S]+02 结果归档/);
 assert.doesNotMatch(draft.values.body,/发布稿|版本 A|【凭证】/);
 assert.match(message,/第 1 页.*脱敏/);
 for(const e of draft.evidence)assert.ok(pages[e.page-1].text.includes(e.quote));
 assert.match((await run('第 2 道工序由谁负责？')).message,/第 2 页.*值班组长/);
 const q=await run('68 分贝 6 分钟呢？70 分贝 5 分钟呢？69 分贝满 6 分钟呢？');
 assert.match(q.message,/不触发.*不触发.*：触发.*\n材料 1 第 3 页/);
 assert.doesNotMatch((await run('73 分贝 7 小时呢？')).message,/触发/);
 const ratio=await run('退检率如何计算？复验为零怎么办？');
 assert.match(ratio.message,/14 ÷ 200 = 7%[\s\S]*第 4 页[\s\S]*0 时不计/);
 for(const v of ['抽验 200 件','复验 180 件','复验 200 人','复验 200 件，复验 200 件']){
  const change=pages.map(p=>({...p,text:p.text.replace('复验 200 件',v)}));
  assert.doesNotMatch((await run('退检率如何计算？',change)).message,/÷/);
 }
 const zero=await run('整理成 App',[{page:1,text:'验收口径说明\n本页只列示例。\n未验数\n0'}]);
 assert.equal(zero.draft.values.title,'验收口径说明');
 assert.match(zero.draft.values.body,/未验数\n0/);
});

test('variable page counters normalize only at the margin and opposite metrics never supply a missing ratio',async()=>{
 const accepted='按送检件数计算合格率。\n示例为送检 50 件，合格 41 件。';
 const rejected='按送检件数计算不合格率。\n示例为送检 50 件，不合格 9 件。';
 const ask=async(text,description)=>{
  const pages=['工件检查台\n查看票据 PAGE-03 和批次 01。',description].map((body,i)=>({
   page:i+1,text:'PAGE 0'+(i+1)+' | 操作手册\n'+body+'\n附录 | 检查组 '+(i+1)
  }));
  return planTurn(input(text,{sources:[{...file,pages}]}),remote());
 };
 const both=rejected+'\n'+accepted;
 const {draft}=await ask(appTurn,both);
 assert.equal(draft.values.title,'工件检查台');
 assert.match(draft.values.body,/PAGE-03 和批次 01/);
 assert.doesNotMatch(draft.values.body,/操作手册|检查组/);
 const positive=await ask('合格率怎么算？',both);
 const negative=await ask('不合格率怎么算？',both);
 assert.match(positive.message,/41 ÷ 50 = 82%[\s\S]*第 2 页/);
 assert.doesNotMatch(positive.message,/不合格|9 ÷ 50/);
 assert.match(negative.message,/9 ÷ 50 = 18%[\s\S]*第 2 页/);
 assert.doesNotMatch(negative.message,/41 ÷ 50/);
 for(const other of [rejected,'送检 50 件，不合格 9 件，不合格率为 18%。','送检 50 件。\n送检件中有 9 件不合格，不合格率为 18%。']){
  const absent=await ask('合格率怎么算？',other);
  assert.match(absent.message,/没有找到/);
  assert.deepEqual(absent.check.refs,[]);
 }
 const insufficient=await ask('合格率怎么算？','合格率以送检数量为分母。\n'+rejected);
 assert.doesNotMatch(insufficient.message,/÷|不合格|18%/);
 assert.match(insufficient.message,/送检数量为分母/);
});

test('repeated split PDF margins cannot replace an attested heading or truncate its description',async()=>{
 const heading='巡查专刊 / 信息页',foot='公开样张 | 冬季版';
 const intro='白桦设施看板汇集报修单,供值班员';
 const pages=[
  '白桦设施\n看板\n为 值 班 员 查 看 待 办 工 单\n应用概览\n'+intro+'\n安排维修,生成派工单。后句不在摘要。\n03\n工单标识 WX-856。',
  '维修登记\n02\n开 始 检 查\n工单完成前不能关闭。\n01\n核对结论\n保存原始测量。'
 ].map((body,i)=>({page:i+1,text:'PAGE\n'+heading+'\n'+body+'\n'+foot+'\n'+(2-i)}));
 const sources=[{...file,pages}];
 const stages=[];
 const simulate=remote(async request=>{
  const {stage,pages}=payload(request);
  stages.push(stage);
  assert.doesNotMatch(JSON.stringify(pages),/专刊|样张/);
  return response(stage==='plan'?{action:'create',type:'ai_app'}:{
   values:{title:heading,summary:intro},evidence:[ref('title',heading,'S1',1),ref('summary',intro,'S1',1)]
  });
 });
 for(const run of [remote(),simulate]){
  const result=await planTurn(input('帮我快速维护这个AI APP资产',{sources}),run);
  const {values:v,evidence}=result.draft;
  assert.equal(v.title,'白桦设施看板');
  assert.equal(v.summary,intro+'安排维修,生成派工单。');
  assert.equal(v.audience,'值班员');
  assert.match(v.body,/WX-856[\s\S]+开始检查[\s\S]+不能关闭[\s\S]+核对结论/);
  assert.doesNotMatch(JSON.stringify(result.draft),/专刊|样张|PAGE/);
  assert.doesNotMatch(v.body,/^\d+$/m);
  for(const e of evidence)assert.ok(pages[e.page-1].text.includes(e.quote));
  assert.ok(evidence.some(e=>e.field==='summary'&&e.page===1&&e.quote.includes('\n安排维修')));
  assert.ok(evidence.some(e=>e.field==='body'&&e.page===1&&e.quote.includes('WX-856')));
  assert.ok(evidence.some(e=>e.field==='body'&&e.page===2&&e.quote.includes('不能关闭')));
 }
 assert.deepEqual(stages,['plan','draft']);
 const unnamed=await planTurn(input(appTurn,{sources:[{...file,pages:[
  {page:1,text:'PAGE\n'+heading+'\n使用场景\n按日期筛选申请。\n'+foot+'\n2'},
  {page:2,text:'PAGE\n'+heading+'\n核对步骤\n逐条复核申请。\n'+foot+'\n1'}
 ]}]}),remote());
 assert.ok(!unnamed.draft.values.title);
 assert.match(unnamed.message,/名称.*确认/);
});

test('labelled values and instructions are not page markers even when their values count down',async()=>{
 const pages=[
  '装配看板\n型号\n03\n核对批号 BX-017。\n样本数\n0\n步骤 01 核对来源。\n件数\n2',
  '操作说明\n分区编号\n02\n步骤 02 建立清单。\n步骤\n01\n准备工单。\n型号\n1'
 ].map((text,i)=>({page:i+1,text:'PAGE\n工艺手册 | 试用\n'+text}));
 const {draft}=await planTurn(input(appTurn,{sources:[{...file,pages}]}),remote());
 assert.equal(draft.values.title,'装配看板');
 assert.match(draft.values.body,/型号\n03\n核对批号 BX-017。\n样本数\n0\n步骤 01 核对来源。\n件数\n2/);
 assert.match(draft.values.body,/分区编号\n02\n步骤 02 建立清单。\n步骤\n01\n准备工单。\n型号\n1/);
});

test('an adjacent reverse index is redundant only alongside the same numbered contents entries',async()=>{
 const numbers='04\n03\n02\n01';
 const sections='01 采样\n02 质控\n03 整理\n04 复查';
 const run=async lines=>{
  const pages=[{page:1,text:'PAGE\n水文台账\n'+lines+'\n采样年份 2024 到 2026。\n样本数\n0'}];
  return (await planTurn(input(appTurn,{sources:[{...file,pages}]}),remote())).draft.values.body;
 };
 const body=await run('目录\n'+numbers+'\n'+sections);
 assert.ok(!body.includes(numbers));
 assert.ok(body.includes(sections));
 assert.match(body,/年份 2024 到 2026。\n样本数\n0/);
 assert.match(await run('目录\n'+numbers+'\n采样\n质控\n整理\n复查'),/目录\n04 03 02 01\n采样\n质控\n整理\n复查/);
 for(const block of ['倒计时\n'+numbers,'编号表\n'+numbers,'年份\n2026\n2025\n2024\n2023',numbers+'\n'+sections])
  assert.ok((await run(block)).includes(block));
});

test('an explicit ratio uses adjacent labelled counts only with both exact roles and units',async()=>{
 const rule='复检率为复检件数除以抽检件数。';
 const ask=async text=>(await planTurn(input('复检率是多少？先别保存。',{sources:[{...file,pages:[{page:3,text}]}]}),remote())).message;
 assert.match(await ask(rule+'抽检 20 件，复检 9 件。'),/9 ÷ 20 = 45%[\s\S]+第 3 页.*复检件数.*抽检 20 件/);
 for(const other of ['抽检 20 人，复检 9 件。','抽检 20 件，未复检 9 件。','抽检 0 件，复检 0 件。',
  '抽检 20 件，复检 9 件，复检 8 件。','抽检 20 件。\n复检 9 件。'])
  assert.doesNotMatch(await ask(rule+other),/÷|NaN|Infinity/);
 assert.doesNotMatch(await ask('未'+rule+'抽检 20 件，复检 9 件。'),/÷/);
});

test('a split PDF page counter distinguishes an imprint from repeated limits, codes and an audience',async()=>{
 const title='望潮测量台',imprint='北方试验室 · 内部展示';
 const source=(footer,role='现场测量员')=>({...file,pages:[
  title+'\n为 '+[...role].join(' ')+' 匹 配 仪 器，准 备 计 划',
  title+'帮助'+role+'按量程筛选仪器,导出清单。',
  '01 选择量程 内⻚选取 88 米。\n02 导出 保留编号 HW-229。\n合计\n0'
 ].map((line,i)=>({page:i+1,text:'仪器资料 / 交流会\n'+line+'\n'+footer+'\nPAGE\n'+(i+1)}))});
 for(const send of [undefined,async body=>{
  const {stage,pages}=payload(body);
  assert.doesNotMatch(JSON.stringify(pages),/北方试验室|PAGE|内⻚/);
  return response(stage==='plan'?{action:'create',type:'ai_app'}:
   {values:{title:imprint},evidence:[{field:'title',quote:imprint,source:'S1',page:2}]});
 }]){
  const doc=source(imprint);
  const {draft}=await planTurn(input(appTurn,{sources:[doc]}),remote(send));
  assert.equal(draft.values.title,title);
  assert.equal(draft.values.audience,'现场测量员');
  assert.equal(draft.values.summary,title+'帮助现场测量员按量程筛选仪器,导出清单。');
  assert.deepEqual(draft.evidence.filter(e=>e.field==='audience').map(e=>e.page),[1,2]);
  assert.match(draft.values.body,/内页选取 88 米/);
  assert.match(draft.values.body,/HW-229/);
  assert.match(draft.values.body,/合计\s*0/);
  assert.doesNotMatch(draft.values.body,/北方试验室|PAGE|内⻚/);
  for(const e of draft.evidence)assert.ok(doc.pages[e.page-1].text.includes(e.quote));
 }
 for(const note of ['保质期 24 个月','仅限本人使用','编码 TX-01','样品 · 不得转售']){
  const {draft}=await planTurn(input(appTurn,{sources:[source(note,'海图有限公司')]}),remote());
  assert.ok(!draft.values.audience);
  assert.ok(draft.values.body.includes(note));
  assert.doesNotMatch(draft.values.body,/PAGE/);
 }
});

test('labelled application metadata outranks a model swapping two true field quotes',async()=>{
 const name='合唱排练簿',summary='帮助领唱整理曲目和排练场次。';
 const sources=[{...file,pages:[{page:4,text:'AI APP 名称：'+name+'。用途：'+summary+'正文：补录迟到人数。'}]}];
 const calls=[];
 const simulate=remote(async request=>{
  const {stage}=payload(request);calls.push(stage);
  return response(stage==='plan'?{action:'create',type:'ai_app'}:{
   values:{title:summary,summary:name},evidence:[ref('title',summary,'S1',4),ref('summary',name,'S1',4)]
  });
 });
 for(const service of [remote(),simulate]){
  const {draft}=await planTurn(input('帮我维护这个资产',{sources}),service);
  assert.equal(draft.type,'ai_app');
  assert.equal(draft.values.title,name);
  assert.equal(draft.values.summary,summary);
  assert.ok(draft.evidence.some(e=>e.field==='title'&&e.quote.includes(name)&&!e.quote.includes(summary)));
  assert.ok(draft.evidence.some(e=>e.field==='summary'&&e.quote.includes(summary)&&!e.quote.includes(name)));
 }
 assert.deepEqual(calls,['plan','draft']);
});

test('conflicting labelled candidates never make a hybrid app, repeated labels are harmless',async()=>{
 const first='应用名称：潮汐图册。用途：比较潮位。正文：选择日期。';
 const second='应用名称：浪高计。用途：统计浪高。正文：导入数据。';
 for(const pages of [[first,second],[first+second],[first,first.replace('比较潮位','标注温度')]]){
  const sources=[{...file,pages:pages.map((text,i)=>({page:i+1,text}))}];
  const r=await planTurn(input(appTurn,{sources}),remote());
  assert.equal(r.draft,undefined);
  assert.match(r.message,/多个|不一致/);
 }
 const {draft}=await planTurn(input(appTurn,{sources:[{...file,pages:[{page:1,text:first},{page:2,text:first}]}]}),remote());
 assert.equal(draft.values.title,'潮汐图册');
 assert.equal(draft.values.summary,'比较潮位。');
});

test('quantity evidence binds the exact object, unit and page without inferring missing or conflicting counts',async()=>{
 const calls=[];
 const ask=async(text,rows)=>planTurn(input(text,{sources:[{...file,pages:rows.map((text,i)=>({page:3+i,text}))}]}),
  remote(async body=>{calls.push(body);return response({action:'create',type:'ai_app'});}));
 const rows=['旧白灯 8 台。白灯 7 箱。黑灯 3 台。','正文：白灯 0 台。'];
 const result=await ask('白灯有多少台？先别保存。',rows);
 assert.match(result.message,/材料 1 第 4 页 · 正文:白灯 0 台/);
 assert.deepEqual(result.check.refs,[{source:'S1',page:4}]);
 assert.equal(result.draft,undefined);
 const multiple=await ask('请问白灯总共有几台',rows.concat('白灯：4 台。'));
 assert.match(multiple.message,/不一致/);
 assert.deepEqual(multiple.check.refs,[]);
 for(const data of [rows.slice(0,1),['白灯没有 8 台。'],['白灯 2 到 4 台。'],['白灯 8 台。白灯 3 台。']]){
  const absent=await ask('白灯有多少台？',data);
  assert.deepEqual(absent.check.refs,[]);
  assert.doesNotMatch(absent.message,/\d/);
  assert.equal(absent.draft,undefined);
 }
 assert.equal(calls.length,0);
});
