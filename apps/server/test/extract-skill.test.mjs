import {test} from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import formbody from '@fastify/formbody';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {sessionToken,csrfFor} from '../dist/identity/security.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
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
 assert.equal(form.statusCode,200,form.body);
 assert.match(form.body,/extract-skill.mjs/);
 assert.equal((await app.inject('/workspace/extract')).statusCode,403);
 assert.equal((await a.send('/preview',{...upload,csrf:'bad'})).statusCode,403);
 assert.equal((await a.send('/preview',{...upload,checked:false})).statusCode,400);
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
