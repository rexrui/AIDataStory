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
 t.mock.method(globalThis,'fetch',async(_,init)=>{
  calls.push(JSON.parse(JSON.parse(init.body).input[1].content));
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
