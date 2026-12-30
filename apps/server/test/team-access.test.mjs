import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {identityStore} from '../dist/identity/store.js';
import {csrfFor} from '../dist/identity/security.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';

const origin='https://example.test';
async function fixture(t,attachmentStorage){
 const db=await openDb({dataDir:'memory://'}),app=createApp(db,{origin,attachmentStorage});
 t.after(async()=>{await app.close();await db.close()});
 await app.ready();
 const users=identityStore(db);
 async function account(code,admin=false){
  const token=await users.register(code+'@example.test',code,randomUUID(),code);
  const {id}=await users.actor(token);
  if(admin)await db.query("UPDATE users SET role='admin' WHERE id=$1",[id]);
  const cookie='ads_session='+token,csrf=csrfFor(token);
  return {id,code,cookie,csrf,get:url=>app.inject({url,headers:{cookie}}),
   post:(url,fields)=>app.inject({url,method:'POST',headers:{cookie,origin,'content-type':'application/x-www-form-urlencoded'},
    payload:new URLSearchParams({csrf,...fields}).toString()})};
 }
 return {db,app,account};
}

test('membership, revision and deletion gate mixed results and old recovery routes',async t=>{
 const {db,account,app}=await fixture(t);
 const admin=await account('AdminTest',true),author=await account('WriterTest'),reader=await account('ReaderTest');
 const store=assetStore(db),content=contentFrom('skill',{title:'Orchid',summary:'Shared',body:'Steps',topic:'office'});
 const id=await store.create(author.id,'skill',content,'draft',false);
 const own=await store.create(reader.id,'prompt',{...content,title:'Orchid note'},'draft',false);
 const pub=await store.create(admin.id,'prompt',{...content,title:'Orchid site'},'private',true);
 const team='/admin/teams',path='/workspace/'+id,share=path+'/team',detail='/assets/'+id;
 assert.equal((await reader.post(team,{action:'create',name:'Blue'})).statusCode,403);
 assert.equal((await admin.post(team,{action:'create',name:'Blue'})).statusCode,303);
 const teamId=(await db.query("SELECT id FROM ads_ext_team_events WHERE kind='create'")).rows[0].id;
 const assign=u=>admin.post(team,{action:'assign',memberCode:u.code,teamId,expected:'none',confirm:1});
 for(const u of [author,reader])assert.equal((await assign(u)).statusCode,303);
 const proof=(await author.get(share)).body.match(/name="proof" value="([^"]+)"/)[1];
 const submit=()=>author.post(share,{action:'publish',rights:1,redacted:1,proof});
 assert.equal((await submit()).statusCode,303);
 assert.equal((await submit()).statusCode,409);
 const issue=async(team_read)=>{
  const response=await reader.post('/settings/tokens',{action:'issue',label:'team',team_read});
  const token=response.body.match(/ads_[a-f0-9]{64}/)[0];
  return suffix=>app.inject({url:'/api/v1/assets'+suffix+'?scope=team',headers:{authorization:'Bearer '+token}});
 };
 const limited=await issue(0),read=await issue(1);
 assert.equal((await limited('/'+id)).statusCode,403);
 const list=(await read('')).json();
 assert.deepEqual(list.items.map(item=>item.asset_id),[id]);
 assert.equal(list.items[0].body,undefined);
 const granted=(await read('/'+id)).json();
 assert.deepEqual(granted.payload,{body:'Steps'});
 assert.deepEqual(granted.files,[]);
 const runtime='/api/v1/apps/'+id;
 const writePackage=(actor,payload)=>app.inject({method:'POST',url:path+'/reuse/data',headers:{origin,cookie:actor.cookie,'x-csrf-token':actor.csrf},payload});
 const upload={version:2,seq:0,action:'upload',confirm:true,rights:true,files:{
  'iceblue.json':JSON.stringify({type:'skill',source:'author',license:'own'}),
  'SKILL.md':'Private package source','app/index.html':'<p>Team application</p>',
  'attachments/owner.txt':'Attachment is not shared'
 }};
 assert.equal((await writePackage(reader,upload)).statusCode,404);
 assert.equal((await writePackage(author,upload)).statusCode,200);
 assert.equal((await reader.get(runtime+'?preview=1')).statusCode,404);
 assert.equal((await writePackage(author,{version:2,action:'release',seq:1,target:1,rights:true,confirm:true})).statusCode,200);
 const appData=await reader.get(runtime);
 assert.equal(appData.json().audience,'team');
 assert.doesNotMatch(appData.body,/Private package|Attachment is not shared/);
 assert.equal((await app.inject(runtime)).statusCode,404);
 assert.equal((await admin.get(runtime)).statusCode,404);
 assert.equal((await reader.get('/api/v1/assets/'+id+'/revisions/'+granted.revision_id+'/package')).statusCode,404);
 const stale=await author.post(path,{version:1,action:'save-draft',title:'New edit',body:'Draft </textarea><script>bad</script>'});
 assert.equal(stale.statusCode,409);
 assert.match(stale.body,/New edit/);
 assert.match(stale.body,/Draft &lt;\/textarea&gt;/);
 assert.doesNotMatch(stale.body,/<script>bad/);
 const query='/discovery-data?q=Orchid';
 for(const mode of ['','&mode=semantic','&mode=fulltext']){
  const results=(await reader.get(query+mode)).json().items;
  assert.deepEqual(results.map(a=>a.id).sort(),[id,own,pub].sort());
  assert.equal(results.find(a=>a.id===id).visibility,'team');
 }
 const ids=async(user,status)=>(await user.get(query+'&status='+status)).json().items.map(a=>a.id);
 assert.deepEqual(await ids(reader,'draft'),[own]);
 assert.deepEqual(await ids(reader,'private'),[]);
 assert.deepEqual(await ids(author,'draft'),[id]);
 let cursor='';
 const all=[];
 do{
  const page=(await reader.get(query+'&sort=status&mode=fulltext&limit=1&cursor='+cursor)).json();
  all.push(...page.items.map(a=>a.id));
  cursor=page.next_cursor;
 }while(cursor&&all.length<4);
 assert.deepEqual(all,[own,pub,id]);
 assert.equal((await admin.get(detail)).statusCode,404);
 assert.equal((await reader.get(detail)).statusCode,200);
 // A new team publication of the same revision requires a new app release.
 const freshProof=async()=>(await author.get(share)).body.match(/name="proof" value="([^"]+)"/)[1];
 assert.equal((await author.post(share,{action:'withdraw',proof:await freshProof()})).statusCode,303);
 assert.equal((await reader.get(runtime)).statusCode,404);
 assert.equal((await author.post(share,{action:'publish',rights:1,redacted:1,proof:await freshProof()})).statusCode,303);
 assert.equal((await reader.get(detail)).statusCode,200);
 assert.equal((await reader.get(runtime)).statusCode,404);
 assert.equal((await author.post(path+'/delete',{version:4})).statusCode,303);
 assert.equal((await reader.get(detail)).statusCode,404);
 assert.equal((await read('/'+id)).statusCode,404);
 assert.equal((await reader.get(runtime)).statusCode,404);
 assert.equal((await admin.get(path)).statusCode,404);
 assert.equal((await admin.post(path,{action:'restore',visibility:'public',version:5})).statusCode,404);
 assert.deepEqual((await db.query('SELECT version,published_revision_id FROM assets WHERE id=$1',[id])).rows,[{version:5,published_revision_id:null}]);
 assert.equal((await db.query('SELECT kind FROM ads_ext_team_events WHERE asset_id=$1 ORDER BY seq DESC LIMIT 1',[id])).rows[0].kind,'withdraw');
});

for(const fail of [true,false])test('close drains accepted object and cleanup before database shutdown, failure='+fail,async t=>{
 const gate=Promise.withResolvers();
 const {app,account,db}=await fixture(t,{async write(){await gate.promise;if(fail)throw Error('write failed')}});
 const actor=await account('UploadTest'),form=new FormData();
 for(const [k,v] of Object.entries({csrf:actor.csrf,docId:randomUUID(),version:0,seq:0,type:'skill'}))form.set(k,v);
 form.set('attachment',new Blob([Buffer.alloc(5242881,97)]),'fixture.txt');
 const req=new Request(origin,{method:'POST',body:form}),payload=Buffer.from(await req.arrayBuffer());
 const upload=()=>app.inject({url:'/workspace/upload',method:'POST',headers:{cookie:actor.cookie,origin,prefer:'respond-async','content-type':req.headers.get('content-type')},payload});
 assert.equal((await upload()).statusCode,202);
 assert.equal((await upload()).statusCode,429);
 let closed=false;
 const done=app.close().then(()=>{closed=true});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(closed,false);
 gate.resolve();await done;
 assert.equal((await db.query('SELECT id FROM document_uploads')).rows.length,fail?0:1);
});
