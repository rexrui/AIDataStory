import test from 'node:test';
import assert from 'node:assert/strict';
import {promisify} from 'node:util';
import {execFile} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {openDb} from '../dist/db.js';
import {createRollbackApp} from '../dist/app.js';
import {choose,preference,prepareRollback} from '../dist/assets/chat-consent.js';
import {identityStore} from '../dist/identity/store.js';
import {csrfFor,digest,randomToken} from '../dist/identity/security.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';

test('022 rollback commits before startup, retires only scoped grants and pauses both relationship paths',async t=>{
 const db=await openDb({dataDir:'memory://'}),store=identityStore(db),assets=assetStore(db);
 const origin='http://127.0.0.1:60999';
 let app,calls=0;
 const original=globalThis.fetch,oldKey=process.env.ARK_API_KEY;
 t.after(async()=>{
  globalThis.fetch=original;
  if(oldKey===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=oldKey;
  await app?.close();await db.close();
 });
 const options={origin,relationshipAI:{intervalMs:5,transport:async()=>{calls++;return [];}}};
 const rows=async(sql,args)=>(await db.query(sql,args)).rows;
 async function account(name,allowed,scoped=false){
  const token=await store.register(name+'@example.test',name,'fixture',name);
  const {id}=await store.actor(token);
  if(allowed!==undefined)await choose(db,id,allowed);
  if(scoped)await db.query(`UPDATE assistant_requests SET result=result||'{"scope":"account-ai"}'::jsonb WHERE owner_id=$1`,[id]);
  await db.query('INSERT INTO relationship_settings VALUES($1,true)',[id]);
  return {id,token,before:await preference(db,id)};
 }
 const yes=await account('newyes',true,true),no=await account('newno',false,true);
 const old=await account('legacy',true),deny=await account('denied',false),unset=await account('empty',undefined);
 const make=(owner,title,publish=true)=>assets.create(owner,'skill',contentFrom('skill',{title,topic:'office',summary:'说明',body:title+'记录测试结果'}),'private',publish);
 const asset=await make(yes.id,'退回检查'),other=await make(unset.id,'任务检查');
 for(const {id} of [yes,old]){
  await db.query(`INSERT INTO assistant_requests VALUES($1,'consent',gen_random_uuid(),gen_random_uuid(),'permit',null,now()+interval '1 minute')`,[id]);
  await db.query(`INSERT INTO document_drafts(owner_id,doc_id,base_version,kind,content,visibility)
   VALUES($1,gen_random_uuid(),-1,'capture_chat','{"grant":"old","title":"keep"}','private')`,[id]);
 }
 await db.query(`INSERT INTO relationship_jobs(owner_id,asset_id,scope,id,revision,fingerprint,automatic,state,lease_until)
  VALUES($1,$2,'public',gen_random_uuid(),'1','a',false,'queued',null),
  ($3,$4,'public',gen_random_uuid(),'1','b',true,'running',now()+interval '1 minute'),
  ($3,$4,'mine',gen_random_uuid(),'1','c',false,'done',null)`,[yes.id,asset,unset.id,other]);
 await db.query("INSERT INTO relationship_previews VALUES($1,$2,'public',gen_random_uuid(),'x',now()+interval '1 minute')",[unset.id,other]);
 const snapshot=async()=>Promise.all(['assistant_requests','relationship_jobs','relationship_settings','relationship_previews','document_drafts','asset_revisions'].map(
  table=>rows('SELECT * FROM '+table+' AS r ORDER BY row_to_json(r)::text')));
 const before=await snapshot();
 const beforeTransaction={...db,serialized:(key,work)=>{
  if(key==='relationship-ai')throw Error('simulated preflight failure');
  return db.serialized(key,work);
 }};
 await assert.rejects(createRollbackApp(beforeTransaction,options),/simulated preflight failure/);
 assert.deepEqual(await snapshot(),before);
 const broken={...db,serialized:(key,work)=>db.serialized(key,async tx=>{
  const result=await work(tx);
  if(key==='relationship-ai')throw Error('simulated commit failure');
  return result;
 })};
 await assert.rejects(createRollbackApp(broken,options),/simulated commit failure/);
 assert.deepEqual(await snapshot(),before);
 await assert.rejects(prepareRollback({...db,serialized:undefined}),/requires a transaction/);
 const afterCommit={...db,serialized:async(key,work)=>{
  const result=await db.serialized(key,work);
  if(key==='relationship-ai')throw Error('simulated failure after commit');
  return result;
 }};
 await assert.rejects(createRollbackApp(afterCommit,options),/simulated failure after commit/);
 const after=await snapshot();
 app=await createRollbackApp(db,options);
 await prepareRollback(db);
 assert.deepEqual(await snapshot(),after);
 assert.deepEqual(after[5],before[5]);
 for(const {id,before} of [yes,no]){
  const result=await preference(db,id);
  assert.equal(result.state,'denied');assert.notEqual(result.revision,before.revision);
 }
 for(const {id,before} of [old,deny,unset])assert.deepEqual(await preference(db,id),before);
 assert.deepEqual(after[0].filter(r=>r.digest==='permit').map(r=>r.owner_id),[old.id]);
 assert.deepEqual(after[4].find(r=>r.owner_id===yes.id).content,{title:'keep'});
 assert.equal(after[4].find(r=>r.owner_id===old.id).content.grant,'old');
 assert.deepEqual(after[1].map(j=>j.state).sort(),['cancelled','cancelled','done']);
 assert.ok(after[1].every(j=>!j.lease_until));assert.equal(after[3].length,0);
 assert.deepEqual(after[2].filter(r=>r.enabled).map(r=>r.owner_id).sort(),[old.id,deny.id].sort());
 const post=(url,data,user=yes)=>app.inject({method:'POST',url,headers:{origin,cookie:'ads_session='+user.token},payload:{csrf:csrfFor(user.token),...data}});
 const endpoint='/workspace/'+asset+'/relationship-ai';
 for(const action of ['enable','preview','analyze'])assert.equal((await post(endpoint,{action})).statusCode,503);
 for(const action of ['cancel','disable'])assert.equal((await post(endpoint,{action})).statusCode,200);
 process.env.ARK_API_KEY='fixture';
 globalThis.fetch=async()=>{calls++;return Response.json({output:[]});};
 const preview=async()=> (await post('/workspace/extract/preview',{source:'fixture',version:'1',checked:true,pages:[{page:1,text:'核对数量。'}]})).json().ticket;
 const generate=ticket=>post('/workspace/extract/generate',{ticket,consent:true});
 assert.equal((await generate(await preview())).statusCode,403);
 const stale=await preview();
 const consent=async enabled=>post('/workspace/chats/consent',{protocol:2,scope:'account',account:yes.id,revision:(await preference(db,yes.id)).revision,enabled});
 assert.equal((await consent(true)).statusCode,200);
 assert.equal((await generate(stale)).statusCode,403);
 const revoked=await preview();
 assert.equal((await consent(false)).statusCode,200);
 assert.equal((await generate(revoked)).statusCode,403);
 assert.equal((await rows("SELECT 1 FROM assistant_requests WHERE result->>'scope'='account-ai'")).length,0);

 // Publish through the actual CLI while an unrelated legacy opt-in is still true.
 const token='ads_'+randomToken(),id=await make(old.id,'独立操作手册 | Manual',false);
 await db.query(`INSERT INTO machine_tokens(id,user_id,token_hash,label,manage_assets,can_publish,expires_at)
  VALUES(gen_random_uuid(),$1,$2,'fixture',true,true,now()+interval '1 hour')`,[old.id,digest(token)]);
 const url=await app.listen({port:0,host:'127.0.0.1'});
 const {stdout}=await promisify(execFile)(process.execPath,[fileURLToPath(new URL('../../cli/aidatastory.mjs',import.meta.url)),
  'asset','publish',id,'--version','1','--confirm','--json'],{env:{ADS_NO_KEYCHAIN:'1',AIDATASTORY_URL:url,AIDATASTORY_TOKEN:token}});
 assert.equal(JSON.parse(stdout).status,'public');
 const web=await make(old.id,'页面发布检查 | Page Review',false);
 const result=await post('/workspace/'+web,{version:'1',title:'页面发布检查 | Page Review',summary:'站内说明',body:'核对版本',topic:'office',action:'publish'},old);
 assert.equal(result.statusCode,303);
 assert.ok((await assets.owned(old.id,web))[0].published_revision_id);
 assert.equal((await rows("SELECT 1 FROM relationship_jobs WHERE owner_id=$1",[old.id])).length,0);
 assert.equal(calls,0);
});
