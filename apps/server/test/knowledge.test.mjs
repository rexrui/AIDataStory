import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {decodeHTML} from 'entities';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {attachmentFor,locateAttachment} from '../dist/assets/files.js';

import {readFile} from 'node:fs/promises';
const docURL=(id,doc)=>'/assets/'+id+'/docs/'+doc;
const origin='https://kb.test';
async function fixture(t){
 const db=await openDb({dataDir:'memory://'});
 const bytes=new Map();
 const app=createApp(db,{origin,additionalOrigins:['https://alias.test'],attachmentStorage:{read:async f=>bytes.get(f.id)}});
 t.after(async()=>{await app.close();await db.close()});
 async function user(nickname){
  const res=await app.inject({method:'POST',url:'/register',headers:{origin,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({user_code:'Test_'+nickname,email:nickname+'@test.example',password:randomUUID(),nickname}).toString()});
  const cookie=res.headers['set-cookie'].split(';')[0];
  const get=url=>app.inject({url,headers:{cookie}});
  const csrf=(await get('/workspace/new')).body.match(/name="csrf" value="([^"]+)"/)[1];
  const send=(url,data)=>app.inject({url,method:'POST',headers:{cookie,origin},payload:{csrf,...data}});
  const post=(id,action,data={})=>send('/workspace/'+id+'/knowledge',{action,...data});
  const id=(await db.query('SELECT id FROM users WHERE nickname=$1',[nickname])).rows[0].id;
  async function make(id,title,parent='',other={}){
   const r=await post(id,'create',{title,parent,...other});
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
  return {get,send,post,make,id,asset};
 }
 return {db,owner:await user('owner'),other:await user('other'),guest:{get:url=>app.inject({url})}};
}
test('versioned materials and body links share a neighbor, not a lifetime or audience',async t=>{
 const {owner:a,other:b,guest,db}=await fixture(t);
 const {id}=await a.asset('售后助手',true,[['说明书.txt','安装手册'],['private.txt','保密','private']]);
 const target=(await b.asset('退款查询')).id,hidden=(await a.asset('内部工具',false)).id;
 const guide=await a.make(id,'部署指南','',{shared:'1'});
 await a.make(id,'安装步骤',guide,{shared:'1'});
 await a.make(id,'隐藏说明');
 const asset={kind:'asset',id:target,access:'follow'};
 const url={kind:'url',name:'操作手册',url:'https://manual.test/a',access:'follow'};
 const secret={kind:'url',name:'机密手册',url:'https://private.test/secret'};
 const materials=[asset,url,secret,{...asset,id:hidden}];
 const base={title:'售后助手 | Sample',summary:'说明',topic:'office',body:'正文'};
 const edit='/workspace/'+id,read='/assets/'+id,focus='/discovery-focus/'+id;
 const write=(version,materials,action='publish',body=base.body)=>a.send(edit,{...base,version:String(version),action,body,materials:JSON.stringify(materials)});
 const after=async who=>(await who.get(focus)).json().groups;
 const row=async()=>(await assetStore(db).owned(a.id,id))[0];
 assert.equal((await write(1,materials,'publish','[[退款查询]] [[退款查询]]')).statusCode,303);
 const first=await row();
 assert.deepEqual(first.content.materials,[asset,url,{...secret,access:'private'},materials[3]]);
 assert.deepEqual(first.content.refs,['a:'+target]);
 assert.equal((await a.post(id,'link',{kind:'calls',to:'a:'+target,shared:'1'})).statusCode,303);
 const view=(await guest.get(read)).body;
 assert.match(view,/操作手册/);
 assert.match(view,/data-count="materials">5</);
 assert.match(view,/data-count="relations">1</);
 assert.doesNotMatch(view,/历史版本|添加资料|隐藏说明|private.txt/);
 assert.match((await a.get(edit)).body,/data-count="materials">9</);
 const [group]=await after(guest);
 assert.deepEqual(group.edges.map(e=>e.kind).sort(),['calls','inline','material']);
 assert.match((await guest.get('/assets/'+target)).body,/资料引用/);
 for(const path of [read,focus,read+'/copy','/api/v1/assets/'+id,'/discovery-data?view=relations']){
  const r=await guest.get(path);assert.equal(r.statusCode,200);
  assert.ok(!r.body.includes(hidden)&&!/机密手册|private\.test|内部工具/.test(r.body),path);
 }
 const search=async(who,q)=>(await who.get('/discovery-data?q='+encodeURIComponent(q))).json().items.some(r=>r.id===id);
 assert.equal(await search(guest,'操作手册'),true);
 assert.equal(await search(guest,'机密手册'),false);
 assert.equal(await search(a,'机密手册'),true);
 assert.equal((await write(2,[asset,{...url,name:'草稿手册'}],'save-draft')).statusCode,303);
 assert.match((await guest.get(read)).body,/操作手册/);
 assert.doesNotMatch((await guest.get(read)).body,/草稿手册/);
 assert.match((await a.get(edit)).body,/草稿手册/);
 assert.deepEqual((await after(a))[0].edges.map(e=>e.kind).sort(),['calls','material']);
 assert.equal((await write(3,[asset])).statusCode,303);
 assert.deepEqual((await after(guest))[0].edges.map(e=>e.kind).sort(),['calls','material']);
 assert.equal((await write(4,[])).statusCode,303);
 assert.deepEqual((await after(guest))[0].edges.map(e=>e.kind),['calls']);
 assert.equal((await a.post(id,'unlink',{kind:'calls',to:'a:'+target})).statusCode,303);
 assert.deepEqual(await after(guest),[]);
 const restore=await a.get(edit+'?revision='+first.working_revision_id);
 assert.match(restore.body,/操作手册/);
 assert.ok(restore.body.includes(target));
 assert.doesNotMatch(restore.body,/access&quot;:&quot;follow/);
 assert.doesNotMatch((await guest.get(read)).body,/操作手册/);
 const snapshot=await a.send('/workspace/snapshot',{...base,type:'skill',docId:id,version:'5',materials:JSON.stringify([asset,secret])});
 assert.equal(snapshot.statusCode,200);
 assert.match((await a.get(edit+'?resume=1')).body,/机密手册/);
 assert.deepEqual(await after(a),[]);
 const store=assetStore(db),item=(await store.owned(b.id,target))[0];
 await store.update(b.id,target,1,{...item.content,title:'退款新名'},'private',true);
 for(const path of [edit+'?resume=1',edit+'/history'])assert.match((await a.get(path)).body,/退款新名/);
 await store.removePublic(b.id,target,2,'withdraw','private');
 const denied=await a.send('/workspace/snapshot',{...base,type:'skill',docId:id,version:'5',seq:snapshot.json().seq,materials:JSON.stringify([asset])});
 assert.equal(denied.statusCode,400);
 assert.ok(!denied.body.includes(target));
 for(const path of [edit,edit+'?resume=1',edit+'/history',focus,read]){
  const r=await a.get(path);assert.equal(r.statusCode,200);
  assert.ok(!r.body.includes(target)&&!/退款新名|退款查询/.test(r.body),path);
 }
});
test('hidden material recovery respects the selected version even after the target republishes',async t=>{
 const {owner:a,other:b,guest,db}=await fixture(t),store=assetStore(db);
 const snapshot='/workspace/snapshot';
 for(const from of ['draft','history'])for(const keep of [false,true])for(const autosave of [false,true]){
  await t.test([from,keep?'private':'removed',autosave?'autosave':'direct'].join(' '),async()=>{
   const suffix=[from,keep,autosave].join('-');
   const {id}=await a.asset('资料来源'+suffix),edit='/workspace/'+id;
   const target=(await b.asset('撤回资料'+suffix)).id;
   const shared={kind:'asset',id:target,access:'follow'};
   const expected=keep?[{...shared,access:'private'}]:[];
   const row=async()=>(await store.owned(a.id,id))[0];
   const original=await row();
   if(from==='history'&&keep)await store.update(a.id,id,1,{...original.content,materials:[shared]},'private',true);
   const previous=await row();
   await store.update(a.id,id,previous.version,{...previous.content,title:'当前版'+suffix,materials:[shared]},'private',true);
   const base={docId:id,type:'skill',version:String((await row()).version),title:'资料来源 | Sample '+suffix,topic:'office',summary:'说明',body:'测试'};
   if(from==='draft'){
    const saved=await a.send(snapshot,{...base,materials:JSON.stringify(expected)});
    assert.equal(saved.statusCode,200);
   }
   const other=(await store.owned(b.id,target))[0];
   assert.ok(await store.removePublic(b.id,target,1,'withdraw','private'));
   const fields=(res,status=200)=>{
    assert.equal(res.statusCode,status);
    assert.ok(!res.body.includes(target)&&!res.body.includes('撤回资料'));
    const data=Object.fromEntries([...res.body.matchAll(/name="(seq|sourceRevision|materials)" value="([^"]*)"/g)].map(([,key,value])=>[key,decodeHTML(value)]));
    assert.equal(data.materials,'[]');
    assert.ok(data.seq);
    if(from==='history')assert.equal(data.sourceRevision,previous.working_revision_id);
    return {...base,...data};
   };
   let form=fields(await a.get(edit+(from==='draft'?'?resume=1':'?revision='+previous.working_revision_id)));
   form=fields(await a.send(edit,{...form,action:'preview'}));
   form=fields(await a.send(edit,{...form,action:'resume'}));
   form=fields(await a.send(edit,{...form,action:'publish',title:''}),400);
   if(autosave)for(let i=0;i<2;i++){
    const res=await a.send(snapshot,form);
    assert.equal(res.statusCode,200);
    form.seq=res.json().seq;
    const draft=(await db.query('SELECT content FROM document_drafts WHERE doc_id=$1',[id])).rows[0];
    assert.deepEqual(draft.content.materials,expected);
   }
   assert.equal((await a.send(edit,{...form,action:'publish'})).statusCode,303);
   assert.ok(await store.update(b.id,target,2,other.content,'private',true));
   assert.deepEqual((await guest.get('/discovery-focus/'+id)).json().groups,[]);
   assert.ok(!(await guest.get('/assets/'+id)).body.includes(target));
   assert.deepEqual((await row()).content.materials,expected);
  });
 }
});
test('a historical material source must be a revision of the edited asset',async t=>{
 const {owner:a,other:b,db}=await fixture(t);
 const {id}=await a.asset('资料来源'),target=(await b.asset('无权载入')).id;
 const sourceRevision=(await assetStore(db).owned(b.id,target))[0].working_revision_id;
 for(const path of ['/workspace/snapshot','/workspace/'+id]){
  const res=await a.send(path,{type:'skill',docId:id,version:'1',action:'save-draft',materials:'[]',sourceRevision});
  assert.equal(res.statusCode,404);
  assert.ok(!res.body.includes(sourceRevision));
 }
});
test('material validation rejects unsafe URLs and forged references; legacy edits preserve existing entries',async t=>{
 const {owner:a,other:b,db}=await fixture(t);
 const {id}=await a.asset('资料来源');
 const target=(await b.asset('内部资产',false)).id;
 const post=(materials,version='1',action='save-draft')=>a.send('/workspace/'+id,{action,version,title:'材料',materials});
 const url={kind:'url',name:'手册',url:'https://docs.test/manual',access:'private'};
 for(const input of [[{kind:'asset',id:target}],[{kind:'asset',id}],[{...url,access:'public'}],[url,url],
  ...['javascript:alert(1)','https://u:p@bad.test','//docs.test',origin+'/assets/'+target,'https://alias.test/workspace/'+target+'?read=1'].map(link=>[{...url,url:link}])]){
  const r=await post(JSON.stringify(input));
  assert.equal(r.statusCode,400);assert.ok(!r.body.includes(target));
 }
 assert.equal((await post(JSON.stringify([url]))).statusCode,303);
 assert.equal((await post(undefined,'2')).statusCode,303);
 assert.deepEqual((await assetStore(db).owned(a.id,id))[0].content.materials,[url]);
 const preview=await post(JSON.stringify([url]),'3','preview');
 assert.equal(preview.statusCode,200);assert.match(preview.body,/name="materials"/);
});
test('rejected mixed materials keep authorized edits, additions and removals in the form only',async t=>{
 const {owner:a,other:b,db}=await fixture(t);
 const {id}=await a.asset('资料编辑'),store=assetStore(db);
 const withdrawn={kind:'asset',id:(await b.asset('撤回目标')).id,access:'follow'};
 const added={kind:'asset',id:(await b.asset('有效目标')).id,access:'private'};
 const url={kind:'url',name:'原手册',url:'https://docs.test/old',access:'follow'};
 const saved=[url,withdrawn,{...url,name:'已移除',url:'https://docs.test/remove'}];
 const post=(materials,version='2')=>a.send('/workspace/'+id,{action:'save-draft',version,title:'工作稿',materials:JSON.stringify(materials)});
 assert.equal((await post(saved,'1')).statusCode,303);
 assert.ok(await store.removePublic(b.id,withdrawn.id,1,'withdraw','private'));
 const edited={...url,name:'新手册',url:'https://docs.test/new',access:'private'};
 const extra={...url,name:'附录',url:'https://docs.test/appendix'};
 const valid=[edited,added,extra];
 for(const invalid of [{...withdrawn,title:'撤回目标'},{...url,name:'危险链接',url:'javascript:alert(1)'}]){
  const response=await post([edited,invalid,{...added,title:'伪造标题'},extra]);
  assert.equal(response.statusCode,400);
  assert.ok(!response.body.includes(withdrawn.id));
  assert.doesNotMatch(response.body,/撤回目标|危险链接|伪造标题/);
  const input=response.body.match(/name="materials" value="([^"]+)"/)[1];
  assert.deepEqual(JSON.parse(decodeHTML(input)),valid);
  assert.match(response.body,/有效目标/);
  assert.deepEqual((await store.owned(a.id,id))[0].content.materials,saved);
 }
 assert.equal((await post(valid)).statusCode,303);
 assert.deepEqual((await store.owned(a.id,id))[0].content.materials,[...valid,withdrawn]);
});
test('ambiguous wiki titles keep the draft and request an explicit choice',async t=>{
 const {owner:a,db}=await fixture(t);
 const {id}=await a.asset('同名');
 // A title is still ambiguous across kinds.
 await assetStore(db).create(a.id,'prompt',contentFrom('prompt',{title:'同名',topic:'office',summary:'用途',body:'正文'}),'private',true);
 const r=await a.send('/workspace/'+id,{version:'1',action:'save-draft',body:'请参考 [[同名]]'});
 assert.equal(r.statusCode,400);assert.match(r.body,/重名/);assert.match(r.body,/请参考/);
});
test('asset relations page beyond 300 incoming peers and prioritize the only outgoing control',async t=>{
 const {owner:a,guest,db}=await fixture(t);
 const {id}=await a.asset('关联中心'),out=(await a.asset('可解除')).id;
 await db.query(`WITH peers AS (
  INSERT INTO assets(id,owner_id,type,working_revision_id,published_revision_id,working_status)
  SELECT gen_random_uuid(),$1,'skill',rev,rev,'private' FROM (SELECT gen_random_uuid() rev FROM generate_series(1,301)) f
  RETURNING id,working_revision_id
 ) INSERT INTO asset_revisions(id,asset_id,content)
 SELECT working_revision_id,id,jsonb_build_object('title','反链示例','topic','office','refs',jsonb_build_array($2::text)) FROM peers`,[a.id,'a:'+id]);
 assert.equal((await a.post(id,'link',{to:'a:'+out,kind:'depends'})).statusCode,303);
 const first=await a.get('/workspace/'+id);
 assert.match(first.body,/data-count="relations">302</);
 assert.match(first.body,/解除/);
 assert.match(first.body,/relationPage=2/);
 const last=await guest.get('/assets/'+id+'?relationPage=11');
 assert.match(last.body,/data-count="relations">301</);
 assert.match(last.body,/relationPage=10/);
 assert.equal((last.body.match(/反链示例/g)??[]).length,1);
 assert.ok(!last.body.includes(out));
});
test('material references and search recheck the live target across hide, disable, delete and restore',async t=>{
 const {owner:a,other:b,guest,db}=await fixture(t);
 const {id}=await a.asset('协作指南'),target=(await b.asset('检索目标')).id;
 const source='/workspace/'+id,materials=JSON.stringify([{kind:'asset',id:target,access:'follow'}]);
 const update=version=>a.send(source,{version,action:'publish',materials,title:'协作指南 | Sample',topic:'office',body:'说明',summary:'示例'});
 assert.equal((await update('1')).statusCode,303);
 const check=async live=>{
  for(const who of [guest,a]){
   for(const endpoint of ['/assets/','/discovery-focus/']){
    const view=await who.get(endpoint+id);
    assert.equal(view.statusCode,200);assert.equal(view.body.includes(target),live);
    assert.equal(view.body.includes('检索目标'),live);
   }
   const search=await who.get('/discovery-data?q='+encodeURIComponent('协作指南 检索目标'));
   assert.equal(search.json().total,live?1:0);
  }
 };
 await check(true);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[target]);await check(false);
 await db.query('UPDATE assets SET hidden_at=NULL WHERE id=$1',[target]);
 await db.query('UPDATE users SET disabled_at=now() WHERE id=$1',[b.id]);await check(false);
 await db.query('UPDATE users SET disabled_at=NULL WHERE id=$1',[b.id]);
 const store=assetStore(db),row=(await store.owned(b.id,target))[0];
 await store.removePublic(b.id,target,1,'delete','private');await check(false);
 assert.equal((await update('2')).statusCode,400);
 assert.ok(!await store.update(a.id,target,2,row.content,'private',true,false,true));
 await db.query("UPDATE users SET role='admin' WHERE id=$1",[b.id]);
 assert.ok(await store.update(b.id,target,2,row.content,'private',true,false,true));await check(true);
});
test('same-asset links remain manageable on document pages and never count as neighbors',async t=>{
 const {owner:a}=await fixture(t);
 const {id}=await a.asset('编写指南');
 const doc=await a.make(id,'索引文档');
 const edge={kind:'contains',to:'d:'+doc};
 assert.equal((await a.post(id,'link',edge)).statusCode,303);
 assert.match((await a.get('/workspace/'+id)).body,/data-count="relations">0</);
 assert.match((await a.get(docURL(id,doc))).body,/解除/);
 assert.equal((await a.post(id,'unlink',edge)).statusCode,303);
 assert.doesNotMatch((await a.get(docURL(id,doc))).body,/解除/);
});
test('upgrade drops only empty legacy tables atomically and preserves attachments',async t=>{
 const db=await openDb({dataDir:'memory://'});
 t.after(()=>db.close());
 const retired=async()=> (await db.query("SELECT tablename FROM pg_tables WHERE tablename IN ('knowledge_nodes','knowledge_pins','knowledge_edges')")).rows;
 assert.deepEqual(await retired(),[]);
 // Replay only the legacy DDL in this isolated database to exercise the upgrade guard.
 const {PGlite}=await import('@electric-sql/pglite');
 const pg=new PGlite('memory://');
 t.after(()=>pg.close());
 const run=async name=>pg.exec(await readFile(new URL('../migrations/'+name,import.meta.url),'utf8'));
 for(const name of ['001-identity.sql','002-assets.sql','009-knowledge.sql'])await run(name);
 await pg.exec("INSERT INTO users(id,email,nickname,password_hash) VALUES(gen_random_uuid(),'demo@example.test','演示','stub'); INSERT INTO knowledge_nodes(id,owner_id,title,kind) SELECT gen_random_uuid(),id,'保留','book' FROM users");
 await assert.rejects(run('010-asset-knowledge.sql'),/legacy knowledge/);
 await pg.exec('ROLLBACK');
 assert.equal((await pg.query('SELECT title FROM knowledge_nodes')).rows[0].title,'保留');
 await pg.exec('DELETE FROM knowledge_nodes');
 await run('010-asset-knowledge.sql');await run('010-asset-knowledge.sql');
 assert.equal((await pg.query("SELECT to_regclass('knowledge_nodes') AS old")).rows[0].old,null);
 await pg.query('SELECT * FROM knowledge_files');
});
test('documents inherit every ancestor permission and enforce CSRF, ownership, hierarchy and versions',async t=>{
 const {owner:a,other:b,guest}=await fixture(t);
 const {id}=await a.asset('根资产'),other=(await a.asset('其他资产')).id;
 assert.equal((await a.send('/knowledge',{action:'create'})).statusCode,404);
 assert.doesNotMatch((await a.get('/workspace')).body,/href="\/knowledge"/);
 assert.equal((await a.post(id,'create',{csrf:'bad',title:'X'})).statusCode,403);
 const root=await a.make(id,'私有父文档');
 const child=await a.make(id,'下级说明',root,{body:'独特短语',shared:'1'});
 const url=docURL(id,child);
 assert.equal((await b.get(url)).statusCode,404);
 assert.equal((await b.post(id,'create',{title:'违规'})).statusCode,404);
 assert.equal((await a.post(other,'create',{parent:child,title:'跨资产'})).statusCode,404);
 const change={document:root,version:'1',title:'父文档',shared:'1'};
 assert.equal((await a.post(id,'save',{...change,parent:child})).statusCode,409);
 assert.equal((await a.post(id,'remove',change)).statusCode,409);
 for(const path of ['/assets/'+id,'/discover?view=relations','/discovery-data?view=relations','/workspace/reference-targets']){
  const res=await b.get(path);assert.equal(res.statusCode,200);assert.ok(!res.body.includes(child));assert.doesNotMatch(res.body,/私有父文档|下级说明|独特短语/);
 }
 const find=async who=>(await who.get('/discovery-data?q='+encodeURIComponent('根资产 独特短语'))).json().items.map(r=>r.id);
 assert.deepEqual(await find(a),[id]);assert.deepEqual(await find(guest),[]);
 const saves=await Promise.all(['甲','乙'].map(s=>a.post(id,'save',{...change,bodyHtml:'<h2>你好'+s+'</h2><script>oops()</script>'})));
 assert.deepEqual(saves.map(r=>r.statusCode).sort(),[303,409]);
 assert.deepEqual(await find(guest),[id]);
 assert.match((await guest.get(url)).body,/独特短语/);
 assert.equal((await b.get(url+'?edit=1')).statusCode,404);
 const body=(await guest.get(docURL(id,root))).body;
 assert.match(body,/<h2>你好/);assert.doesNotMatch(body,/oops\(/);
 assert.equal((await a.post(id,'save',{...change,version:'2',shared:''})).statusCode,303);
 assert.deepEqual(await find(guest),[]);
 assert.equal((await a.post(id,'remove',{document:child,version:'1'})).statusCode,303);
 assert.equal((await a.get(url)).statusCode,404);
 assert.equal((await a.get('/workspace/reference-targets?q=x&q=y')).statusCode,400);
 assert.equal((await guest.get('/workspace/reference-targets')).statusCode,401);
});
test('all five bodies link by stable ID, track revisions and remove references on save',async t=>{
 const {owner:a,other:b,guest,db}=await fixture(t);
 const {id}=await b.asset('目标名称');
 const store=assetStore(db),row=(await store.owned(b.id,id))[0];
 const ids=[];
 for(const type of ['prompt','skill','agent','tool','ai_app']){
  const docId=randomUUID();
  const response=await a.send('/workspace/new',{docId,type,action:'publish',title:'来源'+type+' | Source'+type,summary:'用途',topic:'office',bodyHtml:'<p>请阅读 <a href="/assets/'+id+'">目标名称</a></p>',subtype:'api',url:'https://example.test',permissions:'无',dependencies:'无',risks:'无',goal:'示例',bounds:'边界',audience:'所有人'});
  assert.equal(response.statusCode,303);
  ids.push(docId);
  assert.ok((await guest.get('/assets/'+id)).body.includes('来源'+type));
 }
 await store.update(b.id,id,1,{...row.content,title:'新名称'},'private',true);
 await a.asset('目标名称');
 for(const src of ids){
  assert.match((await guest.get('/assets/'+src)).body,/新名称/);
  assert.match((await a.get('/workspace/'+src)).body,/新名称/);
  assert.doesNotMatch((await guest.get('/api/v1/assets/'+src)).body,/目标名称/);
 }
 const src=ids[0],saved=(await store.owned(a.id,src))[0].content;
 assert.ok(saved.bodyHtml.includes(id));assert.doesNotMatch(saved.body,/目标名称/);
 await store.update(a.id,src,1,contentFrom('prompt',{...saved,body:'新版',bodyHtml:''}),'private',false);
 assert.doesNotMatch((await a.get('/workspace/'+src)).body,/新名称/);
 assert.match((await guest.get('/assets/'+id)).body,/来源prompt/);
 await store.update(a.id,src,2,contentFrom('prompt',{...saved,body:'新版',bodyHtml:''}),'private',true);
 assert.doesNotMatch((await guest.get('/assets/'+id)).body,/来源prompt/);
 await store.removePublic(b.id,id,2,'withdraw','private');
 for(const url of ['/workspace/'+ids[1],'/assets/'+ids[1],'/api/v1/assets/'+ids[1],'/discovery-data?view=relations','/discover?view=relations']){
  const res=await a.get(url);assert.equal(res.statusCode,200);
  assert.ok(!res.body.includes(id));assert.doesNotMatch(res.body,/新名称/);
 }
});
test('manual relationships are independent, opt-in and restricted to live endpoints',async t=>{
 const {owner:a,other:b,guest,db}=await fixture(t);
 const {id}=await a.asset('来源工具'),y=await b.asset('目标工具'),z=await a.asset('私有工具',false);
 const edge={to:'a:'+y.id,kind:'depends'};
 assert.equal((await b.post(id,'link',edge)).statusCode,404);
 assert.equal((await a.post(id,'link',{...edge,to:'a:'+z.id,shared:'1'})).statusCode,409);
 const graph=async who=>(await who.get('/discovery-data?view=relations')).json().network;
 for(const kind of ['ref','depends','calls','contains','derived','alternative','collaborates']){
  assert.equal((await a.post(id,'link',{...edge,kind})).statusCode,303);
 }
 assert.equal((await graph(a)).edges.length,7);assert.equal((await graph(b)).edges.length,0);
 assert.equal((await a.post(id,'link',{...edge,shared:'1'})).statusCode,303);
 assert.match((await guest.get('/assets/'+y.id)).body,/来源工具/);
 assert.deepEqual((await graph(guest)).edges.map(e=>e.kind),['depends']);
 const mine=(await a.get('/discovery-data?scope=mine&view=relations')).json();
 assert.equal(mine.total,2);assert.ok(!JSON.stringify(mine).includes(y.id));
 const panel=await a.get('/discover?scope=mine&view=relations');
 assert.match(panel.body,/搜索资产、子文档或已解析附件/);
 assert.doesNotMatch(panel.body,/搜索公开资产/);
 assert.equal((await a.post(id,'unlink',edge)).statusCode,303);
 assert.equal((await graph(guest)).edges.length,0);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[y.id]);
 assert.ok(!JSON.stringify(await graph(a)).includes(y.id));
 assert.doesNotMatch((await a.get('/workspace/'+id)).body,/目标工具/);
 await assetStore(db).removePublic(b.id,y.id,1,'delete','private');
 assert.equal((await graph(a)).edges.length,0);
});
test('focus folds authorized document sources, keeps both directions and never includes a self-loop or second hop',async t=>{
 const {owner:a,other:b,guest,db}=await fixture(t);
 const {id}=await a.asset('售后助手'),tool=(await b.asset('退款查询')).id,extra=(await b.asset('退款导出')).id;
 const url='/discovery-focus/'+id;
 const doc=await a.make(id,'操作指南','',{shared:'1',bodyHtml:'<a href="/assets/'+tool+'">查询</a><a href="/assets/'+id+'">本页</a>'});
 const privateParent=await a.make(id,'仅内部');
 const privateDoc=await a.make(id,'秘密文档',privateParent,{shared:'1',bodyHtml:'<a href="/assets/'+tool+'">查询</a>'});
 assert.equal((await a.post(id,'link',{kind:'calls',to:'a:'+tool,shared:'1'})).statusCode,303);
 assert.equal((await b.post(tool,'link',{kind:'depends',to:'a:'+id,shared:'1'})).statusCode,303);
 assert.equal((await b.post(tool,'link',{kind:'ref',to:'a:'+extra,shared:'1'})).statusCode,303);
 const response=await guest.get(url);
 assert.equal(response.statusCode,200);
 assert.ok(!response.body.includes(privateDoc)&&!response.body.includes('秘密文档'));
 const {groups,similar}=response.json();
 assert.deepEqual(groups.map(g=>g.id),[tool]);
 const second=(await guest.get(url+'?depth=2')).json().second;
 assert.deepEqual(second.map(g=>[g.id,g.via]),[[extra,tool]]);
 assert.deepEqual(groups[0].edges.map(e=>e.direction+':'+e.kind).sort(),['in:depends','out:calls','out:inline']);
 const detail='/api/v1/assets/'+id+'?include=relations';
 const result=(await guest.get(detail)).json().relations;
 assert.equal(result.total,3);
 assert.deepEqual(result.items.find(e=>e.kind==='inline').source_document,{title:'操作指南',href:docURL(id,doc)});
 assert.ok(!JSON.stringify(result).includes(privateDoc));
 const edge=groups[0].edges.find(e=>e.kind==='inline');
 assert.equal(edge.source,'操作指南');assert.equal(edge.href,docURL(id,doc));
 assert.deepEqual(similar.map(g=>[g.id,g.reason]),[[extra,'同主题']]);
 assert.ok((await a.get(url)).body.includes(privateDoc));
 assert.deepEqual((await a.get(url+'?scope=mine')).json().groups,[]);
 assert.equal((await guest.get(url+'?type=Tool')).statusCode,404);
 assert.equal((await guest.get(url+'?q='+encodeURIComponent('秘密文档'))).statusCode,404);
 assert.equal((await a.post(id,'save',{document:doc,version:'1',title:'不再共享'})).statusCode,303);
 assert.ok(!(await guest.get(url)).body.includes(doc));
 const updated=(await guest.get(detail)).json().relations;
 assert.equal(updated.total,2);
 assert.ok(!JSON.stringify(updated).includes(doc));
 await assetStore(db).removePublic(b.id,tool,1,'withdraw','private');
 const revoked=await guest.get(url);
 assert.deepEqual((await guest.get(detail)).json().relations,{items:[],total:0,next_cursor:null});
 assert.deepEqual(revoked.json().groups,[]);
 assert.deepEqual((await guest.get(url+'?depth=2')).json().second,[]);
 assert.ok(!revoked.body.includes(tool)&&!revoked.body.includes('退款查询'));
 assert.equal((await guest.get('/discovery-focus/'+tool)).statusCode,404);
});
test('focus applies full discovery filters before independently paging neighbors beyond 300 assets',async t=>{
 const {owner:a,guest,db}=await fixture(t);
 const {id}=await a.asset('A 目标'),far=(await a.asset('Z 目标')).id,near=(await a.asset('B 目标')).id,other=(await a.asset('C 排除')).id;
 for(const to of [far,near,other])assert.equal((await a.post(id,'link',{kind:'depends',to:'a:'+to,shared:'1'})).statusCode,303);
 await db.query(`WITH fill AS (
  INSERT INTO assets(id,owner_id,type,working_revision_id,published_revision_id,working_status)
  SELECT gen_random_uuid(),$1,'skill',rev,rev,'private' FROM (SELECT gen_random_uuid() rev FROM generate_series(1,300)) f
  RETURNING id,working_revision_id
 ) INSERT INTO asset_revisions(id,asset_id,content)
 SELECT working_revision_id,id,'{"title":"M 目标","topic":"office","tags":""}'::jsonb FROM fill`,[a.id]);
 const query='?sort=title&type=Skill&q='+encodeURIComponent('目标');
 const list=(await guest.get('/discovery-data'+query)).json();
 assert.equal(list.items.length,300);assert.ok(!list.items.some(x=>x.id===far));
 const url='/discovery-focus/'+id+query+'&limit=1';
 const first=await guest.get(url);
 assert.equal(first.statusCode,200);
 const {groups,next_cursor}=first.json();
 assert.equal(groups.length,1);assert.ok(next_cursor);
 const second=(await guest.get(url+'&cursor='+encodeURIComponent(next_cursor))).json();
 assert.equal(second.next_cursor,null);
 assert.deepEqual([...groups,...second.groups].map(g=>g.id).sort(),[near,far].sort());
 assert.equal((await guest.get(url+'&cursor=not-valid')).statusCode,400);
 assert.equal((await guest.get(url+'&tag=no-match')).statusCode,404);
});
test('old graph addresses retain search and scope without preloading the network',async t=>{
 const {owner:a}=await fixture(t);
 await a.asset('ABC');
 const old=await a.get('/knowledge/graph?mine=1&q=ABC&type=Skill&tag=abc');
 const dest=new URL(old.headers.location,origin);
 assert.equal(dest.pathname,'/discover');
 assert.deepEqual(Object.fromEntries(dest.searchParams),{view:'graph',scope:'mine',q:'ABC',type:'Skill',tag:'abc'});
 const html=await a.get('/discover?view=relations&scope=mine&q=ABC');
 assert.equal(html.statusCode,200);
 assert.doesNotMatch(html.body,/relations-(view|panel)|"network":/);
});
test('copied owner URLs, aliases and literal Markdown cannot publish private references',async t=>{
 const {owner:a,guest,other:b,db}=await fixture(t);
 const {id}=await a.asset('未公开目标',false);
 const doc=await a.make(id,'私密注解');
 const external='https://external.test/assets/'+randomUUID();
 const paths=['/workspace/'+id+'?read=1',origin+'/workspace/'+id+'?read=1#x','https://alias.test/assets/'+id+'?from=home',origin+docURL(id,doc)+'#headline'];
 const markup=paths.map(path=>'<p><a href="'+path+'">私密旧名</a></p>').join('')+
  '<p>[私密旧名]('+paths[0]+') 另见 '+paths[2]+'</p><pre><code>[私密旧名]('+paths[3]+')</code></pre>'+
  '<p><a href="'+external+'">外部资料</a></p>';
 const source=randomUUID();
 const write=await a.send('/workspace/new',{docId:source,type:'prompt',action:'publish',title:'副本 | Sample',topic:'office',summary:'用途',bodyHtml:markup});
 assert.equal(write.statusCode,303);
 const read=url=>guest.get(url);
 const owner=(await a.get('/workspace/'+source)).body;
 assert.ok(owner.includes(docURL(id,doc))&&owner.includes('/assets/'+id));
 assert.ok(owner.includes(external));
 const check=async()=>{
  for(const url of ['/assets/'+source,'/assets/'+source+'/copy','/api/v1/assets/'+source,'/discover?view=relations','/discovery-data?view=relations']){
   const res=await read(url);
   assert.equal(res.statusCode,200);
   assert.ok(!res.body.includes(id)&&!res.body.includes(doc)&&!/未公开目标|私密注解|私密旧名/.test(res.body),url);
  }
  for(const text of [id,doc,'私密旧名','私密注解']){
   assert.equal((await b.get('/discovery-data?q='+encodeURIComponent(text))).json().total,0);
   assert.equal((await read('/api/v1/assets?q='+encodeURIComponent(text))).json().total,0);
  }
 };
 await check();
 const n=await a.make(source,'公开说明','',{shared:'1',bodyHtml:markup});
 const view=(await guest.get(docURL(source,n))).body;
 assert.ok(!view.includes(id)&&!view.includes(doc)&&!view.includes('私密旧名'));
 assert.ok(view.includes(external));
 const snapshot=await a.send('/workspace/snapshot',{docId:source,type:'prompt',version:'1',bodyHtml:markup});
 assert.equal(snapshot.statusCode,200);
 const draft=(await a.get('/workspace/'+source+'?resume=1')).body;
 assert.ok(draft.includes('/assets/'+id)&&!draft.includes('私密旧名'));
 // Legacy stored aliases are authorized again on display, not trusted as external hyperlinks.
 const old=contentFrom('prompt',{title:'副本 | Sample',summary:'用途',topic:'office',bodyHtml:markup});
 assert.ok(old.body.includes('私密旧名')&&old.body.includes(id));
 await db.query('UPDATE asset_revisions SET content=$1::jsonb WHERE asset_id=$2',[JSON.stringify(old),source]);
 await check();
 assert.deepEqual((await db.query('SELECT content FROM asset_revisions WHERE asset_id=$1',[source])).rows[0].content,JSON.parse(JSON.stringify(old)));
});
test('titled Markdown protects private targets in assets, subdocuments and legacy reads',async t=>{
 const {owner:a,guest,db}=await fixture(t);
 const {id}=await a.asset('私有标题',false);
 const doc=await a.make(id,'内部手记');
 const src=randomUUID(),path='/assets/'+id,alias='https://alias.test'+docURL(id,doc);
 const body='可见文段 [私有标题]('+path+' "私有附注") '+
  "[私有标题]( <"+alias+"> '私有附注' ) "+
  '[私有[标题]]('+path+'?x=(y) (私有附注)) [外部标题](https://other.test'+path.replace(id,randomUUID())+' "外站")';
 const bodyHtml='<p>'+body.replaceAll('<','&lt;').replaceAll('>','&gt;')+
  ' [私有标题](<a href="'+alias+'">'+alias+'</a> "私有附注")</p>'+
  '<pre><code>[[代码示例]] [私有标题]('+path+' "私有附注")</code></pre>';
 const saved=await a.send('/workspace/new',{docId:src,type:'prompt',action:'publish',topic:'office',title:'粘贴示例 | Sample',summary:'用途',body});
 assert.equal(saved.statusCode,303);
 const child=await a.make(src,'共享手记','',{shared:'1',bodyHtml});
 const check=async()=>{
  for(const url of ['/assets/'+src,docURL(src,child),'/assets/'+src+'/copy','/api/v1/assets/'+src]){
   const res=await guest.get(url);
   assert.equal(res.statusCode,200);
   assert.ok(!res.body.includes(id)&&!res.body.includes(doc)&&!/私有|内部手记/.test(res.body),url);
   assert.ok(res.body.includes('可见文段')&&res.body.includes('外部标题'),url);
  }
  assert.match((await guest.get(docURL(src,child))).body,/\[\[代码示例\]\]/);
  for(const endpoint of ['/discovery-data?q=','/api/v1/assets?q=']){
   for(const q of ['私有',id,doc])assert.equal((await guest.get(endpoint+encodeURIComponent(q))).json().total,0,q);
   for(const q of ['可见文段','代码示例'])assert.equal((await guest.get(endpoint+encodeURIComponent(q))).json().total,1,q);
  }
 };
 await t.test('new writes',async()=>{
  await check();
  const saved=(await assetStore(db).owned(a.id,src))[0].content;
  assert.deepEqual(saved.refs.sort(),['a:'+id,'d:'+doc]);
  assert.ok(!saved.bodyHtml.includes('私有'));
 });
 const legacy={...contentFrom('prompt',{title:'旧正文',body}),refs:[]};
 await db.query('UPDATE asset_revisions SET content=$1 WHERE asset_id=$2',[JSON.stringify(legacy),src]);
 await db.query('UPDATE asset_documents SET body=$1,html=$2 WHERE id=$3',[body+' [[代码示例]]',bodyHtml,child]);
 await t.test('historical rows with a refs field',check);
});
test('history diff rechecks targets on both sides without rewriting revisions',async t=>{
 const {owner:a,other:b,db}=await fixture(t);
 const {id}=await a.asset('来源');
 const {id:target}=await b.asset('可撤回名称');
 const store=assetStore(db);
 await store.update(a.id,id,1,contentFrom('skill',{title:'来源',body:'当前文段'}),'private',false);
 const rows=async()=> (await db.query('SELECT id,content FROM asset_revisions WHERE asset_id=$1 ORDER BY created_at',[id])).rows;
 const [old,current]=await rows();
 for(const [revision,body] of [[old,'旧文段 [过时名称](https://alias.test/workspace/'+target+'?read=1 "附注")'],
  [current,'当前文段 [过时名称]('+origin+'/assets/'+target+')']]){
  await db.query('UPDATE asset_revisions SET content=$1 WHERE id=$2',[JSON.stringify({...revision.content,body}),revision.id]);
 }
 const before=await rows();
 const history=async()=> (await a.get('/workspace/'+id+'/history')).body;
 assert.match(await history(),/可撤回名称/);
 await store.removePublic(b.id,target,1,'withdraw','private');
 const diff=await history();
 assert.ok(!diff.includes(target)&&!/过时名称|可撤回名称/.test(diff));
 assert.match(diff,/旧文段 \[引用不可用\]/);
 assert.match(diff,/当前文段 \[引用不可用\]/);
 assert.deepEqual(await rows(),before);
});
test('legacy body search excludes internal labels without hiding ordinary linked assets',async t=>{
 const {owner:a,guest,db}=await fixture(t);
 const hidden=(await a.asset('私有资产',false)).id;
 const source=(await a.asset('历史来源')).id;
 const external='https://other.test/assets/'+randomUUID();
 const found=async q=>{
  const results=[];
  for(const path of ['/discovery-data?q=','/api/v1/assets?q='])results.push((await guest.get(path+encodeURIComponent(q))).json().total);
  return results;
 };
 const historical=async href=>{
  const bodyHtml='<p><a href="'+href+'">历史链接名称</a></p><p>独立文段</p><p><a href="'+external+'">外站资料</a></p>';
  const old=contentFrom('skill',{title:'历史来源',summary:'用途',topic:'office',bodyHtml});
  await db.query('UPDATE asset_revisions SET content=$1::jsonb WHERE asset_id=$2',[JSON.stringify(old),source]);
  return JSON.parse(JSON.stringify(old));
 };
 for(const href of ['/workspace/'+hidden+'?read=1','https://alias.test/assets/'+hidden+'#top',origin+'/assets/'+hidden,origin+':443/workspace/'+hidden+'?read=1']){
  await t.test(href,async()=>{
   const old=await historical(href);
   assert.deepEqual(await found('历史链接名称'),[0,0]);
   assert.deepEqual(await found('历史来源'),[1,1]);
   assert.deepEqual(await found('独立文段'),[1,1]);
   assert.deepEqual(await found('历史来源 外站资料'),[1,1]);
   assert.deepEqual((await db.query('SELECT content FROM asset_revisions WHERE asset_id=$1',[source])).rows[0].content,old);
  });
 }
 await historical(origin+':8443/workspace/'+hidden+'?read=1');
 assert.deepEqual(await found('历史链接名称'),[1,1]);
 await historical(external);
 assert.deepEqual(await found('历史链接名称'),[1,1]);
 assert.ok((await guest.get('/assets/'+source)).body.includes(external));
 assert.match((await guest.get('/assets/'+source+'/copy')).body,/历史链接名称/);
 const content=contentFrom('skill',{title:'历史来源',summary:'用途',topic:'office',bodyHtml:'<p>正常文段<a href="/assets/'+hidden+'">隐藏名称</a></p>'});
 await assetStore(db).update(a.id,source,1,content,'private',true);
 assert.deepEqual(await found('正常文段'),[1,1]);
});
test('literal reference URLs preserve CJK and ASCII punctuation but never disclose private identifiers',async t=>{
 const {owner:a,guest}=await fixture(t);
 const target=(await a.asset('内部名称',false)).id;
 const doc=await a.make(target,'内部笔记');
 const source=randomUUID();
 const body='请读 '+origin+'/assets/'+target+'。'+origin+'/workspace/'+target+'，谢谢。'+
  ' 再看 https://alias.test'+docURL(target,doc)+'?from=a#top；完毕！'+
  ' Read '+origin+'/assets/'+target+'. See '+origin+'/workspace/'+target+'?read=1, thanks!';
 const saved=await a.send('/workspace/new',{docId:source,action:'publish',type:'prompt',title:'示例 | Sample',topic:'office',summary:'用途',body});
 assert.equal(saved.statusCode,303);
 for(const path of ['/assets/'+source,'/assets/'+source+'/copy','/api/v1/assets/'+source]){
  const res=await guest.get(path);
  assert.equal(res.statusCode,200);
  assert.ok(!res.body.includes(target)&&!res.body.includes(doc),path);
  for(const text of ['。','，谢谢。','；完毕！','. See ',', thanks!'])assert.ok(res.body.includes(text),text);
 }
 for(const path of ['/discovery-data?q=','/api/v1/assets?q=']){
  assert.equal((await guest.get(path+target)).json().total,0);
  assert.equal((await guest.get(path+encodeURIComponent('谢谢'))).json().total,1);
 }
});
test('literal wiki examples in inline and fenced code do not create edges',async t=>{
 const {owner:a,db}=await fixture(t);
 const {id}=await a.asset('示例目标');
 const example='<p><code>[[示例目标]]</code></p><pre><code>[[示例目标]]</code></pre>';
 const n=await a.make(id,'代码示例','',{bodyHtml:example});
 const row=(await db.query('SELECT html,refs FROM asset_documents WHERE id=$1',[n])).rows[0];
 assert.equal(row.html,example);
 assert.deepEqual(row.refs,[]);
 assert.ok(!(await a.get('/workspace/'+id)).body.includes('← 正文引用'));
});
test('over-limit references preserve the uncommitted editor for preview and save',async t=>{
 const {owner:a,db}=await fixture(t);
 const {id}=await a.asset('当前目标');
 const source=randomUUID();
 const bodyHtml='<p>保留开头 '+('<a href="/assets/'+id+'">错误标签</a> ').repeat(51)+'保留结尾</p>';
 for(const action of ['preview','publish']){
  const r=await a.send('/workspace/new',{docId:source,type:'prompt',action,title:'超限未提交',topic:'office',summary:'用途',bodyHtml});
  assert.equal(r.statusCode,400);
  assert.ok(r.body.includes('50 个引用')&&r.body.includes('id="studio-edit"'),'show limit in editor');
  assert.ok(r.body.includes('保留开头')&&r.body.includes('保留结尾')&&!r.body.includes('错误标签'));
  assert.equal(r.body.split('/assets/'+id).length-1,51);
 }
 assert.equal((await assetStore(db).owned(a.id,source)).length,0);
});
test('body and parsed attachments follow live revision and per-file visibility',async t=>{
 const {owner:a,other:b,guest,db}=await fixture(t);
 const {id,attachments}=await a.asset('检索资产',true,[['public.txt','已校验关键词'],['mine.md','私密关键词','private']]);
 const fileRow=(await guest.get('/assets/'+id)).body;
 assert.ok(fileRow.includes(attachments[0].size+' B')&&!fileRow.includes('0.0 KiB'),'small files report their byte size');
 const find=(who,q)=>who.get('/discovery-data?q='+encodeURIComponent(q));
 const found=async q=>(await guest.get('/discovery-data?q='+encodeURIComponent(q))).json().total;
 assert.equal(await found('正文测试'),1);
 for(const f of attachments){
  assert.equal((await b.post(id,'index',{file:f.id})).statusCode,404);
  assert.equal((await a.post(id,'index',{file:f.id})).statusCode,303);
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
 assert.equal((await a.post(id,'index',{file:f.id})).headers.location,'/workspace/'+id+'?read=1&index=ready');
 assert.equal(await found(),1);
 await update(1,{...f,access:'private'});
 assert.equal(await found(),0);
 const q='/discovery-data?q='+encodeURIComponent('可检索附件内容');
 assert.equal((await b.get(q)).json().total,0);
 assert.equal((await a.get(q)).json().total,1);
 await update(2,undefined);
 assert.equal((await a.get(q)).json().total,0);
 assert.equal((await a.post(id,'index',{file:f.id})).statusCode,404);
});
test('inline labels follow stable IDs and disappear on revocation, including editor and snippets',async t=>{
 const {owner:a,other:b,db}=await fixture(t);
 const {id:root}=await a.asset('引用测试');
 const {id}=await b.asset('来自乙的名称');
 const doc=await a.make(root,'测试文档','',{body:'手记 [[来自乙的名称]]'});
 const rich=await a.make(root,'富文本文档','',{bodyHtml:'<p>手记 <a href="/assets/'+id+'">来自乙的名称</a></p>'});
 const store=assetStore(db);
 const row=(await store.owned(b.id,id))[0];
 await store.update(b.id,id,1,{...row.content,title:'调整后的名称'},'private',true);
 const copy=await a.asset('来自乙的名称');
 const read=d=>a.get(docURL(root,d));
 const saved=(await db.query('SELECT html,body FROM asset_documents WHERE id=$1',[doc])).rows[0];
 assert.match(saved.html,new RegExp(id));
 assert.doesNotMatch(saved.body,/来自乙的名称/);
 assert.equal((await a.post(root,'save',{document:doc,version:'1',title:'测试文档',bodyHtml:saved.html})).statusCode,303);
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
 assert.doesNotMatch((await a.get('/discovery-data?q='+encodeURIComponent('手记'))).body,/来自乙的名称|调整后的名称/);
});
test('a truncated backlink list never discards outgoing inline references on edit',async t=>{
 const {db,owner:a}=await fixture(t);
 const {id:root}=await a.asset('大量反链');
 const {id}=await a.asset('正文目标');
 const doc=await a.make(root,'编辑我','',{body:'[[正文目标]]'});
 await db.query(`INSERT INTO asset_documents(id,asset_id,title,refs)
   SELECT gen_random_uuid(),$1,'引用方'||i,ARRAY[$2::text] FROM generate_series(1,301) i`,[root,'d:'+doc]);
 const edit=async()=> (await a.get(docURL(root,doc)+'?edit=1')).body;
 assert.ok((await edit()).includes('/assets/'+id));
 const html=(await db.query('SELECT html FROM asset_documents WHERE id=$1',[doc])).rows[0].html;
 assert.equal((await a.post(root,'save',{document:doc,version:'1',title:'编辑我',bodyHtml:html})).statusCode,303);
 assert.ok((await edit()).includes('/assets/'+id));
});
test('manual outgoing links stay manageable beyond large incoming and outgoing lists',async t=>{
 const {db,owner:a,guest}=await fixture(t);
 const {id}=await a.asset('关系测试');
 const doc='ffffffff-ffff-4fff-bfff-ffffffffffff',src='d:'+doc;
 await db.query("INSERT INTO asset_documents(id,asset_id,title,shared) VALUES($1,$2,'关系文档',true)",[doc,id]);
 const incoming=await db.query(`INSERT INTO asset_documents(id,asset_id,title,refs)
  SELECT gen_random_uuid(),$1,'引用方'||i,ARRAY[$2::text] FROM generate_series(1,301) i RETURNING id`,[id,src]);
 const edge={document:doc,to:'a:'+id,kind:'calls'};
 const url=docURL(id,doc);
 assert.equal((await a.post(id,'link',edge)).statusCode,303);
 const panel=async(page=1)=>(await a.get(url+'?relationPage='+page)).body;
 assert.ok((await panel()).includes('解除'),'incoming links must not displace manual links');
 assert.equal((await a.post(id,'unlink',edge)).statusCode,303);
 assert.ok(!(await panel()).includes('解除'));
 await db.query(`INSERT INTO asset_links(owner_id,src,dst,kind)
  SELECT $1,$2,'d:'||id,'depends' FROM asset_documents WHERE asset_id=$3 AND id<>$4`,[a.id,src,id,doc]);
 const first=await panel(),next=await panel(2);
 assert.ok(first.includes('relationPage=2'));
 const targets=html=>Array.from(html.matchAll(/name="to" value="d:([a-f0-9-]+)"/g),m=>m[1]);
 assert.deepEqual([...targets(first),...targets(next)].sort(),incoming.rows.map(r=>r.id).sort());
 assert.equal((await a.post(id,'unlink',{document:doc,to:'d:'+targets(next)[0],kind:'depends'})).statusCode,303);
 assert.ok(!(await panel(2)).includes('解除'));
 const visitor=await guest.get(url+'?relationPage=2');
 assert.ok(!visitor.body.includes('解除')&&!visitor.body.includes(incoming.rows[0].id));
});
test('workspace uses multiple keywords across fields and long hydrated notes stay readable',async t=>{
 const {owner:a,db}=await fixture(t);
 const {id}=await a.asset('测评');
 assert.ok((await a.get('/workspace?q='+encodeURIComponent('测评 正文'))).body.includes('/workspace/'+id));
 const root=id;
 const markup='<p><strong>内容</strong></p>'.repeat(4250);
 const note=await a.make(root,'引用较多的笔记','',{bodyHtml:markup+('<a href="/assets/'+id+'">引用</a>').repeat(40)});
 const store=assetStore(db),row=(await store.owned(a.id,id))[0];
 await store.update(a.id,id,1,{...row.content,title:'&'.repeat(120)},'private',true);
 for(const suffix of ['','?edit=1']){
  const page=await a.get(docURL(root,note)+suffix);
  assert.equal(page.statusCode,200);
  assert.ok(page.body.includes((suffix?'&amp;amp;':'&amp;').repeat(120)));
 }
});
