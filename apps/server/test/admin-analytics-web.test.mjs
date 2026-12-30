import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {axisStep,buckets,latestRead,pageBounds,shanghai,dailyPage,accessResult} from '../../web/admin-analytics.mjs';

test('Shanghai calendar labels, partial current hour and unobserved slots',()=>{
  const end='2026-12-23T16:42:00Z';
  assert.equal(shanghai('2026-12-23T15:59:59Z'),'2026/12/23 23:59:59');
  assert.equal(shanghai('2026-12-23T16:00:00Z'),'2026/12/24 00:00:00');
  const trend=[15,16,17].map(hour=>({time:'2026-12-23T'+hour+':00:00Z',views:0}));
  const data={days:1,end,trend,collection:{start:'2026-12-23T16:10:00Z'}};
  const [before,current,next]=buckets(data);
  assert.equal(before.range,'2026/12/23 23:00–24:00');
  assert.equal(before.missing,'未覆盖');
  assert.equal(current.value,'0 次 · 未结束');
  assert.equal(next.missing,'尚未开始');
  assert.equal(buckets({...data,collection:{start:null}})[1].missing,'未覆盖');
  const day=buckets({...data,days:7,trend:trend.slice(1)})[0];
  assert.equal(day.range,'2026/12/24');
  assert.equal(day.current,true);
});

test('view scale starts at zero with four integer intervals and does not clip the maximum',()=>{
  for(const max of [0,1,4,7,10,11,99,120,9999,105001,1_000_000]) {
    const step=axisStep(max);
    assert(Number.isInteger(step)&&step>0&&step*4>=max);
  }
});

test('visitor and timeline offsets use the snapshot total, including a partial last page',()=>{
  const bounds=(offset,n,total)=>pageBounds({offset,limit:20,items:Array(n),total});
  assert.deepEqual(bounds(0,20,21),{start:1,end:20,remaining:1,previous:0,next:20});
  assert.deepEqual(bounds(20,1,21),{start:21,end:21,remaining:0,previous:0,next:40});
  assert.equal(bounds(0,0,0).start,0);
});

test('old ranges, late errors and responses after closing a detail cannot repaint the screen',async()=>{
  const read=latestRead(),rendered=[];
  const show=data=>rendered.push(data);
  for(const action of ['resolve','reject','cancel']){
    const gate=Promise.withResolvers();
    let signal;
    const old=read.run(s=>{signal=s;return gate.promise;},show,show);
    if(action==='cancel')read.cancel();
    else await read.run(async()=>'new',show,show);
    assert(signal.aborted);
    gate[action==='reject'?'reject':'resolve']('old');
    await old;
  }
  assert.deepEqual(rendered,['new','new']);
});

test('admin UI uses private, same-origin requests and no persisted visitors or HTML injection',async()=>{
  const src=await readFile(new URL('../../web/admin-analytics.mjs',import.meta.url),'utf8');
  assert.match(src,/credentials:'same-origin'/);
  assert.match(src,/cache:'no-store'/);
  assert.match(src,/method:'POST'/);
  assert.doesNotMatch(src,/\b(?:innerHTML|outerHTML|insertAdjacentHTML|sessionStorage|localStorage|indexedDB|pushState|replaceState|sendBeacon|console)\b/);
});

test('permission failures require a matching response, never a guess from a 403',()=>{
  const result=(status,code)=>accessResult(status,{ok:false,code});
  assert.equal(result(401,'SESSION'),'session');
  assert.equal(result(403,'DENIED'),'denied');
  for(const code of ['ORIGIN','CSRF'])assert.equal(result(403,code),'verification');
  assert.equal(result(401,'DENIED'),'unknown');
  assert.equal(result(403,'unrecognized'),'unknown');
  assert.equal(accessResult(403,null),'unknown');
  assert.equal(accessResult(403,{ok:true,code:'DENIED'}),'unknown');
});

test('daily coverage distinguishes missing, incomplete and recorded zero without summing dates',()=>{
  const zero={date:'2028-03-01',status:'complete',visitors:0,guests:0,users:0,views:0,pages:[]};
  const partial={date:'2028-02-29',status:'partial',visitors:2,guests:1,users:1,views:4,
    pages:[{page:'home',label:'宣传首页',views:4,visitors:2}]};
  const missing={date:'2028-02-28',status:'missing',visitors:null,guests:null,users:null,views:null,pages:[]};
  const page={items:[zero,partial,missing],next:'2028-02-28'};
  assert.deepEqual(dailyPage(page),page);
  const extended={...partial,key:'not-for-presentation',name:'not-for-presentation'};
  assert.deepEqual(dailyPage({items:[extended],next:null}),{items:[partial],next:null});
  assert.throws(()=>dailyPage({...page,items:[partial,zero]}));
  assert.throws(()=>dailyPage({...page,items:[{...missing,views:0}]}));
  assert.throws(()=>dailyPage({...page,items:[{...zero,date:'2028-02-30'}]}));
  assert.throws(()=>dailyPage({...page,items:[{...partial,guests:null}]}));
  assert.throws(()=>dailyPage({...page,items:[{...partial,users:3}]}));
  assert.throws(()=>dailyPage({...page,items:[{...missing,pages:partial.pages}]}));
  assert.throws(()=>dailyPage({...page,items:[]}));
  assert.throws(()=>dailyPage({...page,items:Array(31).fill(zero)}));
});
