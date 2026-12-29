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
const idCookie=res=>res.cookies.find(c=>/^ads_visit_[0-9a-f-]{36}$/.test(c.name)&&c.value);
const profile=token=>'ads_session='+token;
const on=(value,generation)=>'ads_visit_'+generation+'='+value+'; ads_visit_choice=yes.'+generation;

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
 const post=async(op,payload,cookie='',expected=op==='view'?204:200,headers={})=>{
  const res=await request(op,payload,cookie,headers);
  assert.equal(res.statusCode,expected,op+' status '+res.statusCode);
  assert.match(res.headers['cache-control'],/no-store/);
  return res;
 };
 const grant=async(url,cookie='')=>{
  const r=await get(url,cookie);
  const res=await post('choice',{allow:true,proof:proof(r.body)},cookie);
  const c=idCookie(res);
  assert.ok(c.httpOnly&&c.secure&&c.sameSite==='Lax'&&c.maxAge<=2592000);
  assert.ok(!res.body.includes(c.value));
  const {generation,proof:issued}=res.json();
  assert.match(generation,/^[a-f0-9-]{36}$/);
  return {cookie:[cookie,on(c.value,generation)].filter(Boolean).join('; '),value:c.value,generation,body:{proof:issued,view:0}};
 };
 return {app,db,rows,get,post,grant,disable:()=>{signal.invalidate();assert.equal(visitPolicy.status().reason,'retention');}};
}

test('visit collection stays silent by default, excludes sensitive routes and only serves public SRI resources',async t=>{
 const {get,post,rows,disable}=await setup(t);
 const home=await get('/');
 const discover=await get('/discover?view=list');
 assert.match(home.body,/data-theme="dark"/);
 assert.match(discover.body,/data-theme="light"/);
 assert.equal(home.cookies.length+discover.cookies.length,0);
 for(const [name,page] of [['mjs',home],['css',discover]]){
  const resource=await get('/visit-events.'+name);
  assert.equal(resource.statusCode,200);
  assert.ok(page.body.includes('integrity="sha256-'+createHash('sha256').update(resource.rawPayload).digest('base64')+'" referrerpolicy="no-referrer"'));
  assert.doesNotMatch(resource.body,/ads_session|Authorization|document\.title|location\.(href|search|hash|pathname)|localStorage/);
 }
 assert.match(home.body,/data-visit-page="home"/);
 assert.match(discover.body,/data-visit-page="discover"/);
 for(const url of ['/login','/register','/recover','/settings','/admin/analytics','/workspace','/assets/not-an-id','/healthz','/cli/README.md','/api/v1/assets','/discover?scope=mine']){
  assert.equal(proof((await get(url)).body),undefined,url);
 }
 for(const headers of [{authorization:'Bearer fixture'},{'sec-purpose':'prefetch'},{'sec-fetch-dest':'iframe'}]){
  assert.equal(proof((await get('/discover','',headers)).body),undefined);
 }
 const first=proof(home.body);
 await post('view',{proof:first,view:0},'',403);
 const declined=await post('choice',{proof:first,allow:false});
 assert.equal(idCookie(declined),undefined);
 await post('choice',{proof:first,allow:true},'',409);
 disable();
 assert.doesNotMatch((await get('/')).body,/visit-events/);
 await post('choice',{proof:proof(discover.body),allow:true},'',503);
 assert.deepEqual(await rows(),[]);
});

test('only an opted-in display is counted and retries share a row, withdrawal invalidates all old tabs',async t=>{
 const {get,post,rows,grant,disable}=await setup(t);
 const prior=proof((await get('/')).body);
 const {body,cookie,value,generation}=await grant('/discover?view=list');
 await post('choice',{proof:prior,allow:false},cookie,403);
 await post('view',body,on(value,'00000000-0000-0000-0000-000000000000'),403);
 assert.deepEqual(await rows(),[]);
 const stale=await grant('/');
 const combined=cookie+'; ads_visit_'+stale.generation+'='+stale.value;
 const cleanup=await get('/discover',combined);
 assert.match(cleanup.body,/data-choice="on"/);
 assert.equal(cleanup.cookies.length,1);
 assert.ok(cleanup.cookies[0].name==='ads_visit_'+stale.generation&&!cleanup.cookies[0].value);
 await post('view',stale.body,stale.cookie,403);
 // A late/expired credential is cleared by the HTML response. Its fresh
 // proof must work with the cookies that survive that very response.
 const expired=await get('/discover',stale.cookie);
 assert.match(expired.body,/data-choice="off"/);
 assert.equal(expired.cookies.length,1);
 const renewed=await post('choice',{proof:proof(expired.body),allow:true},'ads_visit_choice=yes.'+stale.generation);
 assert.notEqual(renewed.json().generation,stale.generation);
 await post('view',body,'ads_visit_'+generation+'='+value+'; ads_visit_choice=no',403);
 for(const headers of [{origin:'https://other.test'},{origin:'https://alias.test'},{'sec-fetch-site':'cross-site'},{authorization:'Bearer test'},{'x-api-key':'test'}])
  await post('view',body,cookie,403,headers);
 for(const payload of [[body],{...body,page:'home'},{...body,subject:'spoof'},{...body,url:'private'},{...body,view:'0'},{...body,view:-1},{...body,view:64}])
  await post('view',payload,cookie,400);
 await post('view',{...body,proof:body.proof.replace('discover','home')},cookie,403);
 await post('view?unexpected=1',body,cookie,400);
 await post('view',{...body,proof:'x'.repeat(513)},cookie,413);
 assert.deepEqual(await rows(),[]);
 await Promise.all([post('view',body,cookie),post('view',body,cookie)]);
 assert.equal((await rows()).length,1);
 await post('view',{...body,view:1},cookie);
 const entry=await get('/',cookie);
 assert.match(entry.body,/data-choice="on"/);
 await post('view',{proof:proof(entry.body),view:0},cookie);
 const first=await rows();
 assert.equal(first.length,3);
 assert.ok(first.every(r=>r.kind==='guest'&&r.subject===digest(value)));
 assert.deepEqual(first.map(r=>r.page).sort(),['discover','discover','home']);
 await post('choice',{proof:body.proof,allow:false},cookie);
 await post('view',{proof:proof(entry.body),view:1},cookie,403);
 const fresh=await grant('/');
 assert.notEqual(digest(fresh.value),digest(value));
 await post('view',fresh.body,fresh.cookie);
 disable();
 const paused=await get('/',fresh.cookie);
 assert.match(paused.body,/data-choice="paused"/);
 await post('view',{...fresh.body,view:1},fresh.cookie,503);
 await post('choice',{proof:proof(paused.body),allow:false},fresh.cookie);
 assert.equal((await rows()).length,4);
});

test('session changes cannot relabel a guest or another account and logout clears consent',async t=>{
 const {app,db,get,post,rows,grant}=await setup(t);
 const store=identityStore(db);
 const a=await store.register('a@example.test','First','fixture','ExampleOne');
 const b=await store.register('b@example.test','Second','fixture','ExampleTwo');
 const guest=await grant('/');
 await post('view',guest.body,guest.cookie);
 const mixed=profile(a)+'; '+guest.cookie;
 await post('view',guest.body,mixed,403);
 assert.match((await get('/discover',mixed)).body,/data-choice="off"/);
 const member=await grant('/discover?scope=mine',profile(a));
 await post('view',member.body,member.cookie);
 const next=await store.issue((await store.actor(a)).id,'');
 for(const switched of [profile(b),profile(next),''])await post('view',member.body,switched+'; '+on(member.value,member.generation),403);
 const again=await grant('/workspace/new?type=prompt',profile(next));
 await post('view',again.body,again.cookie);
 const first=await rows();
 assert.equal(first.length,3);
 const members=first.filter(r=>r.kind==='user');
 assert.equal(members.length,2);
 assert.equal(members[0].subject,(await store.actor(a)).id);
 assert.equal(members[1].subject,members[0].subject);
 assert.deepEqual(members.map(r=>r.page).sort(),['create','workspace']);
 const logout=await app.inject({method:'POST',url:'/logout',headers:{host,origin,cookie:member.cookie},payload:{csrf:csrfFor(a)}});
 assert.equal(logout.statusCode,303);
 for(const name of ['ads_session','ads_visit_'+member.generation,'ads_visit_choice'])assert.equal(logout.cookies.find(c=>c.name===name)?.value,'');
 await post('view',{...member.body,view:1},member.cookie,403);
 const denied=await app.inject({method:'POST',url:'/logout',headers:{host,origin,cookie:profile(b)+'; ads_visit_choice=no'},payload:{csrf:csrfFor(b)}});
 assert.equal(denied.statusCode,303);
 assert.equal(denied.cookies.some(c=>c.name==='ads_visit_choice'),false);
 await store.revoke(next);
 await post('view',{...again.body,view:1},again.cookie,403);
 assert.equal((await rows()).length,3);
});

test('revocation wins against a queued write and a late consent response',async t=>{
 const {db,get,post,grant,rows}=await setup(t);
 const current=await grant('/');
 // Hold the append just before its transaction. Revocation itself must not
 // wait for the analytics lock, and the transaction must recheck consent.
 const serialize=db.serialized.bind(db);
 const hold=Promise.withResolvers(),entered=Promise.withResolvers();
 const append=t.mock.method(db,'serialized',async(key,work)=>{
  if(key==='ads_ext_visit_events'){
   append.mock.restore();
   entered.resolve();
   await hold.promise;
  }
  return serialize(key,work);
 });
 const pending=post('view',current.body,current.cookie,503);
 try{
  await Promise.race([entered.promise,pending.then(()=>assert.fail('missing append'))]);
  await post('choice',{proof:current.body.proof,allow:false},current.cookie);
 }finally{hold.resolve();}
 await pending;
 const first=proof((await get('/')).body);
 const late=await post('choice',{proof:first,allow:true});
 // Simulate rejecting before the positive response sets the HTTP-only cookie.
 await post('choice',{proof:first,allow:false});
 await post('view',{proof:late.json().proof,view:0},on(idCookie(late).value,late.json().generation),403);
 await post('choice',{proof:first,allow:true},'',409);
 const active=proof((await get('/')).body);
 const approved=await post('choice',{proof:active,allow:true});
 const activeCookie=on(idCookie(approved).value,approved.json().generation);
 await post('choice',{proof:active,allow:false},activeCookie);
 await post('view',{proof:approved.json().proof,view:0},activeCookie,403);
 assert.deepEqual(await rows(),[]);
});

test('events carry no client metadata and rate limiting does not block ordinary navigation or withdrawal',async t=>{
 const {grant,get,post,rows}=await setup(t);
 const {body,cookie}=await grant('/');
 // Retry an identical delivery under a full quota without manufacturing a
 // page visit for each retry.
 for(let i=0;i<60;i++)await post('view',body,cookie);
 await post('view',body,cookie,429);
 assert.equal((await rows()).length,1);
 assert.equal((await get('/discover',cookie)).statusCode,200);
 await post('choice',{proof:body.proof,allow:false},cookie);
 await post('view',body,cookie,403);
});

test('administrative reviews never acquire a visit proof through shared product routes',async t=>{
 const {db,get,grant,post,rows}=await setup(t),store=identityStore(db);
 const token=await store.register('review@example.test','审核示例','unused','ReviewExample');
 const {id}=await store.actor(token);
 await db.query("UPDATE users SET role='admin' WHERE id=$1",[id]);
 const {cookie}=await grant('/discover',profile(token));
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
