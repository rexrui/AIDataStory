import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {sessionToken,csrfFor} from '../dist/identity/security.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {choose} from '../dist/assets/chat-consent.js';
import {register} from '../dist/assets/extract-skill.js';
import {similar} from '../dist/assets/extract-match.js';
import {mask,review,segments} from '../dist/assets/extract-review.js';

const pages=[{page:61,text:'客户：蓝莓集团，报价 34 万元，负责人：李松，凭证：sk-abcdefgh12345678。对齐周期并计算差异。'},
 {page:72,text:'复核实际变化，记录下一项行动。'}];
const methods=['诊断','复盘'].map((title,i)=>({title,purpose:'对照销售变动',input:'两个周期数据',output:'变动分析',checks:'样本一致',limits:'同期',
 steps:[{page:pages[i].page,quote:i?'复核实际变化':'对齐周期并计算差异',action:i?'记录下一项':'比对两期差异'}]}));
const trial={industry:'园艺',input:'播种 20 株，成活 18 株',steps:['统计成活率为九成'],output:'减少两株',confirmed:true};

test('redaction, original numbering, boundaries and evidence checks',()=>{
 const [first]=segments(pages);
 assert.equal(first.page,61);
 assert.doesNotMatch(segments([{page:1,text:'客户：靛蓝商户，负责人：李松'},{page:2,text:'李松在靛蓝商户核对'}])[1].text,/李松|靛蓝商户/);
 assert.doesNotMatch(first.text,/蓝莓|34|李松|abcdef/);
 assert.doesNotMatch(mask('电话:13800138000, a@example.test, 甲方：样本厂，AKIA0123456789ABCDEF'),/1380|@|样本厂|AKIA/);
 assert.equal(segments([{page:61,text:'蓝'.repeat(60000)}])[0].text.length,60000);
 for(const bad of [[{page:2,text:'蓝'.repeat(60001)}],[first,first],[],Array.from({length:61},(_,i)=>({page:i+1,text:'页'}))])assert.throws(()=>segments(bad));
 assert.deepEqual(review(methods[0],segments(pages),trial),[]);
 for(const change of [{checks:''},{steps:[]},{input:''},{steps:[{...methods[0].steps[0],page:72}]},{steps:[{...methods[0].steps[0],quote:'虚构证据'}]}])
  assert.ok(review({...methods[0],...change},segments(pages),trial).length);
});

test('one-shot consent, scoped candidates, private corrections and atomic retries',async t=>{
 const db=await openDb({dataDir:'memory://'}),app=Fastify(),store=identityStore(db);
 const oldKey=process.env.ARK_API_KEY,original=globalThis.fetch;
 t.after(async()=>{globalThis.fetch=original;if(oldKey===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=oldKey;await app.close();await db.close();});
 process.env.ARK_API_KEY='test-only';
 app.register(formbody);
 register(app,db,async req=>{
  const token=sessionToken(req.headers.cookie);
  return {actor:await store.actor(token),token,csrf:csrfFor(token)};
 });
 const client=async name=>{
  const token=await store.register(name+'@example.test',name,'fixture',name);
  const headers={cookie:'ads_session='+token},csrf=csrfFor(token);
  const send=(path,data)=>app.inject({url:'/workspace/extract'+path,headers,method:data?'POST':'GET',payload:data?{csrf,...data}:undefined});
  return {id:(await store.actor(token)).id,send,headers,csrf};
 };
 const a=await client('sample_a'),other=await client('sample_b');
 const calls=[];
 globalThis.fetch=async(_url,init)=>{
  calls.push(JSON.parse(init.body));
  return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify({methods})}]}]});
 };
 const post=async(path,body)=>{
  const r=await a.send(path,body);
  assert.equal(r.statusCode,200,r.body);
  return r.json();
 };
 const upload={source:'private-id',version:'v1',pages,checked:true};
 const form=await app.inject({url:'/workspace/extract',method:'POST',headers:{...a.headers,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({...upload,csrf:a.csrf,pages:JSON.stringify(pages)}).toString()});
 assert.equal(form.statusCode,303);
 assert.equal(form.headers.location,'/workspace?assistant=1');
 assert.equal((await app.inject('/workspace/extract')).headers.location,'/workspace?assistant=1');
 const deniedTicket=await post('/preview',upload);
 assert.equal((await a.send('/generate',{ticket:deniedTicket.ticket,consent:true})).statusCode,403);
 await choose(db,a.id,true);
 assert.equal((await a.send('/preview',{...upload,csrf:'bad'})).statusCode,403);
 assert.equal((await a.send('/preview',{...upload,checked:false})).statusCode,400);
 const flow='5204f612-5547-4cb7-b299-e96785fcd134';
 const first=await post('/preview',{...upload,flow});
 const independent=await post('/preview',{...upload,flow:'6ca09390-dc28-4924-82ec-67df18ca34c2'});
 const second=await post('/preview',{...upload,flow,pages:pages.slice(1)});
 assert.equal((await a.send('/generate',{ticket:first.ticket,consent:true})).statusCode,409);
 assert.equal((await other.send('/cancel',{ticket:second.ticket})).statusCode,409);
 await post('/cancel',{ticket:second.ticket});
 assert.equal((await a.send('/generate',{ticket:second.ticket,consent:true})).statusCode,409);
 assert.equal(calls.length,0);
 await post('/generate',{ticket:independent.ticket,consent:true});
 assert.equal((await a.send('/generate',{ticket:independent.ticket,consent:true})).statusCode,409);
 assert.equal(calls.length,1);
 calls.length=0;
 const denied=await post('/preview',upload);
 assert.equal((await a.send('/generate',{ticket:denied.ticket,consent:false})).statusCode,403);
 assert.equal((await a.send('/generate',{ticket:denied.ticket,consent:true})).statusCode,409);
 assert.equal(calls.length,0);
 const generate=async info=>{
  const {ticket,pages}=await post('/preview',info);
  const body={ticket,consent:true};
  assert.equal((await other.send('/generate',body)).statusCode,409);
  const result=await post('/generate',body);
  assert.equal((await a.send('/generate',body)).statusCode,409);
  assert.deepEqual(JSON.parse(calls.at(-1).input[1].content),{pages});
  assert.doesNotMatch(JSON.stringify(calls.at(-1)),/private-id|蓝莓|李松|abcdef/);
  return result;
 };
 const {batch,methods:items}=await generate(upload);
 assert.equal(items.length,2);
 const count=async()=>Number((await db.query('SELECT count(*) FROM assets')).rows[0].count);
 assert.equal(await count(),0);
 const save={batch,index:0,method:items[0],trial,confirmed:true};
 assert.equal((await other.send('/save',save)).statusCode,409);
 assert.equal((await a.send('/save',{...save,confirmed:false})).statusCode,400);
 const [one,two]=await Promise.all([post('/save',save),post('/save',save)]);
 assert.ok(one.assetId);
 assert.equal(one.assetId,two.assetId);
 assert.equal(await count(),1);
 assert.equal((await other.send('/draft/'+one.id)).statusCode,404);
 const [asset]=await assetStore(db).owned(a.id,one.assetId);
 assert.equal(asset.published_revision_id,null);
 assert.doesNotMatch(JSON.stringify(asset.content),/private-id|蓝莓|对齐周期|园艺|复盘/);
 const pending=await post('/save',{...save,index:1,method:items[1],trial:{...trial,output:'负责人：王某'}});
 assert.ok(pending.missing.length&&!pending.assetId);
 assert.equal(await count(),1);
 const reopen=async()=> (await a.send('/draft/'+pending.id)).json();
 const x=await reopen(),y=await reopen();
 const correction={...save,batch:x.batch,method:items[1],trial:{}};
 await post('/save',correction);
 assert.equal((await a.send('/save',{...correction,batch:y.batch})).statusCode,409);
 assert.ok((await post('/save',{...correction,batch:(await reopen()).batch,trial})).assetId);
 assert.equal(await count(),2);
 await assetStore(db).update(a.id,asset.id,asset.version,contentFrom('skill',{title:'手改',body:'作者修正'}),'draft',false,false);
 const retry=await generate(upload);
 assert.equal((await post('/save',{...save,batch:retry.batch})).assetId,one.assetId);
 const newer=await generate({...upload,version:'v2'});
 assert.equal(newer.methods[0].previous.body,'作者修正');
 const newSave={...save,batch:newer.batch};
 assert.equal((await a.send('/save',newSave)).statusCode,409);
 assert.notEqual((await post('/save',{...newSave,acceptVersion:true})).assetId,one.assetId);
 assert.equal((await assetStore(db).owned(a.id,asset.id))[0].content.body,'作者修正');
 assert.equal(await count(),3);
 assert.deepEqual(await similar(db,other.id,'手改','作者修正'),[]);
 const pub=await assetStore(db).create(a.id,'skill',contentFrom('skill',{title:'同题',summary:'示例',body:'周期比较',topic:'office'}),'private',true);
 assert.equal((await similar(db,other.id,'同题',''))[0].id,pub);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[pub]);
 assert.deepEqual(await similar(db,other.id,'同题',''),[]);
 const malformed=await post('/preview',upload);
 globalThis.fetch=async()=>Response.json({output:[]});
 assert.equal((await a.send('/generate',{ticket:malformed.ticket,consent:true})).statusCode,502);
 assert.equal((await a.send('/generate',{ticket:malformed.ticket,consent:true})).statusCode,409);
 const beforeOff=await post('/preview',upload);
 delete process.env.ARK_API_KEY;
 assert.equal((await a.send('/generate',{ticket:beforeOff.ticket,consent:true})).statusCode,503);
 process.env.ARK_API_KEY='test-only';
 const last=await post('/preview',upload);
 await db.query('UPDATE users SET disabled_at=now() WHERE id=$1',[a.id]);
 assert.equal((await a.send('/generate',{ticket:last.ticket,consent:true})).statusCode,403);
 assert.equal(calls.length,3);
});

test('assistant reads the full document, checks account consent per chunk and only saves selected private drafts',async t=>{
 const db=await openDb({dataDir:'memory://'}),app=Fastify(),store=identityStore(db);
 const oldKey=process.env.ARK_API_KEY,original=globalThis.fetch;
 t.after(async()=>{globalThis.fetch=original;if(oldKey===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=oldKey;await app.close();await db.close();});
 process.env.ARK_API_KEY='test-only';
 register(app,db,async req=>{
  const token=sessionToken(req.headers.cookie);
  return {actor:await store.actor(token),token,csrf:csrfFor(token)};
 });
 const token=await store.register('test1@example.test','sample_s','fixture','sample_s');
 const other=await store.register('test2@example.test','sample_z','fixture','sample_z');
 const owner=(await store.actor(token)).id;
 const post=(payload,path='',session=token)=>app.inject({url:'/workspace/extract/assistant'+path,headers:{cookie:'ads_session='+session},method:'POST',payload:{csrf:csrfFor(session),...payload}});
 const calls=[];
 globalThis.fetch=async(_url,init)=>{
  const input=JSON.parse(JSON.parse(init.body).input[1].content);
  calls.push(input);
  const {page,text}=input.pages.at(-1);
  return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify({methods:[{...methods[0],steps:[{action:'核对数据',page,quote:text.slice(-4)}]}]})}]}]});
 };
 const sample={filename:'private.md',data:Buffer.from(['客户：桃子团队，计算差异',...Array(59).fill('核对数据'),'桃子团队汇总成本'].join('\f')).toString('base64'),instruction:'突出核对'};
 assert.equal((await post(sample)).statusCode,403);
 const local=(await post({...sample,local:true})).json();
 assert.equal(local.pageCount,61);
 assert.equal(local.local,true);
 assert.equal(calls.length,0);
 const policy=await choose(db,owner,true);
 assert.equal((await post({...policy,...sample,csrf:'bad'})).statusCode,403);
 const result=(await post({...policy,...sample})).json();
 assert.equal(result.chunks,2);
 assert.equal(result.methods[1].steps[0].page,61);
 assert.equal(result.methods[1].steps[0].quote,'汇总成本');
 assert.doesNotMatch(JSON.stringify(calls),/private.md|桃子团队/);
 assert.equal(calls[0].request,'突出核对');
 const refine={...policy,batch:result.batch,index:1,instruction:'精简步骤'};
 assert.equal((await post(refine)).statusCode,200);
 assert.equal(calls.at(-1).previous[0].steps[0].page,61);
 assert.equal(calls.at(-1).request,'精简步骤');
 const save={batch:result.batch,index:1,confirmed:true};
 assert.equal((await post(save,'/save',other)).statusCode,409);
 assert.equal((await post({...save,confirmed:false},'/save')).statusCode,400);
 const [one,two]=await Promise.all([post(save,'/save'),post(save,'/save')]);
 assert.equal(one.statusCode,200,one.body);
 assert.equal(one.json().id,two.json().id);
 const [asset]=await assetStore(db).owned(owner);
 assert.equal(asset.id,one.json().id);
 assert.equal(asset.published_revision_id,null);
 assert.doesNotMatch(JSON.stringify(asset.content),/汇总成本|桃子团队|private.md/);
 const start=calls.length;
 const mock=globalThis.fetch;
 globalThis.fetch=async(...args)=>{
  const response=await mock(...args);
  await choose(db,owner,false);
  return response;
 };
 assert.equal((await post({...policy,...sample})).statusCode,403);
 assert.equal(calls.length,start+1);
 assert.equal((await post({...policy,...sample})).statusCode,403);
 const renewed=await choose(db,owner,true);
 // Revocation while the last segment is in flight must also discard its reply.
 assert.equal((await post({...renewed,text:'计算差异，核对数据'})).statusCode,403);
 assert.equal(calls.length,start+2);
});

test('assistant masks split fields across chunks, edits, fallback and persisted private content',async t=>{
 const db=await openDb({dataDir:'memory://'}),app=Fastify(),store=identityStore(db);
 const oldKey=process.env.ARK_API_KEY,original=globalThis.fetch,calls=[];
 t.after(async()=>{globalThis.fetch=original;if(oldKey===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=oldKey;await app.close();await db.close();});
 process.env.ARK_API_KEY='test-only';
 globalThis.fetch=async(_,init)=>{
  calls.push(JSON.parse(JSON.parse(init.body).input[1].content));
  return Response.json({output:[]});
 };
 const token=await store.register('mask@example.test','sample_m','fixture','sample_m');
 const actor=await store.actor(token),csrf=csrfFor(token);
 register(app,db,async()=>({actor,token,csrf}));
 const policy=await choose(db,actor.id,true);
 async function post(data,suffix=''){
  const r=await app.inject({method:'POST',url:'/workspace/extract/assistant'+suffix,headers:{cookie:'ads_session='+token},payload:{...policy,csrf,...data}});
  assert.equal(r.statusCode,200,r.body);
  return r.json();
 }
 const privateValues=/Example42|月桂样本/;
 const text=[...Array(59).fill('说明'),'客户：月桂样本。密码：','Example42\n核对库存。计算差异。'].join('\f');
 const first=await post({text,instruction:'突出月桂样本的流程'});
 assert.equal(first.chunks,2);
 assert.equal(first.local,true);
 assert.equal(calls[1].pages[0].page,61);
 assert.match(calls[1].request,/突出.*流程/);
 const index=first.methods.length-1;
 const next=await post({batch:first.batch,index,instruction:'精简 Example42 月桂样本'});
 assert.equal(calls.at(-1).previous.length,1);
 assert.deepEqual(next.methods[index].steps.map(s=>[s.page,s.quote]),[[61,'核对库存'],[61,'计算差异']]);
 const saved=await post({batch:next.batch,index,confirmed:true},'/save');
 const [draft]=await assetStore(db).owned(actor.id,saved.id);
 assert.equal(draft.published_revision_id,null);
 assert.match(draft.content.body,/核对库存/);
 const long=await post({text:'说明。'.repeat(13332)+'密码：\nExample42\n核对库存。计算差异。'});
 assert.equal(long.chunks,2);
 const local=await post({local:true,text,instruction:'命名为月桂样本'});
 assert.equal(calls.length,5);
 assert.doesNotMatch(JSON.stringify([calls,first,next,long,local,draft.content]),privateValues);
 const normal=await post({text:'盘点操作\n核对库存。计算差异。\f复核结果\n确认数量。整理记录。'});
 assert.deepEqual(normal.methods.flatMap(m=>m.steps.map(s=>[s.page,s.quote])),[[1,'核对库存'],[1,'计算差异'],[2,'确认数量'],[2,'整理记录']]);
 const edit=await post({batch:normal.batch,index:0,instruction:'客户：盘点操作。精简'});
 assert.doesNotMatch(JSON.stringify([calls.at(-1),edit]),/盘点操作/);
 assert.match(calls.at(-1).request,/精简/);
});

test('an explicit local restriction sticks across edits even with valid account consent',async t=>{
 const db=await openDb({dataDir:'memory://'}),app=Fastify(),store=identityStore(db);
 const oldKey=process.env.ARK_API_KEY,original=globalThis.fetch;
 t.after(async()=>{globalThis.fetch=original;if(oldKey===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=oldKey;await app.close();await db.close();});
 process.env.ARK_API_KEY='test-only';
 let calls=0;
 globalThis.fetch=async()=>{calls++;return Response.json({output:[]});};
 const token=await store.register('local@example.test','sample_l','fixture','sample_l');
 const actor=await store.actor(token),csrf=csrfFor(token);
 register(app,db,async()=>({actor,token,csrf}));
 const policy=await choose(db,actor.id,true);
 async function run(data){
  const r=await app.inject({method:'POST',url:'/workspace/extract/assistant',headers:{cookie:'ads_session='+token},payload:{...policy,csrf,...data}});
  assert.equal(r.statusCode,200,r.body);
  return r.json().batch;
 }
 const text='盘点操作。核对库存。计算差异。';
 const batch=await run({text,instruction:'提炼 Skill'});
 assert.equal(calls,1);
 const restricted=await run({batch,instruction:'请勿发给第三方，精简'});
 await run({batch:restricted,instruction:'重写'});
 await run({text:'禁止外传\n'+text});
 await run({text,instruction:'仅做本地提炼'});
 await run({filename:'example.txt',data:Buffer.from(text).toString('base64'),instruction:'不要发给火山方舟'});
 assert.equal(calls,1);
});

test('a material veto covers ancestors, siblings and queued sends but not independent uploads', {timeout:30000},async t=>{
 const db=await openDb({dataDir:'memory://'}),app=Fastify(),store=identityStore(db);
 const oldKey=process.env.ARK_API_KEY,original=globalThis.fetch;
 t.after(async()=>{
  globalThis.fetch=original;
  if(oldKey===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=oldKey;
  await app.close();await db.close();
 });
 process.env.ARK_API_KEY='test-only';
 let calls=0,onSend,beforeLock;
 globalThis.fetch=async()=>{
  calls++;
  if(onSend)await onSend();
  return Response.json({output:[]});
 };
 const wrapped={...db,serialized:async(key,work)=>{
  if(beforeLock&&key.startsWith('capture:'))await beforeLock();
  return db.serialized(key,work);
 }};
 register(app,wrapped,async req=>{
  const token=sessionToken(req.headers.cookie);
  return {actor:await store.actor(token),token,csrf:csrfFor(token)};
 });
 async function client(name){
  const token=await store.register(name+'@example.test',name,'fixture',name);
  const actor=await store.actor(token),policy=await choose(db,actor.id,true);
  return async(payload,path='',status=200)=>{
   const r=await app.inject({url:'/workspace/extract/assistant'+path,method:'POST',headers:{cookie:'ads_session='+token},
    payload:{...(path?{}:policy),csrf:csrfFor(token),...payload}});
   assert.equal(r.statusCode,status,r.body);
   return r.json();
  };
 }
 const a=await client('origin_a'),b=await client('origin_b'),text='盘点操作。核对库存。计算差异。';
 const upload={filename:'sample.txt',data:Buffer.from(text).toString('base64')};
 const root=await a(upload);
 const owner=(await db.query("SELECT id FROM users WHERE nickname='origin_a'")).rows[0].id;
 const otherToken=await store.issue(owner,'unused');
 const otherSession=await app.inject({method:'POST',url:'/workspace/extract/assistant/local',
  headers:{cookie:'ads_session='+otherToken},payload:{batch:root.batch,csrf:csrfFor(otherToken)}});
 assert.equal(otherSession.statusCode,409);
 await b({batch:root.batch},'/local',409);
 await a({batch:root.batch,instruction:'禁止外发'},'/local',400);
 await a({batch:root.batch,csrf:'bad'},'/local',403);
 const sibling=await a({batch:root.batch,instruction:'补充说明'});
 assert.equal(calls,2);
 const limited=await a({batch:root.batch,instruction:'请勿外发，精简'});
 for(const {batch} of [root,sibling,limited]){
  assert.equal((await a({batch,instruction:'重写',local:false})).local,true);
 }
 assert.equal(calls,2);
 await b(upload);
 assert.equal(calls,3);
 const independent=await b(upload);
 assert.equal(calls,4);
 // Failure after accepting the veto cannot restore an older batch's grant.
 await b({batch:independent.batch,instruction:'仅在本地。密码：'+'a'.repeat(513)},'',400);
 assert.equal((await b({batch:independent.batch,instruction:'重试'})).local,true);
 assert.equal(calls,4);
 await b(upload);
 assert.equal(calls,5);

 const c=await client('origin_c');
 const queued=await c({text});
 beforeLock=async()=>{
  beforeLock=undefined;
  assert.deepEqual(await c({batch:queued.batch},'/local'),{local:true});
  assert.deepEqual(await c({batch:queued.batch},'/local'),{local:true});
 };
 const waiting=await c({batch:queued.batch,instruction:'精简'});
 assert.equal(waiting.local,true);
 assert.equal(calls,6);
 // Pause the first segment in flight, then restrict the original batch.
 const multi=await c({text:Array(61).fill(text).join('\f')});
 assert.equal(calls,8);
 const started=Promise.withResolvers(),release=Promise.withResolvers();
 onSend=async()=>{onSend=undefined;started.resolve();await release.promise;};
 const pending=c({batch:multi.batch,instruction:'重写'});
 await started.promise;
 try{await c({batch:multi.batch},'/local');}finally{release.resolve();}
 const child=await pending;
 assert.equal(child.local,true);
 await c({batch:child.batch,instruction:'再试'});
 assert.equal(calls,9);
});
