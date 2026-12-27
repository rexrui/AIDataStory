// Isolated child. Run the production signal handler, using an in-memory
// database and a synthetic transport that cannot contact a model provider.
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {randomUUID} from 'node:crypto';
import {createServer,request} from 'node:http';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {openDb} from '../../dist/db.js';
import {identityStore} from '../../dist/identity/store.js';
import {csrfFor} from '../../dist/identity/security.js';
import {choose} from '../../dist/assets/chat-consent.js';

const listen=async server=>{
 server.listen(0,'127.0.0.1');
 await once(server,'listening');
 return server.address().port;
};
const reserve=createServer(),port=await listen(reserve);
reserve.close();
await once(reserve,'close');
const origin='http://127.0.0.1:'+port;
process.env.PORT=String(port);
process.env.ARK_API_KEY='test-double';
const db=await openDb({dataDir:'memory://'});
const store=identityStore(db),token=await store.register('drain@example.test','drain','fixture','drain');
const {id:account}=await store.actor(token),{revision}=await choose(db,account,true);
const saving=Promise.withResolvers(),release=Promise.withResolvers(),closed=Promise.withResolvers();
const serial=db.serialized.bind(db),close=db.close.bind(db);
db.serialized=(key,work)=>serial(key,async tx=>{
 const result=await work(tx);
 if(result?.saved&&result.receipt){
  saving.resolve();
  await release.promise; // Both INSERTs have executed. COMMIT is still pending.
 }
 return result;
});
db.close=async()=>{
 const rows=(await db.query("SELECT result FROM assistant_requests WHERE op='save-draft'")).rows;
 assert.equal((await db.query('SELECT id FROM assets')).rows.length,1);
 await close();
 closed.resolve(rows);
};
const main=new URL('../../dist/main.js',import.meta.url).href;
globalThis.fixtureDb=db;
registerHooks({resolve(specifier,ctx,next){
 if(ctx.parentURL===main&&specifier==='./db.js')return {shortCircuit:true,
  url:'data:text/javascript,'+encodeURIComponent('export const openDb=async()=>globalThis.fixtureDb,businessAvailable=async()=>false')};
 return next(specifier,ctx);
}});
const send=globalThis.fetch;
const calls=[],aborts=[];
const waiting=Object.fromEntries(['vision','plan','draft','answer'].map(k=>[k,Promise.withResolvers()]));
globalThis.fetch=async(_,init)=>{
 const {input}=JSON.parse(init.body);
 const data=Array.isArray(input[0].content)?{stage:'vision'}:JSON.parse(input[1].content);
 const {stage}=data;
 calls.push(stage);
 if(stage==='plan'&&!data.text.includes('挂起规划')){
  const plan=data.text.includes('请问')?{action:'answer'}:{action:'create',type:'ai_app'};
  return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify(plan)}]}]});
 }
 waiting[stage].resolve();
 const signal=init.signal;
 signal.addEventListener('abort',()=>aborts.push(stage),{once:true});
 if(stage==='answer'){
  const stream=new ReadableStream({start(controller){
   const emit=()=>controller.enqueue(new TextEncoder().encode('data: {"type":"response.output_text.delta","delta":"正在核对。"}\n\n'));
   emit();
   const timer=setInterval(emit,3500);
   signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
  }});
  return new Response(stream,{headers:{'Content-Type':'text/event-stream'}});
 }
 await once(signal,'abort');
 // A late transport completion may never produce a proposal or another call.
 return Response.json({output:[]});
};
await import(main);
const proxy=createServer((req,res)=>{
 const upstream=request(origin+req.url,{method:req.method,headers:req.headers},r=>{
  res.writeHead(r.statusCode,r.headers);r.pipe(res);
 });
 upstream.on('error',()=>res.destroy());
 req.pipe(upstream);
});
const via=process.argv[2]==='proxy'?'http://127.0.0.1:'+await listen(proxy):origin;
const post=(op,data={})=>send(via+'/workspace/assistant/studio/'+op,{method:'POST',
 headers:{origin,cookie:'ads_session='+token,'content-type':'application/json'},
 body:JSON.stringify({protocol:3,csrf:csrfFor(token),account,...data})});
const start=async(text,inputs=[],remote=true)=>{
 const {chatId}=await (await post('open')).json();
 const response=await post('turn',{chatId,seq:0,requestId:randomUUID(),text,inputs,revision,remote,imageAllowed:!!inputs.length});
 assert.equal(response.status,200);
 return response;
};
const material={text:'排班台\n用途:规划周值班\n适用人群:值班主管\n自动生成排班计划。'};
const normal=await start('整理为 AI App',[material],false);
const draft=JSON.parse((await normal.text()).trim().split('\n').at(-1));
assert.equal(draft.event,'done');
const picture={filename:'chart.png',data:'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAGHRFWHRDb21tZW50AHByaXZhdGUtbWV0YWRhdGFvg3uxAAAAEUlEQVR4nGPgUbJg4BKR+w8ABEYBorV/NcUAAAAASUVORK5CYII='};
const responses=[await start('识别图表',[picture]),await start('挂起规划'),await start('整理为 AI App',[material]),await start('请问库存如何统计？')];
await Promise.all(Object.values(waiting).map(w=>w.promise));
const reader=responses.pop().body.pipeThrough(new TextDecoderStream()).getReader();
let streamed='';
while(!streamed.includes('"delta"'))streamed+=(await reader.read()).value;
const save=post('save',{chatId:draft.chatId,seq:draft.seq,proposalId:draft.proposalId,requestId:randomUUID(),confirmed:true});
await saving.promise;
const before=calls.slice();
console.log('signal',Date.now());
process.kill(process.pid,'SIGTERM');
await delay(150);
await assert.rejects(send(origin+'/health',{signal:AbortSignal.timeout(1000)}),e=>e.cause?.code==='ECONNREFUSED');
release.resolve();
const receipt=await (await save).json();
assert.ok(receipt.receipt?.assetId);
for(;;){
 const {value,done}=await reader.read();
 if(done)break;
 streamed+=value;
}
for(const body of [streamed,...await Promise.all(responses.map(r=>r.text()))]){
 assert.doesNotMatch(body,/"event":"done"/);
 assert.match(body,/"event":"error"/);
}
if(proxy.listening)proxy.close();
assert.deepEqual(await closed.promise,[{result:receipt.receipt}]);
assert.deepEqual(aborts.sort(),Object.keys(waiting).sort());
assert.deepEqual(calls,before);
console.log('drained',aborts.join(','),'one committed receipt');
