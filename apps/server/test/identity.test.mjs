import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';

test('real account lifecycle, persisted settings, and server-side permission boundaries', async t => {
  const { openDb } = await import('../dist/db.js');
  const { createApp } = await import('../dist/app.js');
  const dir = await mkdtemp(join(tmpdir(),'ads-identity-'));
  let db,app,adminPool,schema;
  t.after(async()=>{
    try { await app?.close(); await db?.close(); }
    finally {
      if(adminPool) try { if(schema) await adminPool.query('DROP SCHEMA '+schema+' CASCADE'); } finally { await adminPool.end(); }
      await rm(dir,{recursive:true});
    }
  });
  const opts={dataDir:dir};
  if(process.env.ADS_TEST_DATABASE_URL) {
    const url=new URL(process.env.ADS_TEST_DATABASE_URL);
    if(!['127.0.0.1','localhost'].includes(url.hostname)||url.pathname!=='/ads_test') throw new Error('Only a disposable local ads_test database is allowed');
    adminPool=new pg.Pool({connectionString:url.href,max:1});
    const candidate='test_'+randomUUID().replaceAll('-','');
    await adminPool.query('CREATE SCHEMA '+candidate);
    schema=candidate;
    url.searchParams.set('options','-c search_path='+schema);
    opts.databaseUrl=url.href;
  }
  db = await openDb(opts);
  async function start(){
    const origin='https://aidatastory.test';
    const server=createApp(db,{origin,additionalOrigins:['https://www.iceblueai.com']});
    const call=async(path,{form,cookie,originHeader=origin}={})=>{
      const result=await server.inject({method:form?'POST':'GET',url:path,
        headers:{...(form?{origin:originHeader,'content-type':'application/x-www-form-urlencoded'}:{}),...(cookie?{cookie}:{})},
        payload:form?new URLSearchParams(form).toString():undefined});
      return {status:result.statusCode,headers:new Headers(result.headers),text:()=>result.body};
    };
    return {call,close:()=>server.close()};
  }
  app=await start();
  const readCookie=r=>r.headers.get('set-cookie').split(';')[0];
  const csrf=async(cookie)=>(await (await app.call('/settings',{cookie})).text()).match(/name="csrf" value="([^"]+)"/)[1];
  const login={email:'test@example.com',password:'a'};
  const reg={...login,user_code:'StarTest', nickname:'星图测试',role:'admin'};
  assert.equal((await app.call('/discover')).status,200);
  const discover=await (await app.call('/discover')).text();
  assert.match(discover,/<a[^>]+href="\/login"[^>]*>登录 \/ 注册<\/a>/);
  assert.doesNotMatch(discover,/<a[^>]+href="\/register"/);
  assert.match(await (await app.call('/login')).text(),/href="\/register">注册账号/);
  assert.equal((await app.call('/admin/topics')).status,401);
  for(const path of ['/register','/login']) {
    const passwordInput=(await (await app.call(path)).text()).match(/<input[^>]+type="password"[^>]*>/)?.[0]??'';
    assert.match(passwordInput,/\brequired\b/);
    assert.doesNotMatch(passwordInput,/\b(minlength|maxlength|pattern)=/);
  }
  assert.equal((await app.call('/register',{form:{...reg,password:''}})).status,400);
  assert.equal((await app.call('/register',{form:reg,originHeader:'https://untrusted.example'})).status,403);
  for(const originHeader of ['http://www.iceblueai.com','https://www.iceblueai.com.evil.test','null','https://www.iceblueai.com, https://untrusted.example']){
    assert.equal((await app.call('/login',{form:login,originHeader})).status,403);
  }
  const created=await app.call('/register',{form:reg});
  assert.equal(created.status,303); assert.equal(created.headers.get('location'),'/settings');
  assert.match(created.headers.get('set-cookie'),/HttpOnly; SameSite=Lax/);
  assert.match(created.headers.get('set-cookie'),/; Secure/);
  const cookie=readCookie(created);
  assert.equal((await app.call('/register',{form:{...reg,user_code:'Duplicate',email:login.email.toUpperCase()}})).status,409);
  assert.equal((await app.call('/admin/topics',{cookie})).status,403);
  assert.doesNotMatch(await (await app.call('/settings',{cookie})).text(),/href="\/admin\/topics"/);
  const record=(await db.query('SELECT role,password_hash FROM users WHERE email=$1',[login.email])).rows[0];
  assert.equal(record.role,'member'); assert.notEqual(record.password_hash,login.password);
  assert.equal((await db.query('SELECT token_hash FROM sessions')).rows.some(row=>cookie.endsWith(row.token_hash)),false);
  assert.equal((await app.call('/settings',{cookie,form:{interests:'knowledge'}})).status,403);
  assert.equal((await app.call('/settings',{cookie,form:{csrf:await csrf(cookie),interests:'unknown'}})).status,400);
  assert.equal((await app.call('/settings',{cookie,form:{csrf:await csrf(cookie),interests:'knowledge',nickname:'<script>星图</script>',bio:'本地测试'}})).status,303);
  const logout=await app.call('/logout',{cookie,form:{csrf:await csrf(cookie)}});
  assert.equal(logout.status,303);
  assert.equal((await app.call('/settings',{cookie})).headers.get('location'),'/login');
  await app.close(); app=null; await db.close(); db=null;
  db=await openDb(opts); app=await start();
  assert.equal((await app.call('/login',{form:{...login,password:'wrong-password'}})).status,401);
  const logged=await app.call('/login',{form:login,originHeader:'https://www.iceblueai.com'});
  assert.equal(logged.status,303); const current=readCookie(logged);
  assert.notEqual(current,cookie);
  const settings=await (await app.call('/settings',{cookie:current})).text();
  const long={email:'long@example.com',password:'長'.repeat(200)};
  assert.equal((await app.call('/register',{form:{...long,user_code:'LongPass',nickname:'长密码测试'}})).status,303);
  assert.equal((await app.call('/login',{form:long})).status,303);
  assert.match(settings,/value="knowledge" checked/);
  assert.match(settings,/&lt;script&gt;星图&lt;\/script&gt;/);
  assert.equal((await app.call('/settings',{cookie:current,form:{csrf:await csrf(current)}})).status,303);
  assert.doesNotMatch(await (await app.call('/settings',{cookie:current})).text(),/value="knowledge" checked/);
  await db.query('UPDATE users SET role=$1 WHERE email=$2',['admin',login.email]);
  const admin=await app.call('/admin/topics',{cookie:current});
  assert.equal(admin.status,200); assert.match(await admin.text(),/知识管理/);
  await db.query('UPDATE sessions SET expires_at=now()');
  assert.equal((await app.call('/admin/topics',{cookie:current})).status,401);
});
