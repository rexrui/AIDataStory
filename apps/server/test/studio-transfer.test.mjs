import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import test from 'node:test';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {csrfFor} from '../dist/identity/security.js';
import {choose} from '../dist/assets/chat-consent.js';
import {StudioTransfers,turnLimit} from '../dist/assets/studio-transfer.js';

const piece=128*1024;
function pack(key,body,padding=0){
 const raw=Buffer.from(JSON.stringify({...key,...body})+' '.repeat(padding));
 const sha256=createHash('sha256').update(raw).digest('hex');
 const manifest={...key,bytes:raw.length,transfer:1,sha256};
 const parts=Array.from({length:Math.ceil(raw.length/piece)},(_,index)=>({
  ...manifest,index,data:raw.subarray(index*piece,(index+1)*piece).toString('base64')
 }));
 return {manifest,parts};
}
test('transfer reservations are bounded by account, total bytes, count and absolute and idle deadlines',async()=>{
 let now=0;
 const pool=new StudioTransfers(()=>now);
 const chat=()=>({expires:3600000,owner:randomUUID(),seq:0,turnIds:new Set()});
 const first=(bytes=piece)=>({requestId:randomUUID(),seq:0,transfer:1,remote:false,bytes,
  sha256:'a'.repeat(64),index:0,data:Buffer.alloc(piece).toString('base64')});
 const put=(c,b,check=async()=>{})=>pool.receive(c,b,false,[],check);
 const a=chat(),b=chat(),c=chat(),p=first(turnLimit);
 await put(a,p);
 await assert.rejects(put({...a},first()),{status:429});
 await put(b,first(turnLimit));
 await assert.rejects(put(c,first(turnLimit)),{status:429});
 now=120000;pool.expire();
 assert.ok(a.turnIds.has(p.requestId));
 await assert.rejects(put(a,p),{status:409});
 for(let i=0;i<8;i++)await put(chat(),first());
 await assert.rejects(put(c,first()),{status:429});
 pool.clear();
 const live=first(7*piece);
 for(let index=0;index<6;index++){await put(c,{...live,index});now+=105000;}
 pool.expire();assert.ok(c.turnIds.has(live.requestId));
 const late=first(),gate=Promise.withResolvers();
 const pending=put(c,late,()=>gate.promise);
 await assert.rejects(put(c,late),{status:429});
 pool.drop(c);
 const replacement=first();
 await put(c,replacement);gate.resolve();
 await assert.rejects(pending,{status:409});
 assert.equal(pool.current(c).id,replacement.requestId);
 pool.clear();
});

async function fixture(t){
 const origin='https://transfer.test',root='/workspace/assistant/studio/';
 const db=await openDb({dataDir:'memory://'}),app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const store=identityStore(db),token=await store.register('transfer@example.test','transfer','fixture','transfer');
 const {id:account}=await store.actor(token),auth={account,csrf:csrfFor(token),protocol:3};
 const {revision}=await choose(db,account,true);
 const post=async(op,body={},expected=200,session=token,source=origin)=>{
  const r=await app.inject({method:'POST',url:root+op,headers:{origin:source,cookie:'ads_session='+session},payload:{...auth,...body}});
  assert.equal(r.statusCode,expected,op+' '+r.statusCode);
  if(expected!==200)return;
  assert.match(r.headers['cache-control'],/no-store/);
  return JSON.parse(r.body.trim().split('\n').at(-1));
 };
 const open=async()=>({...auth,chatId:(await post('open')).chatId,seq:0,requestId:randomUUID(),remote:true,revision});
 const counts=async()=>(await db.query('SELECT (SELECT count(*)::int FROM assets) assets,(SELECT count(*)::int FROM asset_revisions) revisions,'+
  '(SELECT count(*)::int FROM document_drafts) drafts,(SELECT count(*)::int FROM document_uploads) uploads')).rows[0];
 const abandon=async({chatId,requestId})=>{
  assert.deepEqual(await post('abandon',{chatId,requestId}),{released:true});
 };
 return {app,db,origin,token,auth,account,store,post,open,counts,abandon};
}

test('abandon fences only the original upload and releases the account slot before switching',async t=>{
 const {db,token,account,store,post,open,counts,abandon}=await fixture(t);
 const before=await counts(),wire=t.mock.method(globalThis,'fetch',async()=>assert.fail('unexpected request'));
 const first={...await open(),remote:false};
 const prior=await post('turn',{...first,text:'你好'});
 const key={...first,seq:prior.seq,requestId:randomUUID()},next={...await open(),remote:false};
 const body={text:'生成 AI App',inputs:[{text:'排班台，记录班次并核对人员安排。'}]};
 const old=pack(key,body,piece),fresh=pack(next,body,piece);
 const id={chatId:key.chatId,requestId:key.requestId};
 // First ACK lost. An unrelated release must not evict this partial upload.
 await post('part',old.parts[0]);
 await abandon({...id,chatId:next.chatId});
 await abandon({...id,requestId:randomUUID()});
 await post('part',fresh.parts[0],429);
 await post('abandon',{...id,csrf:''},403);
 await post('abandon',{...id,protocol:4},403);
 await post('abandon',{...id,requestId:'invalid'},400);
 await post('abandon',{...id,seq:key.seq},400);
 await post('abandon',id,403,token,'https://other.test');
 const session=await store.issue(account,'');
 await post('abandon',{...id,csrf:csrfFor(session)},409,session);
 const peer=await store.register('peer@example.test','peer','fixture','peer');
 await post('abandon',{...id,csrf:csrfFor(peer),account:(await store.actor(peer)).id},409,peer);
 await post('part',fresh.parts[0],429);
 // No state lookup required before abandoning. Repeating after the switch
 // must not release the replacement. Previous history is still available.
 await abandon(key);
 await post('part',fresh.parts[0]);
 await abandon(key);
 await post('part',old.parts[1],409);
 await post('complete',old.manifest,409);
 await post('state',{...key,transfer:1},409);
 assert.deepEqual(await post('state',{...first,transfer:1}),{completed:true,result:prior});
 assert.deepEqual(await post('state',{...next,transfer:1}),{completed:false,uploading:true,next:1});
 await post('part',fresh.parts[1]);
 const done=await post('complete',fresh.manifest);
 assert.equal(done.event,'done');
 assert.equal(done.draft.type,'ai_app');
 assert.equal(done.seq,1);
 await abandon(next);
 assert.deepEqual(await post('state',{...next,transfer:1}),{completed:true,result:done});
 // A switch before the server even sees the first packet is also final.
 const early={...key,requestId:randomUUID()};
 await abandon(early);
 await post('part',pack(early,body).parts[0],409);
 // Pause a real authorization read while the first part or the complete
 // operation is awaiting it. The late continuation must lose its old lease.
 for(const op of ['part','complete']){
  const k={...key,requestId:randomUUID()},p=pack(k,body);
  if(op==='complete')await post('part',p.parts[0]);
  const entered=Promise.withResolvers(),resume=Promise.withResolvers();
  const query=db.query.bind(db);
  const spy=t.mock.method(db,'query',async(sql,...rest)=>{
   if(sql.includes("op='consent'")){
    spy.mock.restore();
    entered.resolve();
    await resume.promise;
   }
   return query(sql,...rest);
  });
  const late=post(op,op==='part'?p.parts[0]:p.manifest,409);
  const replacement={...k,requestId:randomUUID()};
  try{
   await Promise.race([entered.promise,late.then(()=>assert.fail('missing grant check'))]);
   await abandon(k);
   await post('part',pack(replacement,body).parts[0]);
  }finally{resume.resolve();}
  await late;
  assert.equal((await post('state',{...replacement,transfer:1})).next,1);
  await abandon(replacement);
  await post('complete',p.manifest,409);
 }
 assert.equal((await post('state',{chatId:key.chatId})).seq,prior.seq);
 await store.revoke(token);
 await post('abandon',id,403);
 assert.equal(wire.mock.callCount(),0);
 assert.deepEqual(await counts(),before);
});

test('part and complete share turn security, cancellation, one reservation and result recovery',async t=>{
 const {app,db,origin,token,auth,account,store,post,open,counts,abandon}=await fixture(t);
 const oldKey=process.env.ARK_API_KEY;
 process.env.ARK_API_KEY='test-double';
 t.after(async()=>{
  if(oldKey===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=oldKey;
 });
 let started=Promise.withResolvers(),end=Promise.withResolvers();
 const wire=t.mock.method(globalThis,'fetch',async()=>{
  started.resolve();
  await end.promise;
  return new Response('data: {"type":"response.output_text.delta","delta":"已核对。"}\n\ndata: {"type":"response.completed"}\n\n',{headers:{'Content-Type':'text/event-stream'}});
 });
 const before=await counts();
 const key=await open(),{requestId,chatId}=key;
 const progress={...key,transfer:1};
 const body={text:'请问材料写了什么？',inputs:[{text:'本期核对库存。'},{filename:'guide.txt',data:Buffer.from('第二份复查。').toString('base64')}]};
 const {manifest,parts}=pack(key,body,2*piece);
 const ack=next=>({requestId,next});
 assert.deepEqual(await post('state',key),{completed:false,notReceived:true});
 await post('complete',manifest,409);
 await post('part',parts[1],409);
 for(const fields of [{transfer:9},{index:-1},{index:3},{data:''},{data:'*'.repeat(parts[0].data.length)},{text:'unexpected'}])
  await post('part',{...parts[0],...fields},400);
 await post('part',{...parts[0],bytes:turnLimit+1},413);
 await post('part',{...parts[0],data:'x'.repeat(256*1024)},413);
 for(const fields of [{account:randomUUID()},{protocol:4},{csrf:''}])await post('part',{...parts[0],...fields},403);
 await post('part',parts[0],403,token,'https://other.test');
 assert.deepEqual(await post('part',parts[0]),ack(1));
 assert.deepEqual(await post('part',parts[0]),ack(1));
 await post('part',{...parts[0],data:Buffer.alloc(piece).toString('base64')},409);
 await post('part',parts[2],409);
 await post('complete',manifest,409);
 await post('turn',{...key,...body},409);
 await post('part',{...parts[1],seq:1},409);
 await post('part',{...parts[1],requestId:randomUUID()},409);
 await post('part',{...parts[1],remote:false},409);
 await post('part',{...parts[1],sha256:'0'.repeat(64)},409);
 const other=await open(),again=await store.issue(account,'');
 await post('part',{...parts[0],chatId:other.chatId},429);
 await post('part',{...parts[1],chatId:other.chatId},409);
 await post('part',{...parts[1],csrf:csrfFor(again)},409,again);
 const peer=await store.register('peer@example.test','peer','fixture','peer');
 await post('part',{...parts[1],account:(await store.actor(peer)).id,csrf:csrfFor(peer)},409,peer);
 await post('state',key,409);
 await post('state',{...progress,transfer:2},400);
 await post('state',{chatId,transfer:1},400);
 assert.deepEqual(await post('state',progress),{completed:false,uploading:true,next:1});
 assert.equal((await post('state',{chatId})).seq,0);
 assert.deepEqual(await post('part',parts[1]),ack(2));
 assert.deepEqual(await post('part',parts[2]),ack(3));
 assert.deepEqual(await post('state',progress),{completed:false,uploading:true,next:3});
 assert.equal(wire.mock.callCount(),0);
 assert.deepEqual(await counts(),before);
 const running=post('complete',manifest);
 await Promise.race([started.promise,running.then(()=>assert.fail('missing upstream'))]);
 try{
  await post('state',{chatId,seq:0,requestId},409);
  await post('state',key,409);
  await post('state',{...progress,remote:false},409);
  await post('state',{...progress,revision:randomUUID()},409);
  await abandon(key);
  assert.deepEqual(await post('state',progress),{completed:false,running:true});
  await post('complete',manifest,409);
  await post('turn',{...key,...body},409);
 }finally{end.resolve();}
 const result=await running;
 assert.equal(result.event,'done');
 assert.equal(result.seq,1);
 assert.deepEqual(result.sources.map(s=>s.kind),['text','file']);
 for(let i=0;i<2;i++){
  await abandon(key);
  assert.deepEqual(await post('state',key),{completed:true,result});
 }
 await post('complete',manifest,409);
 await post('turn',{...key,...body},409);
 assert.equal(wire.mock.callCount(),1);
 assert.equal((await post('turn',{chatId,seq:1,requestId:randomUUID(),text:'你好'})).seq,2);
 // An actual v3 page includes remote/revision, but cannot interpret running.
 started=Promise.withResolvers();end=Promise.withResolvers();
 const direct=await open();
 const pending=post('turn',{...direct,...body});
 await Promise.race([started.promise,pending.then(()=>assert.fail('missing direct upstream'))]);
 try{
  await abandon(direct);
  await post('state',direct,409);
  assert.deepEqual(await post('state',{...direct,transfer:1}),{completed:false,running:true});
  await post('turn',{...direct,...body},409);
 }finally{end.resolve();}
 const finished=await pending;
 await abandon(direct);
 assert.deepEqual(await post('state',direct),{completed:true,result:finished});
 assert.deepEqual(await post('state',{...direct,transfer:1}),{completed:true,result:finished});
 assert.equal(wire.mock.callCount(),2);
 const stop=({chatId,requestId})=>post('stop',{chatId,requestId});
 for(const sent of [0,1,2]){
  const key=await open(),p=pack(key,body,piece);
  for(const item of p.parts.slice(0,sent))await post('part',item);
  if(sent){
   const otherId=randomUUID();
   await post('part',{...p.parts[0],requestId:otherId},409);
   await post('turn',{...key,requestId:otherId,...body},409);
   assert.equal((await post('state',{...key,transfer:1})).next,sent);
  }
  await stop(key);
  await post('part',p.parts[0],409);
  await post('complete',p.manifest,409);
  await post('turn',{...key,...body},409);
  const replacement=pack({...key,requestId:randomUUID()},body);
  await post('part',replacement.parts[0]);
  await post('part',p.parts[0],409);
  await stop(key);
  assert.deepEqual(await post('part',replacement.parts[0]),{requestId:replacement.manifest.requestId,next:1});
  await stop(replacement.manifest);
 }
 for(const [alter,expected] of [[{sha256:'0'.repeat(64)},409],[{},400]]){
  const k=await open(),p=pack(k,{...body,unexpected:true});
  await post('part',{...p.parts[0],...alter});
  await post('complete',{...p.manifest,...alter},expected);
  await post('part',p.parts[0],409);
 }
 const changed=pack(await open(),{...body,remote:false});
 await post('part',changed.parts[0]);
 await post('complete',changed.manifest,409);
 const revoked=pack(await open(),body,piece);
 await post('part',revoked.parts[0]);
 await choose(db,account,false);
 await post('part',revoked.parts[1],403);
 await post('complete',revoked.manifest,409);
 await post('state',key,409);
 await abandon(direct);
 await post('state',{...direct,transfer:1},403);
 const local=pack({...await open(),revision:undefined,remote:false},body);
 await post('part',local.parts[0]);
 await post('close',{chatId:local.manifest.chatId});
 await post('complete',local.manifest,409);
 const last=pack({...await open(),revision:undefined,remote:false},body);
 await post('part',last.parts[0]);
 const logout=await app.inject({method:'POST',url:'/logout',headers:{origin,cookie:'ads_session='+token},payload:{csrf:auth.csrf}});
 assert.equal(logout.statusCode,303);
 const second={...auth,csrf:csrfFor(again)};
 const fresh=await post('open',second,200,again);
 const replacement=pack({...second,chatId:fresh.chatId,seq:0,requestId:randomUUID(),remote:false},body);
 await post('part',replacement.parts[0],200,again);
 await post('complete',last.manifest,403);
 assert.equal(wire.mock.callCount(),2);
 assert.deepEqual(await counts(),before);
});
