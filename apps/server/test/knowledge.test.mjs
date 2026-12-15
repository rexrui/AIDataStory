import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {attachmentFor,locateAttachment} from '../dist/assets/files.js';

const origin='https://kb.test';
async function fixture(t){
 const db=await openDb({dataDir:'memory://'});
 const bytes=new Map();
 const app=createApp(db,{origin,attachmentStorage:{read:async f=>bytes.get(f.id)}});
 t.after(async()=>{await app.close();await db.close()});
 async function user(nickname){
  const res=await app.inject({method:'POST',url:'/register',headers:{origin,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({email:nickname+'@test.example',password:randomUUID(),nickname}).toString()});
  const cookie=res.headers['set-cookie'].split(';')[0];
  const get=url=>app.inject({url,headers:{cookie}});
  const csrf=(await get('/workspace/new')).body.match(/name="csrf" value="([^"]+)"/)[1];
  const post=(action,data={})=>app.inject({url:'/knowledge',method:'POST',headers:{cookie,origin},payload:{csrf,action,...data}});
  const id=(await db.query('SELECT id FROM users WHERE nickname=$1',[nickname])).rows[0].id;
  async function make(kind,title,parent='',other={}){
   const r=await post('create',{kind,title,parent,...other});
   assert.equal(r.statusCode,303,r.body.slice(-200));
   return r.headers.location.split('/').pop().split('?')[0];
  }
  async function asset(title,publish=true,files=[]){
   const id=randomUUID();
   const attachments=files.map(([name,text,access])=>{
    const upload={name,bytes:Buffer.from(text)};
    const f=locateAttachment(attachmentFor('skill',upload),'office','skill',id,upload.bytes,access==='private');
    bytes.set(f.id,upload.bytes);return f;
   });
   const content={...contentFrom('skill',{title,summary:'用途',topic:'office',body:'正文测试关键词'}),attachments,attachment:attachments[0]};
   await assetStore(db).create(idOwner,'skill',content,'private',publish,id);
   return {id,attachments};
  }
  const idOwner=id;
  return {get,post,make,id,asset};
 }
 return {db,owner:await user('owner'),other:await user('other'),guest:{get:url=>app.inject({url})}};
}
test('tree isolates authors, prevents cycles, conflicts, and duplicate asset copies',async t=>{
 const {owner:a,other:b,guest}=await fixture(t);
 assert.equal((await a.get('/knowledge')).statusCode,200);
 assert.equal((await guest.get('/knowledge')).statusCode,302);
 assert.equal((await a.post('create',{csrf:'bad',kind:'book',title:'X'})).statusCode,403);
 const root=await a.make('book','项目甲'),second=await a.make('book','项目乙');
 const sub=await a.make('folder','一级',root),child=await a.make('folder','二级',sub);
 assert.equal((await a.post('move',{id:sub,parent:child,version:'1'})).statusCode,409);
 assert.equal((await a.post('remove',{id:root,version:'1'})).statusCode,409);
 const doc=await a.make('note','私有文档',child,{body:'仅我查阅'});
 assert.equal((await b.get('/knowledge/'+doc)).statusCode,404);
 assert.equal((await b.post('create',{kind:'note',parent:child,title:'违规'})).statusCode,404);
 assert.equal((await a.post('save',{id:doc,title:'修订',bodyHtml:'<h2>你好世界</h2><script>oops()</script>',version:'1'})).statusCode,303);
 assert.equal((await a.post('save',{id:doc,title:'旧版',version:'1'})).statusCode,409);
 assert.match((await a.get('/knowledge/'+doc)).body,/<h2>你好世界<\/h2>/);
 assert.doesNotMatch((await a.get('/knowledge/'+doc)).body,/oops\(/);
 assert.equal((await a.post('move',{id:doc,parent:second,version:'2'})).statusCode,303);
 const {id}=await a.asset('私有卡片',false);
 for(const parent of [root,second])assert.equal((await a.post('pin',{id,parent})).statusCode,303);
 assert.equal((await b.post('pin',{id,parent:await b.make('book','别的库')})).statusCode,404);
 assert.equal((await a.post('unpin',{id,parent:root})).statusCode,303);
 assert.match((await a.get('/knowledge/'+second)).body,/私有卡片/);
 assert.equal((await a.get('/workspace/'+id)).statusCode,200);
});
test('typed edges, backlinks, inline references and graph respect both endpoints',async t=>{
 const {owner:a,other:b,guest,db}=await fixture(t);
 const x=await a.asset('来源工具'),y=await b.asset('目标工具'),z=await a.asset('私有工具',false);
 const book=await a.make('book','仅我库'),note=await a.make('note','保密笔记',book,{body:'[[来源工具]]'});
 const edge={from:'a:'+x.id,to:'a:'+y.id,kind:'depends',shared:'1'};
 assert.equal((await b.post('link',edge)).statusCode,404);
 assert.equal((await a.post('link',{...edge,to:'a:'+z.id})).statusCode,409);
 assert.equal((await a.post('link',edge)).statusCode,303);
 assert.match((await a.get('/knowledge/'+note)).body,new RegExp('/knowledge/asset/'+x.id));
 assert.match((await a.get('/knowledge/asset/'+x.id)).body,/保密笔记/);
 assert.match((await guest.get('/assets/'+y.id)).body,/来源工具/);
 assert.match((await guest.get('/knowledge/graph')).body,/目标工具/);
 for(const resp of [await guest.get('/knowledge/graph'),await b.get('/knowledge/graph?mine=1'),await guest.get('/assets/'+x.id)])
  assert.doesNotMatch(resp.body,/私有工具|保密笔记|仅我库/);
 await assetStore(db).removePublic(b.id,y.id,1,'withdraw','private');
 assert.doesNotMatch((await guest.get('/assets/'+x.id)).body,/目标工具/);
 assert.doesNotMatch((await a.get('/knowledge/asset/'+x.id)).body,/目标工具/);
});
test('body and parsed attachments follow live revision and per-file visibility',async t=>{
 const {owner:a,other:b,guest,db}=await fixture(t);
 const book=await a.make('book','仅我库');
 await a.make('note','私有文档',book,{body:'内容短语'});
 const {id,attachments}=await a.asset('检索资产',true,[['public.txt','已校验关键词'],['mine.md','私密关键词','private']]);
 const find=(who,q)=>who.get('/knowledge?q='+encodeURIComponent(q));
 assert.match((await find(a,'内容短语')).body,/class="kb-row".*私有文档/);
 assert.doesNotMatch((await find(a,'无此短语')).body,/class="kb-row"/);
 assert.doesNotMatch((await find(b,'内容短语')).body,/私有文档/);
 const found=async q=>(await guest.get('/discovery-data?q='+encodeURIComponent(q))).json().total;
 assert.equal(await found('正文测试'),1);
 for(const f of attachments){
  assert.equal((await b.post('index',{id,file:f.id})).statusCode,404);
  assert.equal((await a.post('index',{id,file:f.id})).statusCode,303);
 }
 assert.match((await find(a,'私密关键词')).body,/检索资产/);
 assert.doesNotMatch((await find(b,'私密关键词')).body,/检索资产/);
 assert.equal(await found('私密关键词'),0);
 assert.equal(await found('已校验关键词'),1);
 assert.match((await a.get('/workspace?q='+encodeURIComponent('私密关键词'))).body,/检索资产/);
 await assetStore(db).removePublic(a.id,id,1,'withdraw','private');
 assert.equal(await found('已校验关键词'),0);
 assert.doesNotMatch((await find(b,'已校验关键词')).body,/检索资产/);
});
test('same file changing access, removal, stale index and malicious requests',async t=>{
 const {owner:a,other:b,guest,db}=await fixture(t);
 const {id,attachments:[f]}=await a.asset('公开检索',true,[['example.txt','可检索附件内容']]);
 const found=async()=> (await guest.get('/discovery-data?q='+encodeURIComponent('可检索附件内容'))).json().total;
 const store=assetStore(db);
 const row=(await store.owned(a.id,id))[0];
 const update=(v,attachment)=>store.update(a.id,id,v,{...row.content,attachment,attachments:undefined},'private',true);
 assert.equal((await a.post('index',{id,file:f.id})).headers.location,'/knowledge/asset/'+id+'?index=ready');
 assert.equal(await found(),1);
 await update(1,{...f,access:'private'});
 assert.equal(await found(),0);
 const q='/knowledge?q='+encodeURIComponent('可检索附件内容');
 assert.doesNotMatch((await b.get(q)).body,/example\.txt/);
 assert.match((await a.get(q)).body,/example\.txt/);
 await update(2,undefined);
 assert.doesNotMatch((await a.get(q)).body,/example\.txt/);
 assert.equal((await a.post('index',{id,file:f.id})).statusCode,404);
 const book=await a.make('book','目录'),other=await b.make('book','不可见');
 assert.equal((await a.post('move',{id:book,parent:other,version:'1'})).statusCode,404);
 const doc=await a.make('note','文档',book);
 const responses=await Promise.all(['内容甲','内容乙'].map(body=>a.post('save',{id:doc,title:'文档',version:'1',body})));
 assert.deepEqual(responses.map(r=>r.statusCode).sort(),[303,409]);
 assert.equal((await a.get('/knowledge?q=x&q=y')).statusCode,400);
 assert.equal((await guest.get('/knowledge/targets')).statusCode,401);
});
test('inline labels follow stable IDs and disappear on revocation, including editor and snippets',async t=>{
 const {owner:a,other:b,db}=await fixture(t);
 const book=await a.make('book','引用测试');
 const {id}=await b.asset('来自乙的名称');
 const doc=await a.make('note','测试文档',book,{body:'手记 [[来自乙的名称]]'});
 const rich=await a.make('note','富文本文档',book,{bodyHtml:'<p>手记 <a href="/knowledge/asset/'+id+'">来自乙的名称</a></p>'});
 const store=assetStore(db);
 const row=(await store.owned(b.id,id))[0];
 await store.update(b.id,id,1,{...row.content,title:'调整后的名称'},'private',true);
 const copy=await a.asset('来自乙的名称');
 const read=d=>a.get('/knowledge/'+d);
 const saved=(await db.query('SELECT html,body FROM knowledge_nodes WHERE id=$1',[doc])).rows[0];
 assert.match(saved.html,new RegExp(id));
 assert.doesNotMatch(saved.body,/来自乙的名称/);
 assert.equal((await a.post('save',{id:doc,version:'1',title:'测试文档',bodyHtml:saved.html})).statusCode,303);
 assert.match((await read(doc)).body,/调整后的名称/);
 assert.doesNotMatch((await read(doc)).body,new RegExp(copy.id));
 await store.removePublic(b.id,id,2,'withdraw','private');
 for(const d of [doc,rich]){
  for(const suffix of ['','?edit=1']){
   const body=(await read(d+suffix)).body;
   assert.doesNotMatch(body,/来自乙的名称|调整后的名称/);
   assert.match(body,/引用不可用/);
  }
 }
 assert.doesNotMatch((await a.get('/knowledge?q='+encodeURIComponent('手记'))).body,/来自乙的名称|调整后的名称/);
});
test('a truncated backlink list never discards outgoing inline references on edit',async t=>{
 const {db,owner:a}=await fixture(t);
 const root=await a.make('book','大量反链');
 const {id}=await a.asset('正文目标');
 const doc=await a.make('note','编辑我',root,{body:'[[正文目标]]'});
 await db.query(`WITH sources AS (
   INSERT INTO knowledge_nodes(id,owner_id,parent,kind,title)
   SELECT ('00000000-0000-4000-8000-'||lpad(i::text,12,'0'))::uuid,$1,$2,'note','引用方'||i FROM generate_series(1,301) i
   RETURNING id)
   INSERT INTO knowledge_edges(owner_id,src,dst,kind)
   SELECT $1,'n:'||id,$3,'ref' FROM sources`,[a.id,root,'n:'+doc]);
 const edit=async()=> (await a.get('/knowledge/'+doc+'?edit=1')).body;
 assert.ok((await edit()).includes('/knowledge/asset/'+id));
 const html=(await db.query('SELECT html FROM knowledge_nodes WHERE id=$1',[doc])).rows[0].html;
 assert.equal((await a.post('save',{id:doc,version:'1',title:'编辑我',bodyHtml:html})).statusCode,303);
 assert.ok((await edit()).includes('/knowledge/asset/'+id));
});
test('workspace uses multiple keywords across fields and long hydrated notes stay readable',async t=>{
 const {owner:a,db}=await fixture(t);
 const {id}=await a.asset('测评');
 assert.ok((await a.get('/workspace?q='+encodeURIComponent('测评 正文'))).body.includes('/workspace/'+id));
 const book=await a.make('book','长文');
 const markup='<p><strong>内容</strong></p>'.repeat(4250);
 const note=await a.make('note','引用较多的笔记',book,{bodyHtml:markup+('<a href="/knowledge/asset/'+id+'">引用</a>').repeat(40)});
 const store=assetStore(db),row=(await store.owned(a.id,id))[0];
 await store.update(a.id,id,1,{...row.content,title:'&'.repeat(120)},'private',true);
 for(const suffix of ['','?edit=1']){
  const page=await a.get('/knowledge/'+note+suffix);
  assert.equal(page.statusCode,200);
  assert.ok(page.body.includes((suffix?'&amp;amp;':'&amp;').repeat(120)));
 }
});
