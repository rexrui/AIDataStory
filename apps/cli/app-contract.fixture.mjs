// Loopback-only protocol fixture. No application code, DB, object store or external service.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,writeFileSync,existsSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const cli=fileURLToPath(new URL('./aidatastory.mjs',import.meta.url));
const token='ads_'+'b'.repeat(64);
const hash=b=>createHash('sha256').update(b).digest('hex');

async function fixture(t){
 const cwd=mkdtempSync(join(tmpdir(),'app-cli-'));
 const path=p=>join(cwd,p);
 const read=p=>JSON.parse(readFileSync(path(p),'utf8'));
 const write=(p,b)=>writeFileSync(path(p),b);
 const owner=randomUUID(),id=randomUUID(),operations=new Map();
 const f={path,write,read,id,owner,scopes:['manage_assets','can_provision_apps','can_publish'],requests:[],parts:[],version:0,records:[],creates:0};
 const server=createServer(async(req,res)=>{
  const chunks=[];
  for await(const c of req)chunks.push(c);
  const body=chunks.length?JSON.parse(Buffer.concat(chunks)):null;
  assert.equal(req.headers.authorization,'Bearer '+token);
  const route=req.url.replace(/^\/api\/v1\/manage/,'');
  f.requests.push(route);
  const reply=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
  if(route==='/whoami')return reply({user_id:f.owner,scopes:f.scopes});
  if(route.startsWith('/apps/operations/')){
   const op=operations.get(route.split('/').pop());
   return op?reply(op.result??{state:'uploading',operation_id:op.spec.operation_id}):reply({error:{code:'NOT_FOUND'}},404);
  }
  if(route==='/assets/'+id||route==='/assets/'+id+'/history')return reply({asset_id:id});
  assert.equal(route,'/apps');
  assert.ok(!JSON.stringify(body).includes(token));
  if(f.unsupported)return reply({},404);
  if(body.op==='check')return reply({state:'checked',policy_version:1,changes:['add tasks'],available_bytes:10000000});
  const {operation_id,fingerprint}=body;
  assert.equal(read('.iceblue.app.local.json').operation_id,operation_id);
  const reject=(code,status)=>reply({error:{code,state:'rejected',operation_id,retryable:false,message:token},confirmation:'review-1'},status);
  let op=operations.get(operation_id);
  if(op&&op.spec.fingerprint!==fingerprint)return reject('OPERATION_CONFLICT',409);
  if(body.op==='begin'){
   if(f.duplicate&&body.action==='create'&&!body.confirm_duplicate)return reject('DUPLICATE_CONFIRMATION_REQUIRED',409);
   if(f.deny)return reject(f.deny,422);
   if(op?.result)return reply(op.result);
   if(body.action!=='create'&&(body.version!==f.version||body.asset_id!==id))return reject('VERSION_CONFLICT',409);
   if(!op){
    if(body.action==='create')f.creates++;
    op={spec:body,bytes:Buffer.alloc(0)};
    operations.set(operation_id,op);
   }
   if(body.manifest)return reply({state:'uploading',operation_id,offset:op.bytes.length});
  }else if(body.op==='part'){
   const b=Buffer.from(body.data,'base64');
   assert.equal(hash(b),body.sha256);
   assert.equal(body.offset,op.bytes.length);
   f.parts.push(b.length);
   op.bytes=Buffer.concat([op.bytes,b]);
   if(f.dropPart){f.dropPart=false;return res.destroy();}
   return reply({operation_id,offset:op.bytes.length});
  }else{
   assert.equal(body.op,'commit');
   assert.equal(op.bytes.length,op.spec.bytes);
   assert.ok(!op.bytes.includes(token));
   let start=0;
   for(const file of op.spec.files){
    assert.equal(hash(op.bytes.subarray(start,start+file.size)),file.sha256);
    start+=file.size;
   }
  }
  const s=op.spec;
  op.result={state:s.mode==='preview'?'preview':'published',operation_id,asset_id:id,revision_id:s.revision_id??randomUUID(),
   version:++f.version,schema_version:s.manifest?.data.schemaVersion??1,data:'ready',files:'disabled',url:f.origin+'/APP/demo/app-'+id+'/'};
  if(f.dropReceipt){f.dropReceipt=false;return res.destroy();}
  if(f.pending)return reply(op.result={state:'pending',operation_id});
  if(f.bad)return reply({...op.result,...f.bad});
  reply(op.result);
 });
 await new Promise(done=>server.listen(0,'127.0.0.1',done));
 f.origin='http://127.0.0.1:'+server.address().port;
 t.after(()=>{server.close();rmSync(cwd,{recursive:true,force:true});});
 f.run=async(code,args,auth=true)=>{
  const env={ADS_NO_KEYCHAIN:'1',AIDATASTORY_URL:f.origin,...(auth?{AIDATASTORY_TOKEN:token}:{})};
  const child=spawn(process.execPath,[cli,...(args.startsWith('asset ')?[]:['app']),...args.split(' '),'--json'],{cwd,env});
  let out='',err='';
  child.stdout.on('data',c=>out+=c);
  child.stderr.on('data',c=>err+=c);
  const result=await new Promise(done=>child.on('close',done));
  assert.ok(!(out+err).includes(token));
  assert.equal(result,code,args+' '+out+err);
  assert.equal(code?out:err,'');
  return code?JSON.parse(err).error:JSON.parse(out);
 };
 f.init=async(existing=false)=>{
  if(existing){mkdirSync(path('dist'));write('dist/index.html','<main></main>');}
  const r=await f.run(0,'init --template checklist --topic office');
  assert.equal(r.html_generated,!existing);
  const html=readFileSync(path('dist/index.html'),'utf8');
  if(existing)assert.equal(html,'<main></main>');
  else{
   assert.match(html,/window.IceBlue/);
   assert.doesNotMatch(html,/style|files|image/i);
  }
 };
 return f;
}

test('app offline declarations, existing dist preserved, dist isolation and credential checks',async t=>{
 const f=await fixture(t);
 await f.init(true);
 const m=f.read('iceblue.app.json');
 assert.equal(m.files,undefined);
 await f.run(2,'init --template checklist --topic office --files unsupported');
 const legacy=await f.run(2,'asset check --app app');
 assert.equal(legacy.phase,undefined);
 await f.run(6,'init --template checklist --topic office');
 assert.equal((await f.run(0,'check',false)).offline,true);
 for(const change of [{title:'English'},{title:'文 | '+'x'.repeat(120)},{summary:'x'.repeat(801)},{dist:'..'},{sdkVersion:1},{sql:'x'},{files:null},{data:{...m.data,access:'public'}},
   {data:{...m.data,collections:{tasks:{fields:{x:{type:'boolean',default:1}}}}}}]){
  f.write('iceblue.app.json',JSON.stringify({...m,...change}));
  assert.equal((await f.run(2,'check')).code,'INVALID_MANIFEST');
 }
 f.write('iceblue.app.json',JSON.stringify(m));
 for(const [name,value] of [['.env','x'],['schema.json','{}'],['x.js','fetch("/")'],['raw.png',token],['auth.json','{}']]){
  f.write('dist/'+name,value);
  await f.run(2,'create --preview');
  rmSync(f.path('dist/'+name));
 }
 symlinkSync('../iceblue.app.json',f.path('dist/leak.json'));
 await f.run(2,'check');
 assert.deepEqual(f.requests,[]);
});

test('app identity, scopes, explicit publication and unsupported server',async t=>{
 const f=await fixture(t);
 await f.init();
 assert.equal(f.read('iceblue.app.json').files,undefined);
 for(const args of ['create','create --publish','create --preview --publish --confirm','rollback '+f.id+' --version 1 --to '+randomUUID()])
  await f.run(2,args);
 await f.run(3,'check --online',false);
 assert.deepEqual(f.requests,[]);
 for(const scope of f.scopes.slice()){
  const all=f.scopes;
  f.scopes=all.filter(s=>s!==scope);
  assert.equal((await f.run(3,'create --publish --confirm')).code,'SCOPE_REQUIRED');
  f.scopes=all;
 }
 assert.deepEqual(f.requests,Array(3).fill('/whoami'));
 assert.equal((await f.run(0,'check --online')).policy_version,1);
 f.unsupported=true;
 assert.equal((await f.run(2,'create --preview')).code,'UNSUPPORTED_CAPABILITY');
 f.unsupported=false;
 await f.run(0,'create --preview');
 assert.ok(f.requests.every(x=>['/whoami','/apps'].includes(x)));
});

test('app resumes by offset, replays lost receipt, preserves binding, version and records on rollback',async t=>{
 const f=await fixture(t);
 await f.init(true);
 f.write('dist/a.png',Buffer.alloc(3145728,1));
 f.write('outside.txt',token);
 f.dropPart=true;
 const op=(await f.run(5,'create --preview')).operation_id;
 assert.ok(op);
 await f.run(7,'create --publish --confirm');
 f.dropReceipt=true;
 assert.equal((await f.run(5,'create --preview')).operation_id,op);
 const preview=await f.run(0,'create --preview');
 assert.equal(preview.state,'preview');
 assert.equal(preview.operation_id,op);
 assert.equal(f.creates,1);
 assert.deepEqual(f.parts,[3145728,13]);
 await f.run(7,'create --preview');
 await f.run(7,'deploy '+randomUUID()+' --version 1 --preview');
 const live=await f.run(0,'publish '+f.id+' --revision '+preview.revision_id+' --version 1 --confirm');
 assert.equal(live.revision_id,preview.revision_id);
 f.records.push({done:true});
 await f.run(7,'deploy '+f.id+' --version 1 --preview');
 f.dropReceipt=true;
 const loss=await f.run(5,'deploy '+f.id+' --version 2 --publish --confirm');
 const update=await f.run(0,'status --operation '+loss.operation_id);
 assert.equal(update.version,3);
 assert.equal(update.url,live.url);
 assert.equal(update.asset_id,live.asset_id);
 const rollback='rollback '+f.id+' --to '+live.revision_id+' --version 3 --confirm';
 f.deny='MIGRATION_BLOCKED';
 assert.equal((await f.run(2,rollback)).code,f.deny);
 f.deny=null;
 const reverted=await f.run(0,rollback);
 assert.equal(reverted.revision_id,live.revision_id);
 assert.equal(reverted.url,live.url);
 assert.deepEqual(f.records,[{done:true}]);
 assert.ok(!readFileSync(f.path('.iceblue.app.local.json'),'utf8').includes(token));
 for(const action of ['get','history'])assert.equal((await f.run(0,'asset '+action+' '+f.id)).asset_id,f.id);
 f.owner=randomUUID();
 await f.run(3,'status --operation '+op);
});

test('app duplicate review, pending and malformed receipt never imply publication',async t=>{
 const f=await fixture(t);
 await f.init();
 f.duplicate=true;
 const err=await f.run(8,'create --publish --confirm');
 assert.equal(err.confirmation,'review-1');
 f.bad={data:'pending'};
 const op=(await f.run(5,'create --publish --confirm --confirm-duplicate review-1')).operation_id;
 assert.equal((await f.run(0,'status --operation '+op)).state,'published');
 f.bad=null;
 f.pending=true;
 const pending=await f.run(5,'deploy '+f.id+' --version 1 --preview');
 assert.equal(pending.code,'OPERATION_PENDING');
 assert.equal(pending.retryable,true);
 await f.run(7,'deploy '+f.id+' --version 1 --publish --confirm');
 assert.equal(f.read('.iceblue.app.local.json').operation_id,pending.operation_id);
 await f.run(4,'status --operation unknown');
});

test('app competing updates cannot replace an outstanding operation',async t=>{
 const f=await fixture(t);
 await f.init();
 await f.run(0,'create --preview');
 f.pending=true;
 const args='deploy '+f.id+' --version 1 ';
 const first=f.run(5,args+'--preview');
 for(let i=0;i<100&&f.version===1;i++)await new Promise(done=>setTimeout(done,20));
 const conflict=await f.run(7,args+'--publish --confirm');
 const original=await first;
 assert.equal(conflict.operation_id,original.operation_id);
 assert.equal(f.read('.iceblue.app.local.json').operation_id,original.operation_id);
 assert.equal(f.version,2);
});

test('app optional image policy uses the same minimal page and validates ordered references',async t=>{
 const f=await fixture(t);
 await f.run(0,'init --template checklist --topic office --files images');
 const m=f.read('iceblue.app.json');
 assert.equal(m.files.images.maxBytes,16777216);
 assert.equal(m.data.collections.tasks.fields.photos.type,'files');
 assert.equal((await f.run(0,'check',false)).offline,true);
 m.files.images.maxBytes++;
 f.write('iceblue.app.json',JSON.stringify(m));
 assert.equal((await f.run(2,'check')).code,'INVALID_MANIFEST');
});
