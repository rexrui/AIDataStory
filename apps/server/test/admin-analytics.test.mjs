import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {csrfFor} from '../dist/identity/security.js';
import {recordVisit,retentionIO,visitPolicy,midnight} from '../dist/assets/visit-store.js';
import {maintenanceSignal} from '../scripts/visit-events-check.mjs';

const origin='http://127.0.0.1:61234',root='/admin/analytics';
test('analytics: protected assets, consent gate, Shanghai buckets, isolated snapshots and revocation',async t=>{
  const db=await openDb({dataDir:'memory://'}),app=createApp(db,{origin}),store=identityStore(db);
  t.after(async()=>{await app.close();await db.close();});
  async function seed(code){
    const token=await store.register(code+'@example.test','示例昵称','unused',code);
    return {token,cookie:'ads_session='+token,csrf:csrfFor(token),id:(await store.actor(token)).id};
  }
  const owner=await seed('OnlyOwner'),member=await seed('Visitor');
  await db.query("UPDATE users SET role='admin' WHERE id=$1",[owner.id]);
  const request=(who,path,body,headers={})=>app.inject({url:root+path,method:body?'POST':'GET',
    headers:{origin,host:new URL(origin).host,cookie:who.cookie||'',...headers},payload:body?{csrf:who.csrf,...body}:undefined});
  async function ok(path,body){
    const res=await request(owner,'/'+path,body);
    assert.equal(res.statusCode,200,path+' '+res.body);
    assert.doesNotMatch(res.body,new RegExp(owner.id+'|'+member.id+'|'+'a'.repeat(64)));
    return res.json();
  }
  for(const path of ['','/admin-analytics.css','/admin-analytics.mjs','/check','/summary','/visitors','/trail','/daily']){
    const body=/^\/(check|summary|visitors|trail|daily)$/.test(path)?{}:undefined;
    for(const [who,headers,expected] of [[{}, {},401],[member,{},403],[owner,{authorization:'Bearer denied'},403]]){
      const res=await request(who,path,body,headers);
      assert.equal(res.statusCode,expected,path);
      assert.equal(res.headers['cache-control'],'private, no-store');
    }
    if(!body){
      const res=await request(owner,path);
      assert.equal(res.statusCode,200);
      assert.equal(res.headers['cache-control'],'private, no-store');
      assert.equal(res.headers.etag,undefined);
      if(!path){
        assert.match(res.body,/id="admin-analytics"/);
        assert.doesNotMatch(res.body,/data-account|示例昵称|data-assistant-toggle|data-visit-proof/);
      }
    }
  }
  assert.equal((await request(owner,'/summary',{days:1,csrf:member.csrf})).statusCode,403);
  assert.equal((await request(owner,'/summary',{days:1},{origin:'https://example.invalid'})).statusCode,403);
  assert.equal((await request(owner,'/summary',{days:1,url:'forbidden'})).statusCode,400);
  assert.equal((await request(owner,'/daily',{before:null,csrf:member.csrf})).json().code,'CSRF');
  for(const headers of [{'sec-fetch-mode':'cors'},{'sec-fetch-site':'same-site'},
    {host:'127.0.0.1:80','x-forwarded-host':new URL(origin).host,'sec-fetch-site':'same-origin','sec-fetch-mode':'same-origin'}]){
    assert.equal((await request(owner,'/daily',{before:null},headers)).json().code,'ORIGIN');
  }
  for(const body of [{before:'2026-02-30'},{before:null,subject:owner.id},{}])
    assert.equal((await request(owner,'/daily',body)).statusCode,400);
  const history=await ok('daily',{before:null});
  assert.equal(history.items.length,30);
  assert.ok(history.items.every(d=>d.status==='missing'&&d.views===null));
  const signal=maintenanceSignal(t.mock,retentionIO);
  t.after(()=>signal.restore());
  assert.equal(visitPolicy.status().active,true);
  const guest={id:randomUUID(),page:'home',subject:'a'.repeat(64),kind:'guest'};
  const user={id:randomUUID(),page:'asset',subject:member.id,kind:'user'};
  assert.equal(await recordVisit(db,guest,()=>true,''),true);
  assert.equal(await recordVisit(db,guest,()=>true,''),false);
  await assert.rejects(recordVisit(db,user,()=>true,owner.token));
  await assert.rejects(recordVisit(db,user,()=>false,member.token));
  assert.equal(await recordVisit(db,user,()=>true,member.token),true);
  const today=midnight(Date.now()),day=86400000;
  const add=(date,subject,page)=>db.query("INSERT INTO ads_ext_visit_events VALUES ($1,'guest',$2,$3,$4)",[randomUUID(),subject,page,new Date(date)]);
  await add(today-29*day,'b'.repeat(64),'discover');
  await add(today-29*day-1,'c'.repeat(64),'discover');
  for(let i=0;i<21;i++)await add(today-day,i.toString(16).padStart(64,'0'),'home');
  for(let i=0;i<20;i++)await add(today-day,guest.subject,'edit');
  const one=await ok('summary',{days:1}),week=await ok('summary',{days:7}),month=await ok('summary',{days:30});
  assert.deepEqual([one.views,one.users,one.guests,one.trend.length],[2,1,1,24]);
  assert.deepEqual([week.views,week.visitors,month.views,month.visitors],[43,23,44,24]);
  assert.equal(month.trend.reduce((n,row)=>n+row.views,0),44);
  assert.equal(month.pages.find(r=>r.page==='edit').visitors,1);
  const {snapshot}=month,filter={snapshot,kind:'guest',page:'home',offset:0};
  await add(Date.now(),'d'.repeat(64),'home');
  const first=await ok('visitors',filter),second=await ok('visitors',{...filter,offset:20});
  assert.deepEqual([first.total,first.items.length,second.items.length],[22,20,2]);
  assert.equal(new Set([...first.items,...second.items].map(v=>v.key)).size,22);
  const {key}=first.items[0];
  const trail=await ok('trail',{snapshot,key,offset:0}),last=await ok('trail',{snapshot,key,offset:20});
  assert.equal(trail.total,21);
  assert.ok(trail.items.every(r=>r.page==='edit'));
  assert.equal(last.items[0].page,'home');
  assert.equal((await ok('visitors',{...filter,page:null,kind:'user'})).items[0].code,'Visitor');
  assert.equal((await request(owner,'/trail',{snapshot:week.snapshot,key,offset:0})).statusCode,409);
  assert.equal((await request(owner,'/trail',{snapshot,key:member.id,offset:0})).statusCode,409);
  assert.equal((await request(owner,'/visitors',{...filter,offset:-1})).statusCode,400);
  assert.equal((await request(owner,'/visitors',{...filter,page:'constructor'})).statusCode,400);
  const other=await store.issue(owner.id,'');
  assert.equal((await request({cookie:'ads_session='+other,csrf:csrfFor(other)},'/visitors',filter)).statusCode,409);
  const tomorrow=t.mock.method(Date,'now',()=>today+day);
  assert.equal((await request(owner,'/visitors',filter)).statusCode,409);
  tomorrow.mock.restore();
  signal.invalidate();
  assert.equal((await ok('summary',{days:7})).collection.reason,'retention');
  await assert.rejects(recordVisit(db,{...guest,id:randomUUID()},()=>true,''));
  await db.query("UPDATE users SET role='member' WHERE id=$1",[owner.id]);
  assert.equal((await request(owner,'/trail',{snapshot,key,offset:0})).statusCode,403);
});

test('visit ledger fails closed on an overdue row, missed heartbeat or exhausted quota',async t=>{
  const db=await openDb({dataDir:'memory://'});
  t.after(()=>db.close());
  const signal=maintenanceSignal(t.mock,retentionIO);
  t.after(()=>signal.restore());
  const account='a'.repeat(64);
  const write=()=>recordVisit(db,{id:randomUUID(),kind:'guest',subject:account,page:'discover'},()=>true,'');
  const heartbeat=Number(process.env.ADS_VISIT_START)+86400;
  const clock=t.mock.method(Date,'now',()=>heartbeat*1000+600000);
  assert.equal(visitPolicy.status().reason,'retention');
  clock.mock.mockImplementation(()=>heartbeat*1000-1);
  assert.equal(visitPolicy.status().reason,'retention');
  clock.mock.restore();
  const end=process.env.ADS_VISIT_UNTIL;
  process.env.ADS_VISIT_UNTIL=String(heartbeat);
  assert.equal(visitPolicy.status().reason,'expired');
  process.env.ADS_VISIT_UNTIL=end;
  const prior=process.env.ADS_VISIT_CONTINUOUS;
  t.after(()=>{
    if(prior===undefined)delete process.env.ADS_VISIT_CONTINUOUS;
    else process.env.ADS_VISIT_CONTINUOUS=prior;
  });
  process.env.ADS_VISIT_CONTINUOUS='1';
  assert.equal(visitPolicy.status().reason,'off');
  delete process.env.ADS_VISIT_UNTIL;
  assert.equal(visitPolicy.status().active,true);
  delete process.env.ADS_VISIT_CONTINUOUS;
  assert.equal(visitPolicy.status().reason,'off');
  process.env.ADS_VISIT_CONTINUOUS='true';
  assert.equal(visitPolicy.status().reason,'off');
  process.env.ADS_VISIT_CONTINUOUS='1';
  const uid=process.env.ADS_VISIT_GC_UID;
  delete process.env.ADS_VISIT_GC_UID;
  assert.equal(visitPolicy.status().active,false);
  process.env.ADS_VISIT_GC_UID=uid;
  const from=process.env.ADS_VISIT_START;
  process.env.ADS_VISIT_START=String(heartbeat+3600);
  assert.equal(visitPolicy.status().active,false);
  process.env.ADS_VISIT_START=from;
  // Exercise the same overdue, heartbeat and quota gates in continuous mode.
  const stale=new Date(heartbeat*1000-720*3600000-1);
  await db.query("INSERT INTO ads_ext_visit_events VALUES($1,'guest',$2,'home',$3)",[randomUUID(),account,stale]);
  await assert.rejects(write(),/paused/);
  // Simulate independent maintenance using only the in-memory fixture owner.
  await db.query('TRUNCATE ads_ext_visit_events');
  assert.equal(await write(),true);
  await db.query(`INSERT INTO ads_ext_visit_events
    SELECT gen_random_uuid(),'guest',$1,'asset',now() FROM generate_series(1,59)`,[account]);
  await assert.rejects(write(),/Visitor limit/);
  await db.query(`INSERT INTO ads_ext_visit_events
    SELECT gen_random_uuid(),'guest',repeat('b',64),'asset',now() FROM generate_series(1,540)`);
  await assert.rejects(write(),/Site visit limit/);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM ads_ext_visit_events')).rows[0].n,600);
});

test('a visit still awaiting INSERT rolls back on withdrawal, session expiry or lost maintenance',async t=>{
  const db=await openDb({dataDir:'memory://'}),store=identityStore(db);
  t.after(()=>db.close());
  const signal=maintenanceSignal(t.mock,retentionIO);
  t.after(()=>signal.restore());
  const token=await store.register('hold@example.test','示例用户','unused','HoldUser');
  const subject=(await store.actor(token)).id;
  for(const reason of ['withdraw','session','maintenance']){
    const entered=Promise.withResolvers(),release=Promise.withResolvers();
    let valid=true;
    const delayed={serialized:(key,work)=>db.serialized(key,conn=>work({
      ...conn,async query(sql,args){
        const result=await conn.query(sql,args);
        if(sql.startsWith('INSERT INTO ads_ext_visit_events')){
          entered.resolve();
          await release.promise;
          // Model an expired session becoming visible at the post-INSERT read.
          if(reason==='session')await conn.query("UPDATE sessions SET expires_at=clock_timestamp()-interval '1 second' WHERE user_id=$1",[subject]);
        }
        return result;
      }
    }))};
    const pending=recordVisit(delayed,{id:randomUUID(),kind:'user',subject,page:'asset'},()=>valid,token);
    await Promise.race([entered.promise,pending.then(()=>assert.fail('missing INSERT barrier'))]);
    if(reason==='withdraw')valid=false;
    if(reason==='maintenance')signal.invalidate();
    release.resolve();
    await assert.rejects(pending,reason==='session'?/Session expired/:/Collection paused/);
    assert.equal((await db.query('SELECT id FROM ads_ext_visit_events')).rows.length,0);
  }
});
