import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb} from '../dist/db.js';
import {midnight,retentionIO} from '../dist/assets/visit-store.js';
import {Coverage,dailyVisits,rollupVisits} from '../dist/assets/visit-daily.js';
import {maintenanceSignal} from '../scripts/visit-events-check.mjs';

test('Shanghai close is atomic, idempotent and separates zero, missing and surviving history',async t=>{
  const db=await openDb({dataDir:'memory://'});
  const signal=maintenanceSignal(t.mock,retentionIO);
  t.after(async()=>{signal.restore();await db.close();});
  const day=86400000,today=midnight(Date.now()),guest='a'.repeat(64),user=randomUUID();
  for(const [time,page,who] of [[today-2*day,'home',guest],[today-day,'home',guest],
    [today-day,'discover',guest],[today-1,'discover',user],[today,'home',guest]]){
    await db.query('INSERT INTO ads_ext_visit_events VALUES ($1,$2,$3,$4,$5)',
      [randomUUID(),who===guest?'guest':'user',who,page,new Date(time)]);
  }
  const coverage=new Coverage();
  await rollupVisits(db,coverage);
  await rollupVisits(db,new Coverage());
  const history=await dailyVisits(db,null);
  assert.equal(history.next,null);
  assert.deepEqual(history.items.slice(0,3).map(d=>[d.status,d.views,d.visitors]),
    [['partial',3,2],['partial',1,1],['missing',null,null]]);
  assert.deepEqual(history.items[0].pages.map(p=>[p.page,p.views,p.visitors]),[['discover',2,2],['home',1,1]]);
  assert.equal((await db.query('SELECT * FROM ads_ext_visit_daily')).rows.length,5);
  assert.ok(!JSON.stringify(history).includes(guest)&&!JSON.stringify(history).includes(user));
  // A date exactly outside the first page remains visible after detail cleanup.
  await db.query('TRUNCATE ads_ext_visit_events');
  await db.query('INSERT INTO ads_ext_visit_daily VALUES ($1,$2::date-31,0,1,0,2,false)',
    [randomUUID(),new Date(today+28800000).toISOString().slice(0,10)]);
  const page=await dailyVisits(db,null);
  assert.deepEqual(page.items,history.items);
  assert.equal(page.next,page.items.at(-1).date);
  const older=await dailyVisits(db,page.next);
  assert.equal(older.items[0].views,2);
  assert.equal(older.next,null);
  await db.query('TRUNCATE ads_ext_visit_daily');
  const continuous=new Coverage();
  for(let time=today-day;time<=Date.now();time+=60000)continuous.observe(time,true);
  await rollupVisits(db,continuous);
  const [zero,missing]=(await dailyVisits(db,null)).items;
  assert.deepEqual([zero.status,zero.views,missing.status,missing.views],['complete',0,'missing',null]);
});

test('busy cleanup, interrupted transaction and lost commit acknowledgement converge after restart',async t=>{
  const db=await openDb({dataDir:'memory://'});
  t.after(()=>db.close());
  const yesterday=new Date(midnight(Date.now())-1);
  await db.query("INSERT INTO ads_ext_visit_events VALUES ($1,'guest',$2,'home',$3)",[randomUUID(),'f'.repeat(64),yesterday]);
  const stored=async()=>Number((await db.query('SELECT count(*) AS n FROM ads_ext_visit_daily')).rows[0].n);
  const fault=phase=>({...db,serialized:async(key,work)=>{
    assert.equal(key,'ads_ext_visit_events');
    let inserts=0;
    const value=await db.serialized(key,conn=>work({query:async(sql,args)=>{
      if(sql.includes('pg_try_advisory_xact_lock')&&phase==='busy')return {rows:[{held:false}]};
      if(sql.includes('INSERT INTO ads_ext_visit_daily')&&++inserts===2&&phase==='abort')throw Error('abort');
      return conn.query(sql,args);
    }}));
    if(phase==='lost')throw Error('lost');
    return value;
  }});
  await rollupVisits(fault('busy'),new Coverage());
  assert.equal(await stored(),0);
  await assert.rejects(rollupVisits(fault('abort'),new Coverage()),/abort/);
  assert.equal(await stored(),0);
  await assert.rejects(rollupVisits(fault('lost'),new Coverage()),/lost/);
  assert.equal(await stored(),2);
  await rollupVisits(db,new Coverage());
  assert.equal(await stored(),2);
});

test('daily scheduler starts once, never overlaps, drains before close and stays closed',async t=>{
  const {visitScheduler}=await import('../dist/assets/visit-daily.js');
  const block=Promise.withResolvers();
  let tick,started=0,closed=false;
  const timer={unref(){return timer;}};
  t.mock.method(globalThis,'setInterval',(fn,ms)=>{assert.equal(ms,60000);tick=fn;return timer;});
  t.mock.method(globalThis,'clearInterval',value=>assert.equal(value,timer));
  const runner=visitScheduler({query:async sql=>{
    if(sql.includes('clock_timestamp')){
      started++;
      await block.promise;
      return {rows:[{stamp:new Date()}]};
    }
    return {rows:[]};
  }});
  runner.start();runner.start();tick();
  assert.equal(started,1);
  const drained=runner.close().then(()=>{closed=true;});
  await Promise.resolve();
  assert.equal(closed,false);
  block.resolve();await drained;
  runner.start();tick();
  assert.equal(started,1);
});
