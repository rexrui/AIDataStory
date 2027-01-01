import {test} from 'node:test';
import assert from 'node:assert/strict';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {digest,randomToken} from '../dist/identity/security.js';

const origin='http://127.0.0.1:60999', prefix='/api/v1/manage';
const all=['manage_assets','can_publish','can_withdraw','can_delete'];
const prompt={type:'prompt',title:'写作 | Writing',summary:'生成提纲',topic:'office',body:'请根据材料撰写。',tags:['写作']};

async function setup(t,options={}){
 const db=await openDb({dataDir:'memory://'});
 const app=createApp(db,{origin,...options});
 t.after(async()=>{await app.close();await db.close();});
 const form=(url,data,cookie='')=>app.inject({url,method:'POST',headers:{origin,cookie,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams(data).toString()});
 function client(token){
  const headers={authorization:'Bearer '+token};
  return {
   headers,
   get:path=>app.inject({url:prefix+path,headers}),
   post:(path,payload)=>app.inject({method:'POST',url:prefix+path,headers,payload}),
  };
 }
 async function account(nickname){
  const reg=await form('/register',{user_code:'Test_'+nickname,nickname,email:nickname+'@example.test',password:'test-only'});
  assert.equal(reg.statusCode,303);
  const cookie=reg.headers['set-cookie'].split(';')[0];
  const settings=()=>app.inject({url:'/settings/tokens',headers:{cookie}});
  const csrf=(await settings()).body.match(/name="csrf" value="([a-f0-9]+)"/)[1];
  const id=(await db.query('SELECT id FROM users WHERE nickname=$1',[nickname])).rows[0].id;
  const web=(url,fields)=>form(url,{csrf,...fields},cookie);
  async function issue(scopes=all){
   const res=await web('/settings/tokens',{action:'issue',label:'test',...Object.fromEntries(scopes.map(s=>[s,'1']))});
   assert.equal(res.statusCode,200);
   const token=res.body.match(/ads_[a-f0-9]{64}/)?.[0];
   assert.ok(token);
   return client(token);
  }
  return {id,cookie,settings,issue,web};
 }
 return {db,app,client,account,owner:await account('author')};
}

function error(res,status,code){
 assert.equal(res.statusCode,status);
 const json=res.json();
 assert.equal(json.error.code,code);
 assert.ok(json.error.message&&json.request_id);
}

test('existing credentials identify the owner but grant no management permissions',async t=>{
 const {owner,app,client,db}=await setup(t);
 const token='ads_'+randomToken();
 await db.query(`INSERT INTO machine_tokens(id,user_id,token_hash,label,private_read,expires_at)
  VALUES(gen_random_uuid(),$1,$2,'legacy',true,now()+interval '7 days')`,[owner.id,digest(token)]);
 const legacy=client(token);
 const me=await legacy.get('/whoami');
 assert.equal(me.statusCode,200);
 const {expires_at,...profile}=me.json();
 assert.deepEqual(profile,{user_id:owner.id,nickname:'author',scopes:['private_read']});
 assert.ok(Math.abs(Date.parse(expires_at)-Date.now()-7*86400000)<60000);
 error(await legacy.get('/assets'),403,'SCOPE_REQUIRED');
 error(await legacy.post('/assets',prompt),403,'SCOPE_REQUIRED');
 assert.equal((await app.inject({url:'/api/v1/assets?scope=mine',headers:legacy.headers})).statusCode,200);
 const manager=await owner.issue();
 const issued=(await manager.get('/whoami')).json();
 assert.deepEqual(issued.scopes,all);
 assert.ok(Math.abs(Date.parse(issued.expires_at)-Date.now()-7*86400000)<60000);
 error(await app.inject({url:'/api/v1/assets?scope=mine',headers:manager.headers}),403,'SCOPE_REQUIRED');
 const html=(await owner.settings()).body;
 for(const scope of all)assert.ok(html.includes('name="'+scope+'" value="1"'));
 assert.match(html,/href="\/cli\/README.md"/);
 assert.doesNotMatch(html,/ads_[a-f0-9]{64}/);
});

test('all active credentials stay revocable even with over 100 newer credentials and a long history',async t=>{
 const {owner,db}=await setup(t);
 const active=await owner.issue();
 const {id}=(await db.query("UPDATE machine_tokens SET created_at=now()-interval '1 day' RETURNING id")).rows[0];
 await db.query(`INSERT INTO machine_tokens(id,user_id,token_hash,label,created_at,expires_at,revoked_at)
  SELECT gen_random_uuid(),$1,gen_random_uuid()::text,'record-'||n,now()-n*interval '1 second',
   CASE WHEN n<=105 AND n%2=0 THEN now()-interval '1 second' ELSE now()+interval '1 day' END,
   CASE WHEN n<=105 AND n%2=1 THEN now() END FROM generate_series(1,206) n`,[owner.id]);
 const html=(await owner.settings()).body;
 assert.ok(html.includes('name="id" value="'+id+'"'),'the oldest active token needs a revoke form');
 assert.equal(html.match(/value="revoke"/g).length,102);
 assert.equal(html.match(/<strong>record-/g).length,201);
 assert.ok(html.includes('<strong>record-1</strong>')&&!html.includes('<strong>record-105</strong>'));
 assert.equal((await active.get('/whoami')).statusCode,200);
 assert.equal((await owner.web('/settings/tokens',{action:'revoke',id})).statusCode,303);
 error(await active.get('/whoami'),401,'INVALID_CREDENTIAL');
});

test('management requires a live bearer, not a cookie; only its JSON POST routes permit absent Origin',async t=>{
 const {db,app,owner}=await setup(t);
 const {headers,get,post}=await owner.issue();
 const cookie=owner.cookie;
 error(await app.inject({url:prefix+'/whoami',headers:{cookie}}),401,'INVALID_CREDENTIAL');
 const write={method:'POST',url:prefix+'/assets',payload:prompt};
 error(await app.inject({...write,headers:{cookie}}),401,'INVALID_CREDENTIAL');
 assert.equal((await app.inject({...write,headers:{...headers,origin:'https://elsewhere.test'}})).statusCode,403);
 error(await app.inject({...write,headers:{...headers,'content-type':'application/x-www-form-urlencoded'},payload:'type=prompt'}),400,'INVALID_ARGUMENT');
 error(await app.inject({...write,method:'PUT',headers}),404,'ASSET_NOT_FOUND');
 error(await app.inject({...write,url:'/api/v1/assets',headers}),404,'ASSET_NOT_FOUND');
 assert.equal((await app.inject({...write,url:'/workspace/new',headers:{cookie}})).statusCode,403);
 const id=(await db.query('SELECT id FROM machine_tokens')).rows[0].id;
 assert.equal((await owner.web('/settings/tokens',{action:'revoke',id})).statusCode,303);
 error(await get('/whoami'),401,'INVALID_CREDENTIAL');
 error(await post('/assets',prompt),401,'INVALID_CREDENTIAL');
 const expired=await owner.issue();
 await db.query('UPDATE machine_tokens SET expires_at=now()');
 error(await expired.get('/whoami'),401,'INVALID_CREDENTIAL');
 const disabled=await owner.issue();
 await db.query('UPDATE users SET disabled_at=now() WHERE id=$1',[owner.id]);
 error(await disabled.post('/assets',prompt),401,'INVALID_CREDENTIAL');
 assert.equal((await db.query('SELECT id FROM assets')).rows.length,0);
});

test('five asset types, field validation, publication checks and opt-in post-publish behavior',async t=>{
 const {db,owner}=await setup(t,{relationshipAI:{transport:async()=>[],intervalMs:600000}});
 const {get,post}=await owner.issue();
 const {choose}=await import('../dist/assets/chat-consent.js');
 await choose(db,owner.id,true);
 await db.query('INSERT INTO relationship_settings(owner_id,enabled) VALUES($1,true)',[owner.id]);
 for(const specific of [
  {type:'prompt',body:'正文'},
  {type:'skill',body:'说明'},
  {type:'tool',subtype:'cli',url:'https://example.test',permissions:'只读',dependencies:'Node',risks:'无'},
  {type:'agent',goal:'生成摘要',bounds:'无网络',workflow:'读取并归纳'},
  {type:'ai_app',audience:'作者',body:'介绍'},
 ]){
  const payload={...prompt,...specific,title:prompt.title+specific.type,status:'private'};
  const created=await post('/assets',payload);
  assert.equal(created.statusCode,200);
  const {asset_id,version,status}=created.json(),path='/assets/'+asset_id;
  assert.equal(version,1);
  assert.equal(status,'private');
  const data=(await get(path)).json();
  for(const [k,v] of Object.entries({...payload,asset_id,version}))assert.deepEqual(data[k],v);
  const pub=await post(path+'/publish',{version,confirm:true});
  assert.equal(pub.json().status,'public');
  assert.equal((await get(path)).json().status,'public');
  const draft=(await post('/assets',{type:specific.type})).json();
  assert.equal(draft.status,'draft');
  error(await post('/assets/'+draft.asset_id+'/publish',{version:1,confirm:true}),400,'INVALID_ARGUMENT');
 }
 assert.equal((await db.query('SELECT id FROM relationship_jobs WHERE automatic')).rows.length,5);
 for(const fields of [
  {title:'写作',status:'private'},{title:'x'.repeat(121)},{topic:'unknown'},{status:'public'},{status:'private',body:''},
  {type:'other'},{type:'tool',url:'javascript:alert(1)'},{type:'tool',subtype:'invalid'},
  {owner_id:owner.id},{bodyHtml:'<p>no</p>'},{url:'https://example.test'},{tags:'tags'},{tags:['x'.repeat(41)]},{tags:[null]},{version:1},
 ])error(await post('/assets',{...prompt,...fields}),400,'INVALID_ARGUMENT');
 for(const body of ['-----BEGIN PRIVATE KEY-----','ads_'+'a'.repeat(64)]){
  const draft=(await post('/assets',{...prompt,body})).json();
  error(await post('/assets/'+draft.asset_id+'/publish',{version:1,confirm:true}),400,'INVALID_ARGUMENT');
 }
 const large=await post('/assets',{...prompt,body:'文'.repeat(40000)});
 assert.equal(large.statusCode,200);
});

test('actions require separate grants and literal confirmation; public items cannot be patched',async t=>{
 const {db,owner,app,account}=await setup(t);
 const manager=await owner.issue(['manage_assets']);
 for(const scope of all.slice(1)){
  assert.equal((await owner.web('/settings/tokens',{action:'issue',label:'unsafe',[scope]:'1'})).statusCode,400);
 }
 const {get,post}=await owner.issue();
 const {asset_id:id}=(await manager.post('/assets',prompt)).json(),path='/assets/'+id;
 const other=await (await account('other')).issue();
 error(await other.get(path),404,'ASSET_NOT_FOUND');
 assert.deepEqual((await other.get('/assets')).json().items,[]);
 for(const action of ['publish','withdraw','delete']){
  const route=path+'/'+action;
  const confirmed={version:1,confirm:true};
  error(await manager.post(route,confirmed),403,'SCOPE_REQUIRED');
  error(await other.post(route,confirmed),404,'ASSET_NOT_FOUND');
  error(await post(route,{version:1}),400,'INVALID_ARGUMENT');
  error(await post(route,{version:1,confirm:'true'}),400,'INVALID_ARGUMENT');
 }
 const patch={version:1,changes:{title:'改名 | Rename',status:'private'}};
 error(await other.post(path+'/update',patch),404,'ASSET_NOT_FOUND');
 for(const changes of [{},{type:'skill'},{owner_id:owner.id},{status:'public'},{title:null},{attachments:[]},{materials:[]}])
  error(await post(path+'/update',{version:1,changes}),400,'INVALID_ARGUMENT');
 const updated=await manager.post(path+'/update',patch);
 assert.equal(updated.json().status,'private');
 error(await post(path+'/update',patch),409,'CONFLICT');
 const publish=await owner.issue(['manage_assets','can_publish']);
 error(await publish.post(path+'/publish',{version:1,confirm:true}),409,'CONFLICT');
 assert.equal((await publish.post(path+'/publish',{version:2,confirm:true})).json().status,'public');
 const read=()=>app.inject('/api/v1'+path);
 assert.equal((await read()).json().title,'改名 | Rename');
 error(await other.get(path),404,'ASSET_NOT_FOUND');
 error(await post(path+'/update',{...patch,version:3}),409,'CONFLICT');
 error(await publish.post(path+'/withdraw',{version:3,confirm:true}),403,'SCOPE_REQUIRED');
 const withdraw=await owner.issue(['manage_assets','can_withdraw']);
 assert.equal((await withdraw.post(path+'/withdraw',{version:3,confirm:true})).json().status,'draft');
 assert.equal((await read()).statusCode,404);
 error(await withdraw.post(path+'/delete',{version:4,confirm:true}),403,'SCOPE_REQUIRED');
 const remove=await owner.issue(['manage_assets','can_delete']);
 assert.equal((await remove.post(path+'/delete',{version:4,confirm:true})).json().status,'deleted');
 assert.ok((await db.query('SELECT deleted_at FROM assets WHERE id=$1',[id])).rows[0].deleted_at);
 error(await get(path),404,'ASSET_NOT_FOUND');
 error(await post(path+'/publish',{version:5,confirm:true}),404,'ASSET_NOT_FOUND');
});

test('topics and visible tags; filters and cursors bind to the owner and status',async t=>{
 const {db,owner,account}=await setup(t);
 const {get,post}=await owner.issue();
 const other=await (await account('other')).issue();
 const catalog=await get('/topics');
 assert.equal(catalog.statusCode,200);
 const topics=catalog.json().items;
 assert.ok(topics.some(x=>x.id==='office'));
 assert.deepEqual(Object.keys(topics[0]).sort(),['id','name']);
 const foreign=(await other.post('/assets',{...prompt,tags:['公开标签']})).json();
 await other.post('/assets/'+foreign.asset_id+'/publish',{version:1,confirm:true});
 await other.post('/assets',{...prompt,tags:['别人的标签']});
 await post('/assets',{...prompt,tags:['私有标签'],status:'private'});
 for(const title of ['写作一','写作二'])await post('/assets',{...prompt,title});
 const hidden=(await post('/assets',{...prompt,tags:['隐藏标签']})).json();
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[hidden.asset_id]);
 const path='/assets/'+hidden.asset_id;
 error(await get(path),404,'ASSET_NOT_FOUND');
 error(await post(path+'/update',{version:1,changes:{title:'test'}}),404,'ASSET_NOT_FOUND');
 error(await post(path+'/delete',{version:1,confirm:true}),404,'ASSET_NOT_FOUND');
 // IB-21: the tag library is platform-wide; draft/private/unbound/hidden-only words
 // created by either account are all shared by name, with no owner/usage fields.
 const ownerTags=(await get('/tags')).json().items;
 assert.deepEqual(ownerTags.map(t=>t.name).sort(),['公开标签','别人的标签','写作','私有标签','隐藏标签'].sort());
 for(const item of ownerTags){
  assert.deepEqual(Object.keys(item).sort(),['id','name','scope']);
  assert.ok(typeof item.id==='string'&&item.id.length===36);
  assert.equal(item.scope,'public'); // static compatibility marker for old clients
 }
 const list='/assets?type=prompt&status=draft&q=写作&limit=1';
 const first=(await get(list)).json();
 assert.equal(first.items.length,1);
 assert.ok(first.next_cursor);
 const next=list+'&cursor='+first.next_cursor;
 const second=(await get(next)).json();
 assert.notEqual(second.items[0].asset_id,first.items[0].asset_id);
 assert.equal(second.next_cursor,null);
 assert.equal(first.items[0].version,1);
 assert.equal(first.items[0].status,'draft');
 assert.equal((await get('/assets?q=不存在')).json().items.length,0);
 assert.equal((await get('/assets?status=private')).json().items.length,1);
 assert.equal((await get('/assets?status=public')).json().items.length,0);
 error(await other.get(next),400,'INVALID_ARGUMENT');
 error(await get(next.replace('draft','private')),400,'INVALID_ARGUMENT');
 for(const query of ['status=hidden','limit=0','limit=101','cursor=no','type=other','owner=any'])
  error(await get('/assets?'+query),400,'INVALID_ARGUMENT');
});

test('normalize references, preserve rich content, attachments and materials; refuse pending web saves',async t=>{
 const {db,owner}=await setup(t);
 const {get,post}=await owner.issue();
 const created=await post('/assets',prompt);
 assert.equal(created.statusCode,200);
 const source=created.json();
 const {asset_id:id}=(await post('/assets',{...prompt,title:'笔记',body:'引用 [[写作 | Writing]]'})).json();
 const path='/assets/'+id;
 const current=async()=> (await db.query('SELECT r.content FROM assets a JOIN asset_revisions r ON a.working_revision_id=r.id WHERE a.id=$1',[id])).rows[0].content;
 const initial=await current();
 assert.deepEqual(initial.refs,['a:'+source.asset_id]);
 const extra={
  bodyHtml:'<p><strong>引用 </strong><a href="/assets/'+source.asset_id+'">引用</a></p>',
  attachment:{id:crypto.randomUUID(),name:'readme.txt',size:5,objectKey:'internal/path',access:'private'},
  materials:[{kind:'asset',id:source.asset_id,access:'private'}],
 };
 await db.query('UPDATE asset_revisions SET content=content||$2::jsonb WHERE asset_id=$1',[id,JSON.stringify(extra)]);
 const change={version:1,changes:{summary:'新摘要'}};
 assert.equal((await post(path+'/update',change)).json().version,2);
 const saved=await current();
 assert.equal(saved.summary,'新摘要');
 assert.deepEqual(saved.refs,initial.refs);
 for(const key of Object.keys(extra))assert.deepEqual(saved[key],extra[key]);
 for(const url of [path,'/assets'])assert.doesNotMatch((await get(url)).body,/objectKey|internal\/path/);
 assert.equal((await post(path+'/update',{version:2,changes:{body:'替换正文'}})).json().version,3);
 assert.equal((await get(path)).json().body,'替换正文');
 assert.equal((await current()).bodyHtml,undefined);
 assert.equal((await owner.web('/workspace/snapshot',{docId:id,version:3,type:'prompt',body:'unsaved'})).statusCode,200);
 for(const action of ['update','publish','delete']){
  const body=action==='update'?{changes:{title:'new'}}:{confirm:true};
  error(await post(path+'/'+action,{version:3,...body}),409,'CONFLICT');
 }
 assert.equal((await get(path)).json().version,3);
});

test('incomplete publication returns actionable validation errors without echoing content',async t=>{
 const {owner}=await setup(t);
 const {post}=await owner.issue();
 const {asset_id}=(await post('/assets',{type:'prompt',title:'缺失 | missing-content'})).json();
 const incomplete=await post('/assets/'+asset_id+'/publish',{version:1,confirm:true});
 error(incomplete,400,'INVALID_ARGUMENT');
 assert.match(incomplete.json().error.message,/主题/);
 assert.doesNotMatch(incomplete.body,/missing-content/);
});

test('invalid text is rejected before reaching storage',async t=>{
 const {owner}=await setup(t);
 const {post,get}=await owner.issue();
 for(const fields of [{body:'\ud800'},{tags:['\ud800']},{body:'\0'}])
  error(await post('/assets',{...prompt,...fields}),400,'INVALID_ARGUMENT');
 error(await get('/assets?q=%00'),400,'INVALID_ARGUMENT');
});

test('a web working copy never leaks through another owner’s tags or hides a live publication',async t=>{
 const {owner,account}=await setup(t);
 const {get,post}=await owner.issue();
 const other=await (await account('viewer')).issue();
 const {asset_id:id}=(await post('/assets',prompt)).json();
 const path='/assets/'+id;
 assert.equal((await post(path+'/publish',{version:1,confirm:true})).statusCode,200);
 const saved=await owner.web('/workspace/'+id,{...prompt,version:2,action:'save-draft',title:'未公开的修改',tags:'工作稿专用'});
 assert.equal(saved.statusCode,303);
 // IB-21: the draft-only word now enters the platform-wide library (names/ids only)...
 const liveTags=(await other.get('/tags')).json().items;
 assert.deepEqual(liveTags.map(t=>t.name).sort(),['写作','工作稿专用'].sort());
 for(const item of liveTags){assert.equal(item.scope,'public');assert.match(item.id,/^[0-9a-f-]{36}$/);}
 // ...but the working draft asset itself stays inaccessible to the other account.
 error(await other.get(path),404,'ASSET_NOT_FOUND');
 const draft=(await get(path)).json();
 assert.equal(draft.status,'public');
 assert.equal(draft.title,'未公开的修改');
 error(await post(path+'/update',{version:draft.version,changes:{status:'draft'}}),409,'CONFLICT');
 const withdrawn=await post(path+'/withdraw',{version:draft.version,confirm:true});
 assert.equal(withdrawn.json().status,'draft');
 assert.equal((await get(path)).json().title,'未公开的修改');
 // IB-21: withdrawing the last public reference no longer removes either platform word.
 const afterWithdraw=(await other.get('/tags')).json().items;
 assert.deepEqual(afterWithdraw.map(t=>t.name).sort(),['写作','工作稿专用'].sort());
});

test('name guard keeps both live and working names and isolates accounts',async t=>{
 const {owner,account}=await setup(t);
 const {post}=await owner.issue();
 const other=await (await account('second')).issue();
 const item={type:'skill',title:'初稿 | First Live',topic:'office',summary:'摘要',body:'正文'};
 const {asset_id:id}=(await post('/assets',item)).json();
 const path='/assets/'+id;
 assert.equal((await post(path+'/publish',{version:1,confirm:true})).statusCode,200);
 const edit=await owner.web('/workspace/'+id,{...item,version:2,action:'save-draft',title:'Next Draft｜改名'});
 assert.equal(edit.statusCode,303);
 const taken={type:'agent',title:'  FIRST Live  '};
 for(const input of [taken,{type:'ai_app',title:'同名 | next draft'}]){
  error(await post('/assets/check',input),409,'PATH_CONFLICT');
  error(await post('/assets',input),409,'PATH_CONFLICT');
 }
 assert.equal((await other.post('/assets',taken)).statusCode,200);
 assert.equal((await post(path+'/withdraw',{version:3,confirm:true})).statusCode,200);
 assert.equal((await post('/assets',taken)).statusCode,200);
 const results=await Promise.all(['skill','ai_app','agent'].map(type=>post('/assets',{type,title:'Race Name'})));
 assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409,409]);
 for(const r of results.filter(r=>r.statusCode===409))error(r,409,'PATH_CONFLICT');
});
