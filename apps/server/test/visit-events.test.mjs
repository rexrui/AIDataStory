import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {csrfFor,digest} from '../dist/identity/security.js';
import {maintenanceSignal} from '../scripts/visit-events-check.mjs';
import {retentionIO,visitPolicy} from '../dist/assets/visit-store.js';

const origin='https://visits.test',host='visits.test';
const marketingDir=new URL('../../../outputs/aidatastory-homepage/',import.meta.url).pathname;
const proof=html=>html.match(/ data-visit-proof="([^"]+)"/)?.[1];
const profile=token=>'ads_session='+token;
const guestCookie=res=>res.cookies.find(c=>c.name==='ads_visit_guest'&&c.value);
const display=res=>({proof:proof(res.body),view:0});

async function setup(t){
 const signal=maintenanceSignal(t.mock,retentionIO);
 t.after(()=>signal.restore());
 assert.equal(visitPolicy.status().active,true);
 const db=await openDb({dataDir:'memory://'});
 const app=createApp(db,{origin,marketingDir,additionalOrigins:['https://alias.test']});
 t.after(async()=>{await app.close();await db.close();});
 const rows=async()=>(await db.query('SELECT * FROM ads_ext_visit_events ORDER BY created_at,id')).rows;
 const get=(url,cookie='',headers={})=>app.inject({url,headers:{host,cookie,...headers}});
 const request=(op,payload,cookie='',headers={})=>app.inject({method:'POST',url:'/visits/'+op,headers:{host,origin,cookie,...headers},payload});
 const post=async(op,payload,cookie='',expected=204,headers={})=>{
  const res=await request(op,payload,cookie,headers);
  assert.equal(res.statusCode,expected,op+' status '+res.statusCode);
  assert.match(res.headers['cache-control'],/no-store/);
  return res;
 };
 const first=async (url='/',headers={})=>{
  const page=await get(url,'',headers);
  const c=guestCookie(page);
  assert.ok(c?.httpOnly&&c.secure&&c.sameSite==='Lax'&&c.maxAge>0&&c.maxAge<=2592000);
  assert.ok(!page.body.includes(c.value));
  return {cookie:c.name+'='+c.value,body:display(page),subject:digest(c.value)};
 };
 return {app,db,rows,get,post,first,disable:()=>{signal.invalidate();assert.equal(visitPolicy.status().reason,'retention');}};
}

test('administrative reviews never acquire a visit proof through shared product routes',async t=>{
 const {db,get,post,rows}=await setup(t),store=identityStore(db);
 const token=await store.register('review@example.test','审核示例','unused','ReviewExample');
 const {id}=await store.actor(token);
 await db.query("UPDATE users SET role='admin' WHERE id=$1",[id]);
 const cookie=profile(token);
 const {assetStore}=await import('../dist/assets/store.js');
 const {contentFrom}=await import('../dist/assets/model.js');
 const item=await assetStore(db).create(id,'ai_app',contentFrom('ai_app',{title:'示例排班',summary:'排班记录',topic:'office',body:'按周排班'}),'draft',false);
 const path='/workspace/'+item;
 for(const [url,page] of [['/discover','discover'],['/discover?scope=mine','workspace'],['/workspace','workspace'],[path,'edit'],[path+'?read=1','asset']]){
  const res=await get(url,cookie);
  assert.equal(res.statusCode,200);
  assert.ok(res.body.includes('data-visit-page="'+page+'"'),page);
  await post('view',{proof:proof(res.body),view:0},cookie);
 }
 await db.query('UPDATE assets SET deleted_at=now() WHERE id=$1',[item]);
 for(const url of ['/discover?duplicates=1','/discover?view=list&duplicates=1&done=1',
   '/discover?deleted=1','/discover?scope=mine&deleted=1&view=list','/workspace?status=deleted',path,path+'?read=1']){
  const res=await get(url,cookie);
  assert.equal(res.statusCode,200,url.split('?')[0]);
  assert.equal(Boolean(proof(res.body)),false,'management page received a visit proof');
  assert.doesNotMatch(res.body,/id="visit-settings"|src="\/visit-events.mjs/);
 }
 assert.equal((await rows()).length,5);
});

test('first visible guest page needs no prior action, second document keeps the same minimal identity',async t=>{
 const {get,post,first,rows}=await setup(t);
 const {cookie,body,subject}=await first();
 assert.equal((await rows()).length,0);
 const next=await get('/discover?view=list',cookie);
 assert.equal(next.cookies.length,0);
 assert.match(next.body,/data-visit-page="discover"/);
 assert.doesNotMatch(next.body,/visit-settings|visit-preferences|visit-events\.css|data-choice|统计设置/);
 assert.notEqual(body.proof,display(next).proof);
 const asset=await get('/visit-events.mjs');
 assert.equal(asset.statusCode,200);
 assert.ok(next.body.includes('integrity="sha256-'+createHash('sha256').update(asset.rawPayload).digest('base64')+'" referrerpolicy="no-referrer"'));
 assert.doesNotMatch(asset.body,/ads_session|ads_visit_guest|document\.title|location\.|localStorage|sessionStorage|\/visits\/choice|统计设置/);
 assert.equal((await get('/visit-events.css')).statusCode,404);
 await post('choice',{allow:true,proof:body.proof},cookie,404);
 await Promise.all([post('view',body,cookie),post('view',body,cookie)]);
 await post('view',{...body,view:1},cookie);
 await post('view',display(next),cookie);
 const ledger=await rows();
 assert.equal(ledger.length,3);
 assert.ok(ledger.every(e=>e.kind==='guest'&&e.subject===subject));
 assert.deepEqual(ledger.map(e=>e.page).sort(),['discover','home','home']);
});

test('explicit opt-out wins for guest and account, including legacy cookies and authentication transitions',async t=>{
 const {db,app,get,post,rows,first}=await setup(t);
 const {cookie,body}=await first();
 const token=await identityStore(db).register('optout@example.test','Opt out','fixture','OptOutDemo');
 const member=profile(token);
 for(const c of ['ads_visit_choice=no',cookie+'; ads_visit_choice=no',member+'; ads_visit_choice=no','ads_visit_choice=yes; ads_visit_choice=no']){
  const page=await get('/discover',c);
  assert.doesNotMatch(page.body,/visit-events|data-visit-proof/);
  assert.ok(page.cookies.every(c=>!c.value&&c.name!=='ads_visit_choice'));
  await post('view',body,c,403);
 }
 const logout=await app.inject({method:'POST',url:'/logout',headers:{host,origin,cookie:member+'; ads_visit_choice=no'},payload:{csrf:csrfFor(token)}});
 assert.equal(logout.statusCode,303);
 assert.ok(!logout.cookies.some(c=>c.name==='ads_visit_choice'));
 const old='ads_visit_00000000-0000-4000-8000-000000000000';
 const migrated=await get('/','ads_visit_choice=yes.legacy; '+old+'='+'a'.repeat(64));
 assert.ok(guestCookie(migrated));
 assert.ok(migrated.cookies.some(c=>c.name===old&&!c.value));
 assert.ok(!migrated.cookies.some(c=>c.name==='ads_visit_choice'&&c.value));
 assert.deepEqual(await rows(),[]);
});

test('only successful top-level public templates get a proof and maintenance failure prevents all writes',async t=>{
 const {get,post,first,rows,disable}=await setup(t);
 for(const url of ['/login','/register','/recover','/settings','/admin/analytics','/workspace','/assets/not-an-id','/healthz','/cli/README.md','/api/v1/assets','/discover?scope=mine']){
  const page=await get(url);
  assert.equal(proof(page.body),undefined,url);
  assert.ok(!guestCookie(page));
 }
 for(const headers of [{authorization:'Bearer fixture'},{'sec-purpose':'prefetch'},{purpose:'prefetch'},{'sec-fetch-dest':'iframe'}]){
  const page=await get('/discover','',headers);
  assert.equal(proof(page.body),undefined);
  assert.ok(!guestCookie(page));
 }
 const {cookie,body}=await first();
 disable();
 const off=await get('/');
 assert.doesNotMatch(off.body,/visit-events/);
 assert.ok(!guestCookie(off));
 await post('view',body,cookie,503);
 assert.deepEqual(await rows(),[]);
});

test('view accepts strict signed single displays and same-origin requests only',async t=>{
 const {first,post,rows}=await setup(t);
 const {cookie,body}=await first('/discover?view=list');
 // Even a valid proof on an upstream-looking host cannot opt into proxy mode.
 const proxy={host:'edge.internal.test:8080','sec-fetch-mode':'same-origin','sec-fetch-site':'same-origin','x-forwarded-host':host};
 const internal=await first('/',proxy);
 await post('view',internal.body,internal.cookie,403,proxy);
 await post('view',body,'',403);
 await post('view',body,(await first()).cookie,403);
 for(const headers of [{origin:'null'},{'sec-fetch-mode':'cors'},{origin:'https://other.test'},{origin:'https://alias.test'},{'sec-fetch-site':'cross-site'},{authorization:'Bearer test'},{'x-api-key':'test'}])
  await post('view',body,cookie,403,headers);
 for(const payload of [[body],{...body,page:'home'},{...body,subject:'spoof'},{...body,url:'private'},{...body,view:'0'},{...body,view:-1},{...body,view:64}])
  await post('view',payload,cookie,400);
 await post('view',{...body,proof:body.proof.replace('discover','home')},cookie,403);
 await post('view?unexpected=1',body,cookie,400);
 await post('view',{...body,proof:'x'.repeat(513)},cookie,413);
 assert.deepEqual(await rows(),[]);
});

test('account identity comes only from the current session and never re-labels a guest or another login',async t=>{
 const {app,db,get,post,rows,first}=await setup(t);
 const store=identityStore(db);
 const a=await store.register('a@example.test','First','fixture','ExampleOne');
 const b=await store.register('b@example.test','Second','fixture','ExampleTwo');
 const old=await first();
 for(const cookie of ['ads_session=invalid; '+old.cookie,profile(a)+'; '+profile(b)+'; '+old.cookie]){
  const anonymous=await get('/discover',cookie);
  assert.equal(proof(anonymous.body),undefined);
  assert.ok(!guestCookie(anonymous));
  await post('view',old.body,cookie,403);
 }
 // The preceding ambiguous logins retired the earlier guest credential.
 const guest=await first();
 await post('view',guest.body,guest.cookie);
 const mixed=profile(a)+'; '+guest.cookie;
 await post('view',guest.body,mixed,403);
 const member=await get('/discover?scope=mine',mixed);
 assert.ok(!guestCookie(member));
 assert.ok(member.cookies.some(c=>c.name==='ads_visit_guest'&&!c.value));
 await post('view',{...guest.body,view:1},guest.cookie,403);
 await post('view',display(member),profile(a));
 const id=(await store.actor(a)).id, next=await store.issue(id,'');
 for(const c of [profile(b),profile(next),'',guest.cookie])await post('view',display(member),c,403);
 const editor=await get('/workspace/new?type=prompt',profile(next));
 await post('view',display(editor),profile(next));
 const actual=await rows();
 assert.equal(actual.length,3);
 const members=actual.filter(r=>r.kind==='user');
 assert.equal(members.length,2);
 assert.ok(members.every(r=>r.subject===id));
 assert.deepEqual(members.map(r=>r.page).sort(),['create','workspace']);
 const logout=await app.inject({method:'POST',url:'/logout',headers:{host,origin,cookie:profile(a)},payload:{csrf:csrfFor(a)}});
 assert.equal(logout.statusCode,303);
 await post('view',{proof:display(member).proof,view:1},profile(a),403);
 await store.revoke(next);
 await post('view',{proof:display(editor).proof,view:1},profile(next),403);
 assert.equal((await rows()).length,3);
});

test('pending writes recheck the maintenance signal and per-visitor limits do not block navigation',async t=>{
 const {db,rows,first,get,post,disable}=await setup(t);
 const {body,cookie}=await first();
 for(let i=0;i<60;i++)await post('view',body,cookie);
 await post('view',body,cookie,429);
 assert.equal((await rows()).length,1);
 assert.equal((await get('/discover',cookie)).statusCode,200);
 const another=await first();
 const serialize=db.serialized.bind(db);
 const hold=Promise.withResolvers(),entered=Promise.withResolvers();
 const append=t.mock.method(db,'serialized',async(key,work)=>{
  if(key==='ads_ext_visit_events'){
   append.mock.restore();entered.resolve();await hold.promise;
  }
  return serialize(key,work);
 });
 const pending=post('view',another.body,another.cookie,503);
 try{
  await Promise.race([entered.promise,pending.then(()=>assert.fail('missing append'))]);
  disable();
 }finally{hold.resolve();}
 await pending;
 assert.equal((await rows()).length,1);
});
