import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {userAdminRoutes} from '../dist/identity/admin.js';
import {identityStore} from '../dist/identity/store.js';
import {sessionToken,csrfFor,hashPassword} from '../dist/identity/security.js';

test('IB-33 sole site owner, audit, credentials and concurrent suspension',async t=>{
  const opts={dataDir:'memory://'};
  if(process.env.ADS_TEST_DATABASE_URL){
    const url=new URL(process.env.ADS_TEST_DATABASE_URL);
    assert.ok(['127.0.0.1','localhost'].includes(url.hostname)&&url.pathname==='/ads_test');
    const pool=new pg.Pool({connectionString:url.href});
    const schema='admin_'+randomUUID().replaceAll('-','');
    await pool.query('CREATE SCHEMA '+schema);
    t.after(async()=>{await pool.query('DROP SCHEMA '+schema+' CASCADE');await pool.end();});
    url.searchParams.set('options','-c search_path='+schema);
    opts.databaseUrl=url.href;
  }
  const db=await openDb(opts),store=identityStore(db),origin='http://127.0.0.1:60555';
  const app=createApp(db,{origin}),root='/admin/users';
  if(!app.hasRoute({method:'GET',url:root}))userAdminRoutes(db,app,async req=>{
    const token=sessionToken(req.headers.cookie);
    return {actor:await store.actor(token),csrf:csrfFor(token)};
  });
  t.after(async()=>{await app.close();await db.close();});
  const url=await app.listen({host:'127.0.0.1',port:0});
  const password='only-for-this-test',hash=await hashPassword(password);
  async function seed(code,admin=false){
    const token=await store.register(code.toLowerCase()+'@example.test',code,hash,code);
    const {id}=await store.actor(token);
    if(admin)await db.query("UPDATE users SET role='admin' WHERE id=$1",[id]);
    return {id,token,cookie:'ads_session='+token,csrf:csrfFor(token)};
  }
  const a=await seed('TestAlpha',true),b=await seed('TestBeta'),c=await seed('TestGamma'),old=await seed('TestOld');
  const get=(who,path='')=>app.inject({url:root+path,headers:{cookie:who.cookie||''}});
  const post=(who,body,path=root)=>app.inject({url:path,method:'POST',headers:{origin,cookie:who.cookie||'','content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({csrf:who.csrf||'',...body}).toString()});
  const list=async(who,path='')=>(await get(who,'/list'+path)).json();
  const row=async(who,user)=>(await list(who)).items.find(x=>x.id===user.id);
  const change=(who,u,action,extra={})=>post(who,{id:u.id,version:u.version,action,confirm:'1',reason:'权限复核',...extra});
  for(const path of ['','/list','/history','/session','/admin.css','/admin.mjs']){
    assert.equal((await get({},path)).statusCode,401);
    assert.equal((await get(c,path)).statusCode,403);
  }
  const page=await get(a);
  assert.match(page.body,/搜索昵称或用户名/);
  assert.match(page.headers['content-security-policy'],/connect-src 'self'/);
  assert.doesNotMatch(JSON.stringify(await list(a)),/password|@example|token_hash|"role"/);
  assert.equal((await list(a,'?q=gamma&status=active')).total,1);
  assert.equal((await get(a,'/list?cursor=bad')).statusCode,400);
  await db.query('UPDATE users SET disabled_at=now() WHERE id=$1',[old.id]);
  assert.equal((await change(a,await row(a,old),'restore')).statusCode,409);
  assert.equal(await row(a,a),undefined);
  assert.equal((await list(a)).total,3);
  assert.doesNotMatch(page.body,/角色|promote|demote/);
  assert.doesNotMatch((await get(a,'/admin.mjs')).body,/角色|promote|demote/);
  assert.equal((await get(a,'/list?role=admin')).statusCode,400);
  const register=await post({},{email:'fake@example.test',nickname:'TestAlpha',password,user_code:'TestFake',role:'admin'},'/register');
  assert.equal(register.statusCode,303);
  const fake=sessionToken(register.headers['set-cookie']);
  assert.equal((await store.actor(fake)).role,'member');
  assert.equal((await get({cookie:'ads_session='+fake},'/list')).statusCode,403);
  const disabled=await row(a,c);
  for(const action of ['disable','restore'])assert.equal((await change(a,{...disabled,id:a.id},action)).statusCode,403);
  for(const action of ['promote','demote','role','delete'])assert.equal((await change(a,disabled,action)).statusCode,400);
  for(const args of [{role:'admin'},{resulting_role:'admin'},{confirm:'0'},{reason:''},{reason:'x'.repeat(81)},{reason:'ads_'+'a'.repeat(64)}])
    assert.equal((await change(a,disabled,'disable',args)).statusCode,400);
  assert.equal((await change(c,disabled,'promote')).statusCode,403);
  assert.equal((await change(a,disabled,'disable',{csrf:'bad'})).statusCode,403);
  assert.equal((await get(a,'/history')).json().items.length,0);
  const machine=(await post(c,{action:'issue',label:'test',manage_assets:'1'},'/settings/tokens')).body.match(/ads_[a-f0-9]{64}/)[0];
  const cli=()=>promisify(execFile)(process.execPath,[fileURLToPath(new URL('../../cli/aidatastory.mjs',import.meta.url)),'whoami','--json'],
    {env:{ADS_NO_KEYCHAIN:'1',AIDATASTORY_URL:url,AIDATASTORY_TOKEN:machine}});
  await cli();
  await db.query(`INSERT INTO document_drafts(owner_id,doc_id,base_version,kind,content,visibility)
    VALUES($1,$2,-1,'capture_chat','{"grant":"test","turns":[]}','private')`,[c.id,randomUUID()]);
  const results=await Promise.all([change(a,disabled,'disable'),change(a,disabled,'disable')]);
  assert.deepEqual(results.map(x=>x.statusCode).sort(),[200,409]);
  assert.equal((await db.query("SELECT content ? 'grant' AS active FROM document_drafts WHERE owner_id=$1",[c.id])).rows[0].active,false);
  assert.equal(await store.actor(c.token),undefined);
  await assert.rejects(cli(),{code:3});
  assert.equal((await change(a,await row(a,c),'restore')).statusCode,200);
  assert.equal(await store.actor(c.token),undefined);
  await assert.rejects(cli(),{code:3});
  const login=await post({},{email:'testgamma@example.test',password},'/login');
  assert.equal(login.statusCode,303);
  const fresh=sessionToken(login.headers['set-cookie']);
  assert.ok(await store.actor(fresh));
  assert.equal((await change(a,disabled,'disable')).statusCode,409);
  const events=(await get(a,'/history?id='+c.id)).json().items;
  assert.deepEqual(events.map(e=>e.action),['restore','disable']);
  assert.ok(events.every(e=>e.reason==='权限复核'&&e.target_id===c.id&&e.actor_id===a.id));
  assert.doesNotMatch(JSON.stringify(events),/role|password|@example/);
  const remove=who=>post(who,{action:'delete',password,confirm:'1'},'/settings/security');
  assert.equal((await remove(a)).statusCode,409);
  assert.equal((await remove(b)).statusCode,303);
  assert.equal((await change(a,await row(a,b),'restore')).statusCode,409);
  assert.equal((await db.query("SELECT id FROM users WHERE role='admin' AND disabled_at IS NULL")).rows.length,1);
  // Simulate ambiguous legacy records without granting authority to either.
  await db.query("UPDATE users SET role='admin' WHERE id=$1",[c.id]);
  assert.equal((await get(a,'/list')).statusCode,403);
  assert.equal((await get({cookie:'ads_session='+fresh},'/history')).statusCode,403);
  assert.equal((await change(a,disabled,'disable')).statusCode,403);
  await db.query("UPDATE users SET role='member' WHERE id=$1",[c.id]);
  await db.query(`INSERT INTO users(id,nickname,email,password_hash)
    SELECT gen_random_uuid(),'同名','seed'||i||'@example.test','fixture' FROM generate_series(1,55) i`);
  const seen=new Set();
  let cursor='';
  do{
    const batch=await list(a,'?q=同名&cursor='+cursor);
    batch.items.forEach(x=>seen.add(x.id));
    cursor=batch.cursor;
  }while(cursor);
  assert.equal(seen.size,55);
});
