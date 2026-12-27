import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {contentFrom} from '../dist/assets/model.js';
import {assetStore} from '../dist/assets/store.js';

const origin='https://relationships.test';
const evidence='受理退款时调用退款查询';
const valid={candidate:1,kind:'calls',evidence};

test('Ark adapter sends the previewed payload and refuses redirects or non-JSON responses',async()=>{
 const {relationshipArk}=await import('../dist/knowledge/relationship-model.js');
 assert.equal(relationshipArk({}),undefined);
 assert.equal(relationshipArk({ARK_API_KEY:'mock',ADS_RELATIONSHIP_AI:'0'}),undefined);
 const input={excerpts:[evidence],candidates:[{candidate:1,title:'退款查询',type:'tool',summary:'说明'}]};
 let answer=JSON.stringify([valid]);
 const {transport}=relationshipArk({ARK_API_KEY:'mock'},async(url,options)=>{
  assert.equal(url,'https://ark.cn-beijing.volces.com/api/v3/responses');
  assert.equal(options.redirect,'error');
  const body=JSON.parse(options.body);
  assert.deepEqual(JSON.parse(body.input[1].content),input);
  assert.ok(!options.body.includes('mock'));
  return Response.json({output:[{content:[{type:'output_text',text:answer}]}]});
 });
 const signal=AbortSignal.timeout(2000);
 assert.deepEqual(await transport(input,signal),[valid]);
 answer='invalid';
 await assert.rejects(()=>transport(input,signal));
});

async function fixture(t,configured=true){
 const db=await openDb({dataDir:'memory://'});
 const requests=[];
 const options={intervalMs:0,timeoutMs:500,transport:async(input,signal)=>{
  requests.push(input);
  return state.model(input,signal);
 }};
 const state={model:()=>[valid]};
 const app=createApp(db,{origin,relationshipAI:configured?options:undefined});
 t.after(async()=>{await app.close();await db.close();});
 async function makeAccount(nickname){
  const result=await app.inject({url:'/register',method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},
   payload:new URLSearchParams({user_code:'Test_'+nickname,email:nickname+'@example.test',password:randomUUID(),nickname}).toString()});
  const cookie=result.headers['set-cookie'].split(';')[0];
  const get=url=>app.inject({url,headers:{cookie}});
  const csrf=(await get('/workspace/new')).body.match(/name="csrf" value="([^"]+)"/)[1];
  const post=(url,data)=>app.inject({url,headers:{cookie,origin},method:'POST',payload:{csrf,...data}});
  const id=(await db.query('SELECT id FROM users WHERE nickname=$1',[nickname])).rows[0].id;
  const make=(title,body,publish=true,extra={})=>assetStore(db).create(id,'skill',{
   ...contentFrom('skill',{title,body,summary:'说明',topic:'office'}),...extra
  },'private',publish);
  return {id,make,get,post};
 }
 const a=await makeAccount('owner'),b=await makeAccount('other');
 const target=await b.make('退款查询','候选正文不外发');
 const asset=await a.make('售后助手 | Support',evidence);
 const url='/workspace/'+asset,endpoint=url+'/relationship-ai';
 const consent='/workspace/chats/consent';
 const {account,revision:base}=(await a.get(consent)).json();
 const {revision}=(await a.post(consent,{account,revision:base,scope:'account-ai',enabled:true,protocol:2})).json();
 const call=(action,data={})=>a.post(endpoint,{action,account,revision,...data});
 const ok=async(action,data)=>{
  const response=await call(action,data);
  assert.equal(response.statusCode,200,response.body.slice(-180));
  return response.json();
 };
 const status=async()=>{
  const r=await a.get(endpoint);
  assert.equal(r.statusCode,200,'owner has private suggestion controls');
  return r.json();
 };
 const save=async(body,action='publish',other={})=>{
  const current=(await assetStore(db).owned(a.id,asset))[0];
  const r=await a.post(url,{version:String(current.version),title:'售后助手 | Support',summary:'说明',topic:'office',action,body,...other});
  assert.equal(r.statusCode,303,r.body.slice(-180));
 };
 const queue=async(scope='public')=>{
  const {token}=await ok('preview',{scope});
  assert.ok(token);
  return ok('analyze',{token,scope,authorize:'1'});
 };
 const work=async()=> (await import('../dist/knowledge/relationship-queue.js')).processRelationshipJob(db,options);
 const links=async()=>(await db.query('SELECT * FROM asset_links')).rows;
 return {a,b,app,db,asset,target,url,endpoint,call,ok,status,save,queue,work,links,requests,state,options};
}

test('account consent gates manual and automatic analysis and revocation cancels queued work',async t=>{
 const {a,call,ok,queue,status,work,requests}=await fixture(t);
 assert.equal((await call('enable',{revision:'old'})).statusCode,403);
 await ok('enable');await queue();
 const path='/workspace/chats/consent';
 const {account,revision}=(await a.get(path)).json();
 assert.equal((await a.post(path,{protocol:2,account,revision,scope:'account-ai',enabled:false})).statusCode,200);
 assert.equal((await status()).enabled,false);
 assert.equal((await call('enable')).statusCode,403);
 assert.equal((await call('preview',{scope:'public'})).statusCode,403);
 await work();assert.equal(requests.length,0);
});

test('no opt-in, no job; enable applies only to material public saves, even with an inline reference',async t=>{
 const {app,a,b,db,asset,target,url,endpoint,status,save,call,ok,work,requests,links}=await fixture(t);
 await save('尚未授权，'+evidence);
 assert.equal((await status()).enabled,false);
 assert.equal((await app.inject({url:endpoint})).statusCode,403);
 assert.equal((await b.get(endpoint)).statusCode,404);
 assert.equal((await b.post(endpoint,{action:'enable'})).statusCode,404);
 assert.equal((await call('enable',{csrf:'invalid'})).statusCode,403);
 await work();assert.equal(requests.length,0);
 await ok('enable');
 await a.get(url);await work();assert.equal(requests.length,0);
 await save('尚未授权，'+evidence);await work();assert.equal(requests.length,0);
 await save('工作稿。'+evidence,'save-draft');await work();assert.equal(requests.length,0);
 const body='受理退款时调用[[退款查询]]。';
 await save(body,'publish',{tags:'甲,乙'});
 await save(body,'publish',{tags:'乙,甲'});
 await Promise.all([work(),work()]);
 assert.equal(requests.length,1);
 assert.deepEqual(requests[0].candidates,[{candidate:1,title:'退款查询',type:'skill',summary:'说明'}]);
 assert.ok(requests[0].excerpts.includes(evidence));
 const {pending}=await status();
 assert.equal(pending.length,1);
 assert.equal(pending[0].evidence,evidence);
 assert.equal(pending[0].kind,'calls');
 assert.equal(pending[0].target,target);
 assert.deepEqual(await links(),[]);
 for(const path of ['/assets/'+asset,'/discovery-focus/'+asset,'/api/v1/assets/'+asset]){
  const r=await app.inject({url:path});assert.equal(r.statusCode,200);
  assert.doesNotMatch(r.body,/待确认|data-pending-relations|"calls"/);
  assert.ok(!r.body.includes(pending[0].id));
 }
 const {id}=pending[0];
 assert.equal((await b.post(endpoint,{id,action:'confirm'})).statusCode,404);
 assert.equal((await call('confirm',{id,csrf:'bad'})).statusCode,403);
 assert.equal((await call('confirm',{id,kind:'forged'})).statusCode,400);
 await ok('confirm',{id,shared:'1',target:asset});
 await ok('confirm',{id});
 const [confirmed]=await links();
 assert.equal(confirmed.shared,false);
 assert.equal(confirmed.src,'a:'+asset);
 assert.equal(confirmed.dst,'a:'+target);
 assert.equal(confirmed.kind,'calls');
 const {groups}= (await a.get('/discovery-focus/'+asset)).json();
 assert.equal(groups.length,1);
 assert.deepEqual(groups[0].edges.map(e=>e.kind).sort(),['calls','inline']);
 assert.equal((await status()).pending.length,0);
 await save('流程已调整');assert.equal((await status()).review.length,1);
 await ok('review',{id});assert.equal((await status()).review.length,0);
 assert.equal((await links()).length,1);
 assert.equal((await a.post(url+'/knowledge',{action:'unlink',to:'a:'+target,kind:'calls'})).statusCode,303);
 await save(body);await work();await work();
 assert.equal((await status()).pending.length,0);
 assert.equal((await links()).length,0);
 const rows=(await db.query('SELECT * FROM relationship_suggestions')).rows;
 assert.ok(!JSON.stringify(rows).includes(evidence));
});

test('model cannot forge a target, direction, type, a quote or its meaning; ignored evidence survives reformatting',async t=>{
 const {status,ok,work,queue,state,save,requests}=await fixture(t);
 await save(evidence+'。退款查询只是一个示例。其他阶段调用工具。');
 state.model=()=>[
  {...valid,candidate:2},{...valid,kind:'unknown'},{...valid,evidence:'退款查询只是一个示例'},
  {...valid,evidence:'其他阶段调用工具'},{...valid,evidence:'伪造调用退款查询'},
  {...valid,direction:'in'},{...valid,kind:'depends'},valid,valid
 ];
 await queue();await queue();await work();await work();
 assert.equal(requests.length,1);
 const {pending}=await status();
 assert.equal(pending.length,1);
 assert.equal(pending[0].kind,'calls');
 await ok('ignore',{id:pending[0].id});
 await ok('enable');
 await save(evidence,'publish',{tags:'一,二',bodyHtml:'<p>受理退款时 <strong>调用</strong> 退款查询。</p>'});
 await work();assert.equal((await status()).pending.length,0);
 assert.equal(requests.length,1,'ignored evidence excluded before dispatch');
 await save('退款查询调用售后助手。不要调用退款查询。退款查询。调用其他工具并展示退款查询。');
 await work();assert.equal(requests.length,1);
});

test('one-time consent binds a saved working excerpt, parsed attachment or document; no files, secrets or stale grants',async t=>{
 const {app,a,db,asset,target,status,ok,call,work,requests}=await fixture(t);
 const hidden=await a.make('私人目标','私密正文',false);
 const file={id:randomUUID(),name:'原始文件名.txt',size:10,objectKey:'私有路径',access:'private'};
 const body=[evidence,'调用[[私人目标]]','调用退款查询 hello@example.test','调用退款查询 138-0000-1234',
  '调用退款查询 https://storage.example.test/a?Signature=SECRET','调用退款查询 token=123456','调用退款查询 sk-exampleexampleexample'].join('。');
 await assetStore(db).update(a.id,asset,1,{...contentFrom('skill',{title:'工作稿',body}),attachment:file},'private',false);
 await db.query('INSERT INTO knowledge_files VALUES($1,$2,$3,false)',[asset,file.id,'文件内调用退款查询。文件中的隐私']);
 const doc=randomUUID();
 await db.query('INSERT INTO asset_documents(id,asset_id,title,body) VALUES($1,$2,$3,$4)',[doc,asset,'计划','文档内调用退款查询']);
 assert.equal((await status()).scopes.length,4);
 await work();assert.equal(requests.length,0);
 const scope='working';
 assert.equal((await call('analyze',{scope,authorize:'1'})).statusCode,409);
 const preview=await ok('preview',{scope});
 assert.deepEqual(preview.input.excerpts,[evidence]);
 const {token}=preview;
 assert.equal((await call('analyze',{scope,token})).statusCode,403);
 assert.equal((await call('analyze',{scope:'file:'+file.id,token,authorize:'1'})).statusCode,409);
 await work();assert.equal(requests.length,0);
 await ok('analyze',{scope,token,authorize:'1'});
 await work();assert.deepEqual(requests,[preview.input]);
 assert.equal((await call('analyze',{scope,token,authorize:'1'})).statusCode,409);
 assert.equal((await call('preview',{scope:'file:'+randomUUID()})).statusCode,404);
 const f=await ok('preview',{scope:'file:'+file.id});
 assert.deepEqual(f.input.excerpts,['文件内调用退款查询']);
 await ok('analyze',{scope:'file:'+file.id,token:f.token,authorize:'1'});
 await work();assert.deepEqual(requests[1],f.input);
 const d=await ok('preview',{scope:'doc:'+doc});
 assert.deepEqual(d.input.excerpts,['文档内调用退款查询']);
 await ok('analyze',{scope:'doc:'+doc,token:d.token,authorize:'1'});
 await db.query('DELETE FROM asset_documents WHERE id=$1',[doc]);
 await work();assert.equal(requests.length,2);
 assert.doesNotMatch(JSON.stringify(requests),/原始文件名|私有|私人目标|计划|隐私|SECRET|example|token|0000/);
 for(const id of [hidden,target,asset,file.id])assert.ok(!JSON.stringify(requests).includes(id));
 assert.doesNotMatch((await app.inject({url:'/assets/'+asset})).body,/文件内|工作稿|原始文件名/);
});

test('withdrawals, target changes, cancel and disable invalidate queued jobs, in-flight writes and previews',async t=>{
 const {db,asset,target,status,ok,call,queue,work,state,requests,save}=await fixture(t);
 await ok('enable');await queue();await ok('cancel');
 await work();assert.equal(requests.length,0);
 const {token}=await ok('preview',{scope:'public'});
 await ok('disable');await ok('enable');
 assert.equal((await call('analyze',{scope:'public',token,authorize:'1'})).statusCode,409);
 for(const change of ['disable','cancel','version','hidden']){
  const entered=Promise.withResolvers(),ready=Promise.withResolvers();
  state.model=()=>{entered.resolve();return ready.promise;};
  await queue();
  const task=work();await entered.promise;
  await work(); // A busy lease cannot be claimed by another worker.
  if(change==='version')await save(evidence+'。更新版本。');
  else if(change==='hidden')await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[target]);
  else {await ok(change);await ok('enable');}
  ready.resolve([valid]);await task;
  assert.deepEqual((await status()).pending,[]);
  assert.equal((await db.query("SELECT * FROM relationship_suggestions WHERE state='pending'")).rows.length,0);
 }
 await db.query('UPDATE assets SET hidden_at=NULL WHERE id=$1',[target]);
 state.model=()=>[valid];await queue();await work();
 const [item]=(await status()).pending;
 await db.query('UPDATE assets SET published_revision_id=NULL WHERE id=$1',[target]);
 assert.deepEqual((await status()).pending,[]);
 assert.equal((await call('confirm',{id:item.id})).statusCode,409);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[asset]);
 assert.equal((await call('preview',{scope:'public'})).statusCode,404);
});

test('timeout and transport errors are retryable only by choice; confirmation preserves a pre-existing shared link',async t=>{
 const {a,db,url,target,status,ok,queue,work,state,requests,links,options}=await fixture(t);
 options.timeoutMs=30;state.model=()=>new Promise(()=>{});
 await queue();await work();assert.equal((await status()).status,'failed');
 await work();assert.equal(requests.length,1);
 state.model=()=>{throw Error('private body')};
 await queue();await work();assert.equal((await status()).status,'failed');
 assert.ok(!JSON.stringify((await db.query('SELECT * FROM relationship_jobs')).rows).includes('private body'));
 state.model=()=>[valid];
 await queue();await work();
 const [item]=(await status()).pending;
 assert.equal((await a.post(url+'/knowledge',{action:'link',to:'a:'+target,kind:'depends',shared:'1'})).statusCode,303);
 await ok('confirm',{id:item.id,kind:'depends'});
 assert.equal((await links()).length,1);
 assert.equal((await links())[0].shared,true);
});

test('missing configuration does not block publishing or enable external requests',async t=>{
 const {save,status,call}=await fixture(t,false);
 await save(evidence+'。');
 assert.equal((await status()).configured,false);
 assert.equal((await call('enable')).statusCode,503);
});

test('short credentials, contacts and unrelated clauses are not sent in evidence or candidate summaries',async t=>{
 const {b,ok,save,work,requests}=await fixture(t);
 await b.make('发票查询','说明',true,{summary:'开票，PIN 1234'});
 await b.make('订单查询','说明',true,{summary:'订单，飞书号 wangli'});
 await ok('enable');
 for(const body of ['调用退款查询，PIN 1234','调用退款查询，飞书号 wangli','ＰＩＮ １２３４ 调用退款查询','飞书号 wangli 调用退款查询']){
  await save(body);await work();
 }
 await save('无关记录，调用发票查询。调用订单查询。');
 await work();
 assert.equal(requests.length,1);
 assert.deepEqual(requests[0].excerpts.sort(),['调用发票查询','调用订单查询']);
 assert.deepEqual(requests[0].candidates.map(c=>c.summary),['','']);
});

const accessCodes=[
 ['订单查询','通行码 ABCD'],
 ['发票查询','Passphrase bluebird'],
 ['物流查询','Access code QZXT'],
 ['余额查询','PIN 123'],
 ['库存查询','暗号青鸟']
];

test('automatic analysis skips public titles and excerpts containing credentials or contact details',async t=>{
 const {b,ok,save,work,requests}=await fixture(t);
 const unsafe=[
  ...accessCodes.map(([title,code])=>title+' '+code),
  '物流工具 Ｐａｓｓ－Ｐｈｒａｓｅ bird','票务查询 登录码 AXY','工单查询 Security code JKL',
  '采购工具 微 信 号 alix','售后查询 WXID qwer','订单管理 Skype lily'
 ];
 for(const title of unsafe)await b.make(title,'说明');
 const safe='Access Report';
 await b.make(safe,'说明');
 await ok('enable');
 const body=unsafe.map(title=>'调用'+title).join('。');
 await save(body);await work();
 assert.deepEqual(requests,[]);
 await save(body+'。调用'+safe);await work();
 assert.deepEqual(requests,[{excerpts:['调用'+safe],candidates:[{candidate:1,title:safe,type:'skill',summary:'说明'}]}]);
});

test('only verified context reaches the model, never free-form access codes',async t=>{
 const {ok,save,work,requests,status}=await fixture(t);
 await ok('enable');
 for(const [,prefix] of accessCodes){
  await save(prefix+' 调用退款查询');await work();
 }
 await save(evidence);
 await work();
 assert.deepEqual(requests,[{excerpts:[evidence],candidates:[{candidate:1,title:'退款查询',type:'skill',summary:'说明'}]}]);
 assert.deepEqual((await status()).pending.map(p=>p.evidence),[evidence]);
});

test('fixed runtime contexts preserve verbatim calls without allowing arbitrary prefixes',async t=>{
 const {b,ok,save,work,requests,status,state}=await fixture(t);
 const quotes=['运行时','执行时','启动时','初始化时'].map(phase=>phase+'调用退款查询');
 await b.make('业务查询一','说明');
 await ok('enable');
 state.model=input=>[{...valid,evidence:input.excerpts[0]}];
 for(const quote of quotes){
  await save('通行码 ABCD 运行时调用业务查询一。'+quote+'。');
  await work();
  assert.deepEqual((await status()).pending.map(p=>p.evidence),[quote]);
 }
 assert.deepEqual(requests.map(input=>input.excerpts),quotes.map(quote=>[quote]));
});

test('only verified summaries reach the model, retaining valid public targets',async t=>{
 const {b,ok,save,work,requests}=await fixture(t);
 for(const [title,summary] of accessCodes)await b.make(title,'说明',true,{summary});
 await ok('enable');
 await save(accessCodes.map(([title])=>'调用'+title).join('。'));
 await work();
 assert.equal(requests.length,1);
 const {candidates,excerpts}=requests[0];
 assert.deepEqual(candidates.map(c=>c.title).sort(),accessCodes.map(([title])=>title).sort());
 assert.deepEqual(excerpts.sort(),accessCodes.map(([title])=>'调用'+title).sort());
 assert.deepEqual(candidates.map(c=>c.summary),accessCodes.map(()=>''));
});

test('automatic analysis distinguishes a question from a statement with the same words',async t=>{
 const {ok,save,work,requests,status,state}=await fixture(t);
 await ok('enable');
 const quote='调用退款查询';
 state.model=()=>[{...valid,evidence:quote}];
 await save(quote+'？');await work();
 assert.equal(requests.length,0);
 await save(quote+'。');await work();
 assert.equal(requests.length,1);
 assert.deepEqual(requests[0].excerpts,[quote]);
 assert.deepEqual((await status()).pending.map(p=>p.evidence),[quote]);
 await save(quote+'?');await work();
 assert.deepEqual((await status()).pending,[]);
 assert.equal(requests.length,1);
});

test('questions, negations and longer Chinese names do not establish calls',async t=>{
 const {ok,save,work,requests,status,state}=await fixture(t);
 await ok('enable');
 state.model=input=>[{...valid,evidence:input.excerpts[0]}];
 const invalid=['能否调用退款查询？','调用退款查询？','调用退款查询?','能否调用退款查询','调用退款查询吗',
  '调用退款查询不可行','调用退款查询，已取消','调用退款查询器','调用退款查询系统','如果调用退款查询'];
 const previews=[];
 for(const body of invalid){
  await save(body);await work();
  if((await status()).pending.length)previews.push(body);
 }
 assert.deepEqual(previews,[]);
 assert.equal(requests.length,0);
 await save('受理退款时调用《退款查询》。');await work();
 assert.equal((await status()).pending.length,1);
});

test('manually creating the proposed edge dismisses it even if later unlinked',async t=>{
 const {a,target,url,queue,work,status}=await fixture(t);
 await queue();await work();
 assert.equal((await status()).pending.length,1);
 for(const action of ['link','unlink']){
  const response=await a.post(url+'/knowledge',{action,to:'a:'+target,kind:'calls'});
  assert.equal(response.statusCode,303);
  assert.equal((await status()).pending.length,0);
 }
});

test('a finished automatic job cannot be billed twice; pending evidence survives a format-only save',async t=>{
 const {ok,save,queue,work,requests,status}=await fixture(t);
 await ok('enable');
 await save(evidence+'。其他内容。');
 await work();await queue();await work();
 assert.equal(requests.length,1);
 await save(evidence+'。其他内容。','publish',{tags:'乙,甲'});
 assert.equal((await status()).pending.length,1);
 await queue();await work();
 assert.equal(requests.length,1,'format-only save must not invalidate completed analysis');
 await save('受理退款时 调用 退款查询。其他内容。');
 await queue();await work();
 assert.equal(requests.length,1,'spacing alone is not new evidence');
});

test('format-only saves during automatic analysis use the latest equivalent evidence exactly once',async t=>{
 const {ok,save,queue,work,state,requests,status}=await fixture(t);
 const entered=Promise.withResolvers(),ready=Promise.withResolvers();
 state.model=()=>{entered.resolve();return ready.promise;};
 await ok('enable');
 await save(evidence+'。其他内容。');
 const task=work();await entered.promise;
 const reformatted='受理退款时 调用 退款查询';
 await save(reformatted+'。其他内容。');
 ready.resolve([valid]);await task;
 assert.equal((await status()).status,'done');
 assert.deepEqual((await status()).pending.map(item=>item.evidence),[reformatted]);
 await queue();await work();
 assert.equal(requests.length,1);
});

test('format-only saves cannot mask a changed candidate during automatic analysis',async t=>{
 const {b,db,target,ok,save,work,state,status}=await fixture(t);
 const entered=Promise.withResolvers(),ready=Promise.withResolvers();
 state.model=()=>{entered.resolve();return ready.promise;};
 await ok('enable');
 await save(evidence+'。其他内容。');
 const task=work();await entered.promise;
 await save(evidence+'。其他内容。','publish',{tags:'甲'});
 await assetStore(db).update(b.id,target,1,contentFrom('skill',{title:'退款查询',topic:'office',summary:'说明',body:'新版说明'}),'private',true);
 ready.resolve([valid]);await task;
 assert.equal((await status()).status,'cancelled');
 assert.equal((await db.query('SELECT * FROM relationship_suggestions')).rows.length,0);
});

test('disabling removes pending suggestions but fresh consent can reanalyze the same version',async t=>{
 const {ok,call,queue,work,requests,status}=await fixture(t);
 await ok('enable');await queue();await work();
 const [first]=(await status()).pending;
 const {token}=await ok('preview',{scope:'public'});
 await ok('disable');await ok('enable');await work();
 assert.deepEqual((await status()).pending,[]);
 assert.equal(requests.length,1);
 assert.equal((await call('analyze',{scope:'public',token,authorize:'1'})).statusCode,409);
 await queue();await work();
 assert.equal(requests.length,2);
 const [second]=(await status()).pending;
 assert.notEqual(second.id,first.id);
 assert.equal(second.evidence,first.evidence);
});

test('ten public candidates, three results at most, no retries after an expired lease',async t=>{
 const {b,state,save,queue,work,requests,status,db}=await fixture(t);
 const names=Array.from('甲乙丙丁戊己庚辛壬癸子丑',n=>'售后工具'+n);
 for(const name of names)await b.make(name,'说明');
 await save(names.map(n=>'调用'+n).join('。'));
 state.model=input=>input.candidates.map(c=>({candidate:c.candidate,kind:'calls',evidence:'调用'+c.title}));
 await queue();
 await db.query("UPDATE relationship_jobs SET state='running',lease_until=now()-interval '1 minute'");
 await work();assert.equal((await status()).status,'failed');assert.equal(requests.length,0);
 await queue();await work();
 assert.equal(requests[0].candidates.length,10);
 assert.equal((await status()).pending.length,3);
});

test('upgrading a legacy preference requires a fresh automatic analysis opt-in',async t=>{
 const {a,db,ok,status,save,work,requests}=await fixture(t);
 const path='/workspace/chats/consent';
 const read=async()=> (await a.get(path)).json();
 const change=async enabled=>{
  const {account,revision}=await read();
  const result=await a.post(path,{account,revision,scope:'account-ai',enabled,protocol:2});
  assert.equal(result.statusCode,200);
  return result.json().revision;
 };
 await ok('enable');
 await db.query("UPDATE assistant_requests SET result=result-'scope' WHERE owner_id=$1 AND op='consent'",[a.id]);
 assert.equal((await read()).state,'unset');
 await save('旧授权。'+evidence);await work();assert.equal(requests.length,0);
 const revision=await change(true);
 assert.equal((await status()).enabled,false);
 await save('首次扩大授权。'+evidence);await work();assert.equal(requests.length,0);
 await ok('enable',{revision});
 await read();await read();
 assert.equal((await status()).enabled,true);
 await change(true);
 assert.equal((await status()).enabled,true);
 await save('主动开启。'+evidence);await work();assert.equal(requests.length,1);
 await save('队列等待。'+evidence);
 await change(false);await change(true);
 await work();assert.equal(requests.length,1);
 assert.equal((await status()).enabled,false);
});
