import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {cleanUploads} from '../dist/assets/documents.js';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';

test('capture chat: private history, clarification, immutable versions, branching and import',async t=>{
 const {owner,other,app,db}=await session(t);
 const root='/workspace/chats',turn=root+'/turn';
 const key=process.env.ARK_API_KEY,orig=globalThis.fetch;
 t.after(()=>{globalThis.fetch=orig;if(key===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=key;});
 process.env.ARK_API_KEY='local-test';
 let answer={type:null,reply:'服务谁？'},calls=0,input;
 globalThis.fetch=async(_url,opts)=>{
  calls++;input=JSON.parse(JSON.parse(opts.body).input[1].content);
  return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify(answer)}]}]});
 };
 const {account,revision}=await choose(owner,true);
 const sendAI=async(chat,text,base)=>{
   const data={id:chat.id,seq:chat.seq,text,protocol:2,account,revision};
   const permit=await owner.post(root+'/permit',data);
   if(permit.statusCode!==200)return permit;
   return owner.post(turn,{...data,base,permit:permit.json().permit,requestId:randomUUID()});
 };
 const start=await sendAI({},'写一段门店巡检需求');
 assert.equal(start.statusCode,200);
 const a=start.json(),path=root+'/'+a.id+'?protocol=2';
 assert.equal(a.turns[0].reply,'服务谁？');
 assert.ok(!a.turns[0].card);
 const send=sendAI;
 answer={type:'agent',reply:'已创建',title:'巡检 | Check',goal:'巡店',bounds:'仅查看',url:'https://invented.test',visibility:'public'};
 const b=(await send(a,'写一段给店长')).json();
 assert.deepEqual(input,{note:'写一段给店长'});
 assert.deepEqual(b.turns[1].card.fields,{title:answer.title,goal:'巡店',bounds:'仅查看'});
 assert.equal((await send(a,'写一段祝福')).statusCode,409);
 answer={type:'agent',reply:'改了目标',goal:'补货'};
 const c=(await send(b,'写一段补货目标')).json();
 assert.equal(c.turns[2].card.fields.bounds,'仅查看');
 assert.equal(c.turns[1].card.fields.goal,'巡店');
 answer={type:'agent',reply:'修改人群',audience:'主管'};
 const d=(await send(c,'写一段主管介绍',1)).json();
 assert.equal(d.turns[3].card.fields.goal,'巡店');
 assert.equal(d.turns[3].card.version,3);
 assert.doesNotMatch(JSON.stringify(input),/补货/);
 assert.deepEqual((await owner.get(path)).json().turns,d.turns);
 assert.equal((await owner.get(root)).json()[0].id,a.id);
 assert.deepEqual((await other.get(root)).json(),[]);
 assert.equal((await other.get(path)).statusCode,404);
 assert.equal((await other.post(turn,{id:a.id,seq:d.seq,text:'改'})).statusCode,404);
 assert.equal((await owner.post(turn,{csrf:'bad',text:'改'})).statusCode,403);
 assert.equal((await app.inject(root)).statusCode,403);
 assert.equal((await owner.get('/workspace/new?resume='+a.id)).statusCode,404);
 assert.doesNotMatch((await owner.get('/workspace')).body,/巡检需求原文/);
 const load={sessionId:a.id,version:'1',visibility:'public',goal:'注入'};
 assert.equal((await other.post('/workspace/capture',load)).statusCode,404);
 const result=await owner.post('/workspace/capture',load);
 assert.equal(result.statusCode,200);
 assert.match(result.body,/新建资产 · Agent/);
 assert.match(result.body,/value="巡店"/);
 assert.doesNotMatch(result.body,/注入|巡检需求原文|补货|atlas-transfer|value="public" selected/);
 assert.equal((await db.query('SELECT id FROM assets')).rows.length,1);
 assert.equal(calls,4);
 assert.equal((await other.post(root+'/delete',{protocol:2,id:d.id,seq:d.seq})).statusCode,404);
 assert.equal((await owner.post(root+'/delete',{protocol:2,id:d.id,seq:b.seq})).statusCode,409);
 assert.equal((await owner.post(root+'/delete',{protocol:2,id:d.id,seq:d.seq})).statusCode,200);
 assert.equal((await owner.get(path)).statusCode,404);
 assert.equal((await owner.post('/workspace/capture',load)).statusCode,404);
});

async function session(t){
 const db=await openDb({dataDir:'memory://'}),origin='https://editor.test';
 const dir=await mkdtemp(join(tmpdir(),'ads-p2-')),app=createApp(db,{origin,attachmentDir:dir});
 t.after(async()=>{await app.close();await db.close();await rm(dir,{recursive:true});});
 async function register(name){
  const response=await app.inject({method:'POST',url:'/register',headers:{origin,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({user_code:'Test_'+name,email:name+'@example.test',nickname:name,password:'a'}).toString()});
  const cookie=response.headers['set-cookie'].split(';')[0];
  const get=url=>app.inject({url,headers:{cookie}});
  const csrf=(await get('/workspace/new')).body.match(/name="csrf" value="([^"]+)"/)[1];
  const post=(url,payload)=>app.inject({url,method:'POST',headers:{origin,cookie},payload:{csrf,...payload}});
  return {cookie,get,post,csrf,db};
 }
 const owner=await register('writer'),other=await register('reader');
 const data={type:'prompt',title:'旧标题 | Original',summary:'用途',body:'first body',topic:'office',visibility:'public',action:'save'};
 const url=(await owner.post('/workspace/new',data)).headers.location.split('?')[0],id=url.split('/').pop();
 return {db,dir,app,owner,other,origin,url,id,data:{...data,docId:id,version:'1',seq:'0'}};
}
test('recovery is scoped, versioned and never a publication',async t=>{
 const {db,owner,other,app,url,id,data}=await session(t);
 const draft={...data,title:'private snapshot'};
 const save='/workspace/snapshot';
 const saved=await owner.post(save,draft);
 assert.equal(saved.statusCode,200);
 const {seq}=saved.json();
 assert.equal((await other.post(save,draft)).statusCode,404);
 assert.equal((await owner.post(save,draft)).statusCode,409);
 assert.equal((await owner.post(save,{...draft,csrf:'bad'})).statusCode,403);
 assert.match((await owner.get(url+'?resume=1')).body,/private snapshot/);
 assert.doesNotMatch((await app.inject('/assets/'+id)).body,/private snapshot/);
 assert.equal((await db.query('select * from asset_revisions')).rows.length,1);
 assert.equal((await owner.post(url,{...draft,seq,title:'改动 | Updated'})).statusCode,303);
 assert.equal((await owner.post(save,{...draft,seq})).statusCode,409);
 assert.doesNotMatch((await owner.get(url)).body,/继续上次编辑/);
 assert.equal((await other.get(url+'/history')).statusCode,404);
 const history=await owner.get(url+'/history');
 assert.equal(history.statusCode,200);
 assert.match(history.body,/旧标题/);
 assert.match(history.body,/变更：名称/);
 const old=(await db.query('select id from asset_revisions order by created_at')).rows[0].id;
 assert.match((await owner.get(url+'?revision='+old)).body,/旧标题/);
 assert.match((await app.inject('/assets/'+id)).body,/Updated/);
 const newId=randomUUID(),pending={...draft,docId:newId,version:'0'};
 const created=await owner.post(save,pending);
 assert.equal(created.statusCode,200);
 assert.match((await owner.get('/workspace')).body,new RegExp(newId));
 assert.doesNotMatch((await other.get('/workspace')).body,new RegExp(newId));
 assert.equal((await owner.post('/workspace/discard',{docId:newId,seq:created.json().seq})).statusCode,200);
 assert.doesNotMatch((await owner.get('/workspace')).body,new RegExp(newId));
});
test('discard and recreation invalidate the old snapshot, save and discard tokens',async t=>{
 const {db,owner,data,url,id}=await session(t);
 const save='/workspace/snapshot',discard='/workspace/discard';
 await db.query('ALTER SEQUENCE document_drafts_seq_seq RESTART WITH 9007199254740992');
 const {seq}=(await owner.post(save,data)).json();
 assert.equal(typeof seq,'string');
 assert.equal((await owner.post(discard,{docId:id,seq})).statusCode,200);
 const replacement=await owner.post(save,{...data,title:'new snapshot'});
 assert.equal(replacement.statusCode,200);
 assert.equal((await owner.post(save,{...data,seq})).statusCode,409);
 assert.equal((await owner.post(url,{...data,seq})).statusCode,409);
 assert.equal((await owner.post(discard,{docId:id,seq})).statusCode,409);
 assert.match((await owner.get(url+'?resume=1')).body,/new snapshot/);
 const updated=await owner.post(save,{...data,seq:replacement.json().seq});
 assert.equal(updated.statusCode,200);
 assert.notEqual(updated.json().seq,replacement.json().seq);
 assert.equal((await owner.post(url,{...data,seq:updated.json().seq})).statusCode,303);
});
test('stale draft is private, copyable and discardable without overwriting the new version',async t=>{
 const {owner,other,data,url,id}=await session(t);
 const {seq}=(await owner.post('/workspace/snapshot',{...data,body:'copy this old text'})).json();
 assert.equal((await owner.post(url,{...data,action:'withdraw'})).statusCode,303);
 const stale=await owner.get(url+'?resume=1');
 assert.equal(stale.statusCode,200);
 assert.match(stale.body,/copy this old text/);
 assert.match(stale.body,/只读/);
 assert.match(stale.body,/复制正文/);
 assert.match(stale.body,/丢弃恢复稿/);
 assert.doesNotMatch(stale.body,/继续上次编辑|id="studio-edit"/);
 assert.equal((await other.get(url+'?resume=1')).statusCode,404);
 assert.equal((await owner.post(url,{...data,version:'2',seq})).statusCode,409);
 assert.equal((await owner.post('/workspace/discard',{docId:id,seq})).statusCode,200);
 assert.doesNotMatch((await owner.get(url)).body,/继续上次编辑/);
});
test('history does not load over a pending recovery draft',async t=>{
 const {db,owner,data,url}=await session(t);
 const old=(await db.query('select id from asset_revisions')).rows[0].id;
 await owner.post(url,{...data,title:'新版 | Revised'});
 await owner.post('/workspace/snapshot',{...data,version:'2',title:'uncommitted'});
 const revision=url+'?revision='+old;
 assert.equal((await owner.get(revision+'&resume=1')).statusCode,400);
 const blocked=await owner.get(revision);
 assert.equal(blocked.statusCode,409);
 assert.doesNotMatch(blocked.body,/id="studio-edit"/);
 assert.match((await owner.get(url+'?resume=1')).body,/uncommitted/);
});
test('all 50 new recovery drafts are accessible even with newer existing-asset drafts',async t=>{
 const {db,owner,data,id}=await session(t);
 const ids=(await db.query(`INSERT INTO document_drafts(owner_id,doc_id,kind,base_version,content,visibility)
 SELECT owner_id,gen_random_uuid(),type,0,'{}','draft' FROM assets CROSS JOIN generate_series(1,50) WHERE id=$1 RETURNING doc_id`,[id])).rows;
 assert.equal((await owner.post('/workspace/snapshot',data)).statusCode,200);
 const full=await owner.post('/workspace/snapshot',{...data,docId:randomUUID(),version:'0'});
 assert.equal(full.statusCode,422);
 assert.equal(full.json().error,'DRAFT_LIMIT');
 assert.equal((await owner.post('/workspace/snapshot',{...data,docId:ids[0].doc_id,version:'0'})).statusCode,409);
 const page=await owner.get('/workspace');
 for(const {doc_id} of ids)assert.ok(page.body.includes('new?resume='+doc_id));
 assert.ok(page.body.includes(id+'?resume=1'));
});
test('multiple staged attachments, inline images, privacy, revocation and old client',async t=>{
 const {app,owner,other,url,id,data,origin,db,dir}=await session(t);
 const upload=async name=>{
  const body=new FormData();
  for(const [k,v] of Object.entries({csrf:owner.csrf,type:data.type,topic:data.topic,docId:id,version:'1'}))body.append(k,v);
  body.append('attachment',new Blob([Buffer.from('89504e470d0a1a0a','hex')]),name);
  const req=new Request(origin,{method:'POST',body});
  const response=await app.inject({url:'/workspace/upload',method:'POST',headers:{origin,cookie:owner.cookie,'content-type':req.headers.get('content-type')},payload:Buffer.from(await req.arrayBuffer())});
  assert.equal(response.statusCode,200);assert.doesNotMatch(response.body,/objectKey|sha256/);return response.json();
 };
 const a=await upload('alpha.png'),b=await upload('beta.png'),c=await upload('private.png');
 const fileRefs=JSON.stringify([{id:a.id,access:'inherit'},{id:b.id,access:'inherit'},{id:c.id}]);
 const bodyHtml='<p>photo</p><img data-file="'+a.id+'" data-size="75"><img data-file="'+c.id+'"><img src="https://example.test/t.png">';
 assert.equal((await owner.post(url,{...data,fileRefs:JSON.stringify(Array(11).fill({id:a.id}))})).statusCode,400);
 assert.equal((await other.post('/workspace/new',{...data,docId:randomUUID(),version:'0',fileRefs})).statusCode,400);
 const preview=await owner.post(url,{...data,fileRefs,bodyHtml,action:'preview'});
 assert.match(preview.body,new RegExp('/workspace/media/'+id+'/'+a.id));
 assert.equal((await owner.post(url,{...data,fileRefs,bodyHtml})).statusCode,303);
 await db.query("update document_uploads set touched_at=now()-interval '3 days'");
 const retired=[];
 await cleanUploads(db,{remove:async f=>retired.push(f.id)});
 assert.deepEqual(retired,[]);
 const publicPage='/assets/'+id;
 const html=(await app.inject(publicPage)).body;
 assert.match(html,/alpha.png/);assert.match(html,/beta.png/);
 for(const entry of [publicPage,url+'?read=1',publicPage+'?from=%2Ffavorites']){
  const viewer=await other.get(entry);
  assert.equal(viewer.statusCode,200);
  assert.match(viewer.body,/alpha.png/);
  assert.doesNotMatch(viewer.body,new RegExp(c.id+'|private.png|class="doc-action doc-edit"'));
 }
 assert.match(html,new RegExp(a.id+'/image'));assert.doesNotMatch(html,new RegExp(c.id+'|private.png|example.test/t.png'));
 assert.equal((await app.inject(publicPage+'/files/'+a.id+'/image')).statusCode,200);
 assert.equal((await app.inject(publicPage+'/files/'+c.id+'/image')).statusCode,404);
 assert.equal((await owner.get(url+'/files/'+c.id)).statusCode,200);
 const api='/api/v1/assets/'+id;
 assert.equal((await app.inject(api)).json().files.length,1);
 assert.equal((await app.inject({url:api,headers:{'x-ads-files':'all'}})).json().files.length,2);
 const host=await app.listen({host:'127.0.0.1',port:0});
 const out=join(dir,'cli');
 await promisify(execFile)(process.execPath,[new URL('../../cli/aidatastory.mjs',import.meta.url).pathname,'export',id,'--url',host,'--out',out],{env:{ADS_NO_KEYCHAIN:'1'}});
 assert.deepEqual((await readdir(join(out,'files'))).sort(),[a.id+'-alpha.png',b.id+'-beta.png'].sort());
 assert.equal((await owner.post(url,{...data,version:'2',visibility:'private',fileRefs,bodyHtml})).statusCode,303);
 assert.equal((await app.inject(publicPage+'/files/'+a.id+'/image')).statusCode,404);
 const image=url+'/files/'+c.id+'/image';
 assert.ok((await owner.get(url+'?read=1')).body.includes(image));
 assert.equal((await owner.get(image)).statusCode,200);
 assert.equal((await other.get(image)).statusCode,404);
 assert.equal((await app.inject(image)).statusCode,404);
 assert.equal((await owner.post(url+'/delete',{version:'3'})).statusCode,303);
 assert.equal((await owner.get(image)).statusCode,404);
 await db.query("UPDATE users SET role='admin' WHERE email='reader@example.test'");
 assert.equal((await other.get(url+'?read=1')).statusCode,404);
 assert.equal((await other.get(image)).statusCode,404);
});
test('only one concurrent editor wins; unpublished upload cleanup preserves references',async t=>{
 const {db,owner,url,id,data}=await session(t);
 const results=await Promise.all(['a','b'].map(title=>owner.post('/workspace/snapshot',{...data,title})));
 assert.deepEqual(results.map(r=>r.statusCode).sort(),[200,409]);
 assert.equal((await owner.post(url,data)).statusCode,409);
 assert.equal((await owner.post(url,{...data,seq:results.find(r=>r.statusCode===200).json().seq})).statusCode,303);
 const abandoned=randomUUID();
 const pinned=randomUUID(),doc=randomUUID();
 await db.query("INSERT INTO document_drafts(owner_id,doc_id,kind,base_version,content,visibility) SELECT owner_id,$1,type,0,$2,'draft' FROM assets WHERE id=$3",[doc,JSON.stringify({attachment:{id:pinned}}),id]);
 await db.query("INSERT INTO document_uploads(id,owner_id,doc_id,kind,metadata,touched_at) SELECT $1,owner_id,$2,type,$3,now()-interval '3 days' FROM assets WHERE id=$4",[pinned,doc,JSON.stringify({id:pinned}),id]);
 await db.query("INSERT INTO document_uploads(id,owner_id,doc_id,kind,metadata,touched_at) SELECT $1,owner_id,id,type,$2,now()-interval '3 days' FROM assets WHERE id=$3",[abandoned,JSON.stringify({id:abandoned}),id]);
 const removed=[];

 await cleanUploads(db,{remove:async f=>removed.push(f.id)});
 assert.deepEqual(removed,[abandoned]);
});

test('assistant: explicit, owner-only, atomic draft confirmation and receipt replay',async t=>{
 const {owner,other,db}=await session(t);
 const root='/workspace/chats/',post=(op,data)=>owner.post(root+op,{protocol:2,requestId:randomUUID(),...data});
 const start=await post('turn',{text:'记成 Skill，闭店检查冷柜'});
 assert.equal(start.statusCode,200,start.body);
 const {id,seq,turns}=start.json(),proposalId=turns[0].proposalId;
 assert.equal(turns[0].card.type,'skill');
 const input={protocol:2,id,seq,proposalId,requestId:randomUUID(),confirmed:true};
 assert.equal((await other.post(root+'save-draft',input)).statusCode,404);
 assert.equal((await post('save-draft',{...input,confirmed:false})).statusCode,400);
 const save=await post('save-draft',input);
 assert.equal(save.statusCode,201,save.body);
 const asset=save.json().asset_id;
 assert.ok(asset);
 assert.equal((await post('save-draft',input)).json().asset_id,asset);
 assert.equal((await post('save-draft',{...input,requestId:randomUUID()})).statusCode,409);
 assert.equal((await post('save-draft',{...input,seq:'99'})).statusCode,409);
 const url=root+'requests/'+input.requestId+'?protocol=2&op=save-draft';
 assert.equal((await owner.get(url)).json().asset_id,asset);
 assert.equal((await other.get(url)).statusCode,404);
 assert.equal((await owner.post(root+'delete',{protocol:2,id,seq:save.json().seq})).statusCode,200);
 assert.equal((await owner.get(url)).statusCode,404);
 assert.equal((await db.query('SELECT id FROM assets WHERE id=$1',[asset])).rows.length,1);
});
test('assistant: local link, clarification and cancelled previews',async t=>{
 const {owner}=await session(t),root='/workspace/chats/';
 const post=(op,data)=>owner.post(root+op,{protocol:2,...data});
 const turn=data=>post('turn',{...data,requestId:randomUUID()});
 const text='https://example.com/note';
 assert.equal((await post('permit',{text})).statusCode,403);
 const a=(await turn({text})).json();
 assert.ok(!a.turns[0].card);
 const b=(await turn({id:a.id,seq:a.seq,text:'提示词，会议总结'})).json();
 const {id,seq}=b,preview=b.turns.at(-1),proposalId=preview.proposalId;
 assert.equal(preview.card.fields.source,text);
 const cancelled=await post('cancel',{id,seq,proposalId});
 assert.equal(cancelled.statusCode,200);
 assert.equal((await post('save-draft',{id,seq:cancelled.json().seq,proposalId,confirmed:true,requestId:randomUUID()})).statusCode,410);
});

test('assistant: local five-type capture, no link fetch, expired previews are not consumed',async t=>{
 const {owner,db}=await session(t);
 const original=globalThis.fetch;
 let calls=0;
 globalThis.fetch=async()=>{calls++;throw Error('unexpected network');};
 t.after(()=>{globalThis.fetch=original;});
 const request=(op,data)=>owner.post('/workspace/chats/'+op,{protocol:2,requestId:randomUUID(),...data});
 for(const [name,type] of Object.entries({提示词:'prompt',技能:'skill',智能体:'agent',工具:'tool',AI应用:'ai_app'})){
   const response=await request('turn',{text:'记成'+name+'，核对会议行动项 https://example.org/a'});
   assert.equal(response.statusCode,200,response.body);
   const {id,seq,turns}=response.json();
   assert.equal(turns[0].card.type,type);
   await db.query("UPDATE document_drafts SET content=jsonb_set(content,'{turns,0,expires}','1') WHERE doc_id=$1",[id]);
   const stale=await request('save-draft',{id,seq,proposalId:turns[0].proposalId,confirmed:true});
   assert.equal(stale.statusCode,410,stale.body);
 }
 assert.equal(calls,0);
});
test('assistant: scoped title search, compare, explicit excerpt, revoked and versioned sources',async t=>{
 const {owner,other,db,id}=await session(t);
 const root='/workspace/chats/';
 const send=async(who,text,c={})=>{
   const r=await who.post(root+'turn',{id:c.id,seq:c.seq,text,protocol:2,requestId:randomUUID()});
   assert.equal(r.statusCode,200,r.body);return r.json();
 };
 const last=c=>c.turns.at(-1);
 const save=(who,c)=>who.post(root+'save-draft',{id:c.id,seq:c.seq,proposalId:last(c).proposalId,confirmed:true,protocol:2,requestId:randomUUID()});
 let chat=await send(other,'找旧标题');
 assert.equal(last(chat).results.length,0);
 chat=await send(other,'看公开库',chat);
 assert.equal(last(chat).results.length,1);
 assert.equal(last(chat).results[0].href,'/assets/'+id);
 assert.doesNotMatch(JSON.stringify(chat),/first body/);
 chat=await send(other,'用第一个另存',chat);
 assert.ok(!last(chat).card);
 for(const text of ['确认。','确认另存为我的草稿','请保存','保存草稿','。','好','取消','确定！']){
   const r=await other.post(root+'turn',{protocol:2,requestId:randomUUID(),id:chat.id,seq:chat.seq,text});
   assert.equal(r.statusCode,422,r.body);
 }
 chat=await send(other,'我的摘记是第3次巡检，整理之后用于产品交流',chat);
 assert.match(last(chat).card.fields.body,/整理之后/);
 assert.doesNotMatch(JSON.stringify(chat),/first body/);
 const own=await send(owner,'找旧标题');
 const copy=await send(owner,'用第一个另存',own);
 assert.equal(last(copy).card.fields.body,'first body');
 const snapshots=await db.query("SELECT content FROM document_drafts WHERE kind='capture_chat'");
 assert.doesNotMatch(JSON.stringify(snapshots.rows),/first body|Original|用途/);
 const select=(who,c)=>who.post(root+'turn',{protocol:2,requestId:randomUUID(),id:c.id,seq:c.seq,text:'用第一个另存'});
 await db.query('update assets set published_revision_id=null where id=$1',[id]);
 assert.equal((await save(other,chat)).statusCode,404);
 assert.equal((await select(other,chat)).statusCode,404);
 const history=(await other.get(root+chat.id+'?protocol=2')).json();
 assert.ok(!last(history).card);
 assert.doesNotMatch(JSON.stringify(history),/Original|用途/);
 assert.equal((await send(other,'找公开库旧标题')).turns[0].results.length,0);
 await db.query('update assets set published_revision_id=working_revision_id where id=$1',[id]);
 const created=await save(other,chat);
 assert.equal(created.statusCode,201,created.body);
 const content=(await db.query('select r.content from assets a join asset_revisions r on r.id=a.working_revision_id where a.id=$1',[created.json().asset_id])).rows[0].content;
 assert.match(content.body,/整理之后/);
 assert.ok(!content.tags&&!content.attachment);
 const changed=await owner.post('/workspace/'+id,{type:'prompt',title:'修订后标题 | Updated',summary:'更新',body:'new body',topic:'office',visibility:'public',action:'save',docId:id,version:'1',seq:'0'});
 assert.ok(changed.headers.location,changed.body.replace(/<[^>]+>/g,' ').replace(/\s+/g,' ').slice(0,500));
 assert.equal((await save(owner,copy)).statusCode,409);
 assert.equal((await select(owner,copy)).statusCode,409);

});
test('assistant: result numbering, five then ten, no implicit result beyond displayed set',async t=>{
 const {owner}=await session(t);
 let c={};
 async function send(text){
   const r=await owner.post('/workspace/chats/turn',{protocol:2,requestId:randomUUID(),id:c.id,seq:c.seq,text});
   assert.equal(r.statusCode,200,r.body);c=r.json();return c.turns.at(-1);
 }
 for(let n=0;n<12;n++){
   const saved=await owner.post('/workspace/new',{type:'skill',title:'巡检 '+n,summary:'用途'+n,body:'工作'+n,visibility:'draft',action:'save'});
   assert.ok(saved.headers.location,saved.body.slice(0,100));
 }
 assert.equal((await send('找找巡检。')).results.length,5);
 assert.match((await send('它')).reply,/具体编号/);
 assert.match((await send('只看 Skill，切到公开库。')).reply,/公开库 · Skill · 标题含「巡检」/);
 assert.equal((await send('看我的资产')).results.length,5);
 assert.match((await send('第六个')).reply,/已显示/);
 assert.equal((await send('展开更多')).results.length,10);
 assert.deepEqual((await send('比较①②')).results.map(x=>x.n),[1,2]);
 assert.deepEqual((await send('打开第六个')).results.map(x=>x.n),[6]);
 assert.deepEqual((await send('它讲什么')).results.map(x=>x.n),[6]);
 assert.equal((await send('用第二个另存，补充3点')).card.type,'skill');
 assert.ok(!(await send('取消来源')).card);
 assert.match((await send('从我的巡检 11另存，末尾加上交接签字。')).card.fields.body,/交接签字/);
 assert.equal((await send('找不存在的词')).results.length,0);
});

const consentPath='/workspace/chats/consent';
async function choose(client,enabled){
 const {account,revision}=(await client.get(consentPath)).json();
 const res=await client.post(consentPath,{protocol:2,scope:'account-ai',account,revision,enabled});
 assert.equal(res.statusCode,200,res.body);
 return res.json();
}
function assistant(client){
 let binding={};
 async function grant(c={},enabled=true){
   const {account,revision}=await choose(client,enabled);
   binding={account,revision};
   // Consent no longer creates a chat. Seed an empty fixture for sequence and race tests.
   const id=c.id??randomUUID();
   if(!c.id)await client.db.query(`INSERT INTO document_drafts(owner_id,doc_id,base_version,kind,content,visibility)
     VALUES($1,$2,-1,'capture_chat','{"turns":[],"protocol":2}','private')`,[account,id]);
   return (await client.get('/workspace/chats/'+id+'?protocol=2')).json();
 }
 const post=(op,c,data)=>client.post('/workspace/chats/'+op,{protocol:2,id:c.id,seq:c.seq,...(['turn','permit'].includes(op)?binding:{}),...data});
 const turn=(c,text,data={})=>post('turn',c,{action:'chat',text,requestId:randomUUID(),...data});
 const ok=async response=>{
   const r=await response;
   assert.equal(r.statusCode,200,r.body);
   return r.json();
 };
 return {turn,post,send:(c,text)=>ok(turn(c,text)),grant,
   save:(c,requestId=randomUUID())=>post('save-draft',c,{requestId,confirmed:true,proposalId:c.turns.at(-1).proposalId})};
}
function modelStub(t){
 const old=globalThis.fetch,key=process.env.ARK_API_KEY;
 t.after(()=>{globalThis.fetch=old;if(key===undefined)delete process.env.ARK_API_KEY;else process.env.ARK_API_KEY=key;});
 process.env.ARK_API_KEY='test-only';
 const calls=[],draft={intent:'create',title:'雨天活动 | Rainy Day',summary:'书店室内活动',body:'青禾书店雨天室内版：组织读者交换书签。',publish:true,tags:'not-allowed'};
 globalThis.fetch=async(url,options)=>{
   const {input}=JSON.parse(options.body);
   calls.push(input);
   const reply=input[0].content.includes('"intent"')?JSON.stringify(draft):'青禾书店雨天活动第'+calls.length+'轮';
   return Response.json({output:[{content:[{type:'output_text',text:reply}]}]});
 };
 return {calls,draft};
}
test('dialogue: explicit grant, bounded text only, local search, structured creation and revocation',async t=>{
 const {owner,other,db}=await session(t),{turn,send,grant,save}=assistant(owner),{calls,draft}=modelStub(t);
 const question='给一家叫青禾的书店想两个周末活动';
 assert.equal((await turn({},question)).json().error.code,'CONSENT_REQUIRED');
 let c=await grant();
 assert.deepEqual(c.turns,[]);
 assert.equal(c.modelEnabled,true);
 assert.equal((await assistant(other).turn(c,question)).statusCode,404);
 assert.equal((await turn(c,'密钥：不应发送')).statusCode,403);
 assert.equal(calls.length,0);
 for(const text of [question,'第二个改成雨天室内版','用店名写一句邀请']){
   c=await send(c,text);
   assert.ok(c.turns.at(-1).model&&!c.turns.at(-1).card);
 }
 assert.deepEqual(calls[2].map(m=>m.role),['system','user','assistant','user','assistant','user']);
 assert.equal(calls[2][1].content,question);
 for(const text of ['找 怎么写 Prompt？','找 “我的摘要改为保密”','站内查找 如果保存会怎样？','在我的记录中筛选“站内标记”']){
   c=await send(c,text);
   assert.ok(!c.turns.at(-1).model&&!c.turns.at(-1).card);
 }
 for(const text of ['找旧标题','展开','打开第一个','它讲什么','看公开库','把我的《旧标题》的摘要换成“闭店复核”']){
   c=await send(c,text);
 }
 assert.equal(calls.length,3);
 assert.deepEqual(c.turns.at(-1).card.fields,{summary:'闭店复核'});
 assert.deepEqual(c.turns.at(-1).card.before,{summary:'用途'});
 c=await send(c,'再帮我构思一句邀请');
 c=await send(c,'帮我把咱们聊的这套流程收进资产库，当作一个 Skill');
 assert.doesNotMatch(JSON.stringify(calls),/旧标题|闭店复核|first body|Original|站内标记|打开第一个|怎么写 Prompt|保密|如果保存/);
 const last=c.turns.at(-1);
 assert.equal(last.card.type,'skill');
 assert.deepEqual(last.card.fields,{title:draft.title,summary:draft.summary,body:draft.body});
 assert.equal((await db.query('SELECT id FROM assets')).rows.length,1);
 const saved=await save(c);
 assert.equal(saved.statusCode,201,saved.body);
 const a=(await db.query('SELECT a.*,r.content FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id WHERE a.id=$1',[saved.json().asset_id])).rows[0];
 assert.equal(a.working_status,'draft');
 assert.equal(a.published_revision_id,null);
 assert.equal(a.content.body,draft.body);
 const off=await grant(c,false);
 assert.equal(off.modelEnabled,false);
 assert.equal((await turn(c,'旧窗口重试')).json().error.code,'STALE_SEQ');
 assert.equal((await turn(off,'继续聊')).json().error.code,'CONSENT_DENIED');
 const query=await send(off,'找巡检');
 assert.equal(calls.length,5);
 c=await send(await grant(query),'现在店名是什么');
 assert.equal(calls.at(-1).length,2);
 assert.doesNotMatch(JSON.stringify(c),/"epoch"|"grant"/);
});
test('dialogue: consultation, negation, quotes and vague edits never authorize a card',async t=>{
 const {owner}=await session(t),{send,grant}=assistant(owner),{calls}=modelStub(t);
 let c=await grant();
 for(const text of ['怎么改这个 Prompt','怎么建一个 Skill？','帮我修改这段话','帮我把上段写短点','如果保存会怎样？','不要新建 Skill','把这个处理一下','“把我的《旧标题》摘要改成坏值”','假设把我的《旧标题》摘要改为示例']){
   c=await send(c,text);
   assert.ok(!c.turns.at(-1).card,text);
 }
 assert.equal(calls.length,6);
 const now=Date.now();
 t.mock.method(Date,'now',()=>now+61000);
 c=await send(c,'刚才那套方案不错，帮我存下来');
 assert.ok(!c.turns.at(-1).card);
 c=await send(c,'Skill');
 assert.equal(c.turns.at(-1).card.type,'skill');
 assert.equal(calls.at(-1).length,14);
 c=await send(c,'确认');
 assert.ok(!c.turns.at(-1).card);
});
test('dialogue: revocation during fetch rejects late output, provider errors never fall back to a draft',async t=>{
 const {owner}=await session(t),{grant,turn}=assistant(owner);
 modelStub(t);
 const c=await grant();
 const started=Promise.withResolvers(),finish=Promise.withResolvers();
 globalThis.fetch=()=>{started.resolve();return finish.promise;};
 const pending=turn(c,'问题');
 await started.promise;
 const off=await grant(c,false);
 finish.resolve(Response.json({output:[{content:[{type:'output_text',text:'迟到'}]}]}));
 assert.equal((await pending).statusCode,409);
 assert.deepEqual((await owner.get('/workspace/chats/'+c.id+'?protocol=2')).json().turns,[]);
 const again=await grant(off);
 globalThis.fetch=async()=>Response.json({},{status:429});
 assert.equal((await turn(again,'再问')).statusCode,429);
 globalThis.fetch=async()=>{throw Error();};
 assert.equal((await turn(again,'再问')).statusCode,502);
 delete process.env.ARK_API_KEY;
 assert.equal((await turn(again,'再问')).statusCode,503);
});
test('dialogue: update requires exact owner, unchanged working revision, no editor draft and explicit confirmation',async t=>{
 const {owner,other,id,data,db}=await session(t),{send,save,post}=assistant(owner);
 const edit='把我的《旧标题》摘要改为闭店前复核';
 assert.ok(!(await assistant(other).send({},edit)).turns.at(-1).card);
 const c=await send({},edit),card=c.turns.at(-1).card;
 assert.equal(card.target.id,id);
 assert.equal(card.target.version,1);
 assert.equal(card.action,'update');
 assert.equal((await post('save-draft',c,{requestId:randomUUID(),proposalId:c.turns.at(-1).proposalId,confirmed:true,publish:true})).statusCode,400);
 const adjusted=await send(c,'摘要改为晚班复核');
 assert.equal(adjusted.turns.at(-1).card.target.id,id);
 assert.equal((await save({...c,seq:adjusted.seq})).statusCode,410);
 assert.equal((await owner.post('/workspace/snapshot',{...data,title:'编辑中'})).statusCode,200);
 assert.equal((await save(adjusted)).statusCode,409);
 await db.query('DELETE FROM document_drafts WHERE doc_id=$1',[id]);
 await db.query('UPDATE assets SET version=version+1 WHERE id=$1',[id]);
 assert.equal((await save(adjusted)).statusCode,409);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[id]);
 assert.equal((await save(adjusted)).statusCode,404);
 assert.equal((await db.query('SELECT id FROM asset_revisions')).rows.length,1);
});
test('dialogue: ambiguous titles need a displayed number, unchanged attachments and references survive a summary edit',async t=>{
 const {owner,other,db,id}=await session(t),{send,save}=assistant(owner);
 const {assetStore}=await import('../dist/assets/store.js');
 const a=(await db.query('SELECT owner_id,working_revision_id FROM assets WHERE id=$1',[id])).rows[0];
 const store=assetStore(db);
 const [existing]=await store.owned(a.owner_id,id);
 const content={...existing.content,title:'旧标题 | Another',body:'第二条不同内容',summary:'其他用途'};
 await store.create(a.owner_id,'prompt',content,'draft',false);
 let c=await send({},'改一下旧标题');
 assert.equal(c.turns.at(-1).results.length,2);
 assert.ok(!c.turns.at(-1).card);
 const n=c.turns.at(-1).results.find(row=>row.href==='/workspace/'+id).n;
 const attachment={id:randomUUID(),name:'测试附件.pdf',size:23,access:'private'};
 const extras={attachment,bodyHtml:'<p>first body</p>',refs:['asset:'+randomUUID()]};
 await db.query('UPDATE asset_revisions SET content=content || $1::jsonb WHERE id=$2',[JSON.stringify(extras),a.working_revision_id]);
 c=await send(c,'打开第'+n+'个');
 assert.ok(!c.turns.at(-1).card);
 const invalid=await send(c,'把第九个摘要改为不应生效');
 assert.ok(!invalid.turns.at(-1).card);
 c=await send(invalid,'摘要改为核对旧记录');
 assert.equal(c.turns.at(-1).card.target.id,id);
 assert.doesNotMatch(JSON.stringify(c),/测试附件|first body/);
 const result=await save(c);
 assert.equal(result.statusCode,201,result.body);
 assert.equal(result.json().turns.at(-1).saved,id);
 assert.deepEqual((await store.owned(a.owner_id,id))[0].content,{...existing.content,...extras,summary:'核对旧记录'});
 const copy=assistant(other);
 let q=await copy.send({},'看公开库');
 q=await copy.send(q,'用第一个另存');
 assert.ok(!q.turns.at(-1).card);
 q=await copy.send(q,'我的摘记：周末回顾');
 assert.match(q.turns.at(-1).card.fields.body,/周末回顾/);
 assert.doesNotMatch(JSON.stringify(q),/测试附件|first body/);
});
test('dialogue: local search aliases and conditional excerpts never enter current or future Ark input',async t=>{
 const {owner,other,db}=await session(t),{calls}=modelStub(t);
 const {grant,send}=assistant(other);
 let c=await grant();
 for(const text of ['查巡检标记','帮我查另一个标记','搜一下“如果下雨？”','我的查找标记','公开查标记','从我的本地标记另存','找公开库旧标题','用第一个另存']){
   c=await send(c,text);
   assert.equal(calls.length,0,text);
 }
 c=await send(c,'我的摘记：如果下雨则取消活动');
 assert.match(c.turns.at(-1).card.fields.body,/如果下雨则取消活动/);
 assert.equal(calls.length,0);
 c=await send(c,'怎么看雨天的客流');
 assert.equal(calls.length,1);
 assert.equal(calls[0].length,2);
 // Simulate a turn previously misclassified by a server without the text allowlist.
 await db.query(`UPDATE document_drafts SET content=jsonb_set(content #- '{turns,9,dialogueText}',
   '{turns,9,text}','"查历史误分类标记"') WHERE doc_id=$1`,[c.id]);
 c=await send(c,'怎么写邀请');
 assert.equal(calls[1].length,2);
 c=await grant(c,false);
 c=await grant(c);
 c=await send(c,'怎么选时间');
 assert.equal(calls[2].length,2);
 const mine=assistant(owner);
 let own=await mine.grant();
 own=await mine.send(own,'从我的旧标题另存');
 assert.equal(own.turns.at(-1).card.fields.body,'first body');
 await mine.send(own,'怎么写活动公告');
 assert.equal(calls.length,4);
 assert.doesNotMatch(JSON.stringify(calls),/标记|下雨|取消活动|旧标题|first body|另存|摘记/);
});

test('history restore: scoped reads, immutable publication, draft conflict and concurrent confirmations',async t=>{
 const {owner,other,db,id,url,data}=await session(t);
 const query=async()=> (await db.query('SELECT * FROM assets WHERE id=$1',[id])).rows[0];
 const first=await query(),revision=first.working_revision_id;
 const second=await owner.post(url,{...data,title:'新版 | Second',body:'新正文',summary:'后续',action:'save-draft'});
 assert.equal(second.statusCode,303);
 const before=await query();
 const history=url+'/history',path=history+'/restore',form={version:String(before.version),revision,confirm:'1'};
 const view=await owner.get(history+'?revision='+revision);
 assert.equal(view.statusCode,200);
 assert.match(view.body,/恢复为新工作版/);
 assert.match(view.body,/新正文/);
 assert.equal((await other.get(history)).statusCode,404);
 assert.equal((await other.post(path,form)).statusCode,404);
 assert.equal((await owner.post(path,{...form,csrf:'bad'})).statusCode,403);
 for(const extra of [{confirm:'0'},{publish:true},{content:'injected'}])assert.equal((await owner.post(path,{...form,...extra})).statusCode,400);
 assert.equal((await owner.post(path,{...form,revision:randomUUID()})).statusCode,404);
 const snapshot=await owner.post('/workspace/snapshot',{...data,version:form.version,title:'编辑中'});
 assert.equal(snapshot.statusCode,200);
 assert.equal((await owner.post(path,form)).statusCode,409);
 assert.deepEqual(await query(),before);
 assert.match((await owner.get(history)).body,/查看恢复稿/);
 await db.query('DELETE FROM document_drafts WHERE doc_id=$1',[id]);
 const replies=await Promise.all([owner.post(path,form),owner.post(path,form)]);
 assert.deepEqual(replies.map(r=>r.statusCode).sort(),[303,409]);
 const after=await query();
 assert.equal(after.version,before.version+1);
 assert.equal(after.published_revision_id,first.published_revision_id);
 assert.equal(after.working_status,before.working_status);
 assert.notEqual(after.working_revision_id,revision);
 assert.equal((await db.query('SELECT id FROM asset_revisions WHERE asset_id=$1',[id])).rows.length,3);
});

test('assistant goals: natural scoped search, comparison, explicit copies and separate tasks',async t=>{
 const {owner,other,db,id,app,origin}=await session(t);
 const {assetStore}=await import('../dist/assets/store.js');
 const {contentFrom}=await import('../dist/assets/model.js');
 const {calls}=modelStub(t),store=assetStore(db);
 const actor=(await db.query('SELECT owner_id FROM assets WHERE id=$1',[id])).rows[0].owner_id;
 const add=(title,body)=>store.create(actor,'skill',contentFrom('skill',{title,body,summary:'摘要'+body,topic:'office'}),'private',true);
 const a=await add('视频复刻甲','分镜标记');
 const b=await add('视频复刻乙','转场标记');
 const bodies=new Map([[a,'分镜标记'],[b,'转场标记']]);
 const start='有做视频复刻的 Skill 吗？',compare='比较前两个',copy='把第二个整理成我的草稿';
 const last=c=>c.turns.at(-1);
 const me=assistant(owner);
 // Equal timestamps are possible. The proposal must follow the displayed
 // ordinal through comparison and clarification, regardless of insertion order.
 let c;
 for(const offset of [-1,1,0]){
   await db.query(`UPDATE asset_revisions SET created_at=timestamptz '2026-01-01 UTC'
     + CASE WHEN asset_id=$1 THEN $3::integer ELSE 0 END * interval '1 second'
     WHERE asset_id IN ($1,$2)`,[a,b,offset]);
   c=await me.send({},start);
   const shown=last(c).results;
   assert.deepEqual(shown.map(r=>r.n),[1,2]);
   const ids=shown.map(r=>r.href.split('/').pop());
   assert.deepEqual(ids,offset<0?[b,a]:offset>0?[a,b]:[a,b].sort().reverse());
   c=await me.send(c,compare);
   assert.deepEqual(last(c).results.map(r=>[r.n,r.href]),shown.map(r=>[r.n,r.href]));
   c=await me.send(c,'它更适合什么场景？');assert.match(last(c).reply,/编号/);
   c=await me.send(c,copy);assert.equal(last(c).card.action,'create');
   assert.equal(last(c).card.fields.body,bodies.get(ids[1]));
   t.diagnostic(`offset=${offset} second=${shown[1].title} proposal=${last(c).card.fields.body}`);
 }
 const reader=assistant(other);
 let q=await reader.send({},'公开库里有做视频复刻的 Skill 吗？');
 assert.equal(last(q).results.length,2);
 q=await reader.send(q,compare);
 q=await reader.send(q,copy);
 assert.ok(!last(q).card);assert.match(last(q).reply,/摘记/);
 q=await reader.send(q,'我的摘记：自行验证原片');
 assert.match(last(q).card.fields.body,/自行验证原片/);
 assert.equal(calls.length,0);
 q=await reader.grant(q);
 q=await reader.send(q,'帮我把刚才的结果发给模型润色');
 assert.equal(calls.length,0);
 q=await reader.send(q,'写两句春天的问候语');
 assert.equal(calls.length,1);
 assert.doesNotMatch(JSON.stringify(calls),/标记|视频复刻|原片|摘要/);
 q=await reader.send(q,'show public skills about 视频复刻');
 assert.equal(last(q).results.length,2);
 q=await reader.send(q,'compare the first and second');
 assert.deepEqual(last(q).results.map(r=>r.n),[1,2]);
 q=await reader.send(q,'另起一件事，新建一个 Prompt，标题是晨会，正文是列出要讨论的事项');
 assert.equal(last(q).card?.fields.title,'晨会');
 assert.equal(last(q).card?.fields.body,'列出要讨论的事项');
 const guest=(text,context)=>app.inject({method:'POST',url:'/workspace/chats/guest',headers:{origin},payload:{text,context}});
 const g=(await guest(start)).json();
 assert.equal(g.results.length,2);
 const compared=(await guest(compare,g.context)).json();
 assert.equal(compared.results.length,2);
 assert.match(compared.reply,/摘要单独提到/);
 c=await me.send(c,compare);
 assert.match(last(c).reply,/比较结果/);
 assert.doesNotMatch(JSON.stringify((await db.query("SELECT content FROM document_drafts WHERE kind='capture_chat'")).rows),/摘要单独提到/);
 assert.equal((await guest(copy,g.context)).json().loginRequired,true);
 assert.equal((await guest('找我的视频复刻')).json().loginRequired,true);
 assert.equal((await guest('第一个',g.context+'x')).statusCode,400);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[g.results[0].href.split('/').pop()]);
 const partial=(await guest('第二条呢',g.context)).json();
 assert.equal(partial.invalidated,true);
 assert.equal(partial.context,undefined);
 assert.doesNotMatch(JSON.stringify(partial),new RegExp(g.results[0].title));
 const fresh=(await guest('找公开库视频复刻',g.context)).json();
 assert.ok(fresh.invalidated&&fresh.context&&fresh.results.length===1);
 assert.equal((await guest('写一首诗',g.context)).json().invalidated,true);
 await db.query('UPDATE assets SET hidden_at=now() WHERE owner_id=$1',[actor]);
 const hidden=(await guest(compare,g.context)).json();
 assert.ok(hidden.results.every(r=>r.unavailable));
 assert.equal(hidden.invalidated,true);
 assert.equal(hidden.context,undefined);
 assert.doesNotMatch(hidden.reply,/标记/);
 const unavailable=(await guest('打开第一个',g.context)).json();
 assert.match(unavailable.reply,/重新查询/);
 assert.doesNotMatch(unavailable.reply,/另存/);
 await db.query('UPDATE assets SET hidden_at=null,deleted_at=now(),published_revision_id=null,published_topic_id=null,version=version+1 WHERE owner_id=$1',[actor]);
 const stale=last(await me.send(c,'第一条呢'));
 assert.ok(stale.results[0].unavailable);
 assert.match(stale.reply,/重新查询/);
 assert.doesNotMatch(stale.reply,/另存|标记/);
 assert.equal(calls.length,1);
});

test('assistant discards responses after session invalidation and revokes pending permits',async t=>{
 const {owner,db,id}=await session(t),{grant,turn,post}=assistant(owner);
 modelStub(t);
 let c=await grant();
 const text='为图书馆活动写一条邀请';
 const permit=(await post('permit',c,{text})).json().permit;
 assert.ok(permit);
 assert.equal((await owner.get('/workspace/chats')).json().find(row=>row.id===c.id).modelEnabled,true);
 c=await grant(c,false);
 assert.equal((await post('turn',c,{requestId:randomUUID(),text,permit})).statusCode,403);
 c=await grant(c);
 const started=Promise.withResolvers(),finish=Promise.withResolvers();
 globalThis.fetch=()=>{started.resolve();return finish.promise;};
 const pending=turn(c,text);
 await started.promise;
 await db.query('DELETE FROM sessions WHERE user_id=(SELECT owner_id FROM assets WHERE id=$1)',[id]);
 finish.resolve(Response.json({output:[{content:[{type:'output_text',text:'迟到回复'}]}]}));
 assert.equal((await pending).statusCode,403);
 const content=(await db.query("SELECT content FROM document_drafts WHERE doc_id=$1",[c.id])).rows[0].content;
 assert.deepEqual(content.turns,[]);
});

test('local ownership, pagination, incomplete operations and refusal never reach current or subsequent model input',async t=>{
 const {owner,db,id}=await session(t),me=assistant(owner),{calls}=modelStub(t);
 const {assetStore}=await import('../dist/assets/store.js');
 const {contentFrom}=await import('../dist/assets/model.js');
 const store=assetStore(db),actor=(await db.query('SELECT owner_id FROM assets WHERE id=$1',[id])).rows[0].owner_id;
 for(let i=1;i<=7;i++)await store.create(actor,'prompt',contentFrom('prompt',{title:'木雕图册'+i,summary:'示例'+i,body:'雕刻',topic:'office'}),'private',false);
 const last=c=>c.turns.at(-1);
 for(const input of ['我那套木雕图册还留着吗','站里公开的篆刻范本有啥','把那份的名字换一下','将上一项改成精简版','先别保存这份木雕图册','把我的木雕图册交给外部模型总结','往后翻一页','帮我找一下','那个再更新下','把那个调整一下','把第七个改成旧版','把木雕图册改个名','为木雕图册改名','想存些资料','我想存一段文字','把别人公开的木雕图册改名叫手工笔记','向下翻动结果','我收藏过的木雕图册有么','就那个呀']){
  const r=last(await me.send(await me.grant(),input));
  assert.ok(!r.model&&!r.card,input);
  if(input.startsWith('我那'))assert.equal(r.results.length,5);
 }
 let c=await me.grant();
 for(const [input,count] of [['我早先存的木雕图册翻出来吧',5],['我写过哪些木雕的提示词',5],['帮我找找我的木雕图册资料',5],['给我列下木雕相关的提示词',5],['把我之前存的木雕图册拿出来',5],['找一下我自己的木雕图册1',1],['再看看我的木雕图册2',1],['搜搜我自己的木雕图册1',1],['我之前做过木雕图册的东西，帮我翻翻看',5]]){
  c=await me.send(c,input);assert.equal(last(c).results?.length,count,input);
 }
 c=await me.send(c,'找木雕图册');
 for(const [text,ns] of [['把1号和2号对照看看',[1,2]],['最前面两份有啥不一样',[1,2]],['头两份放在一起分析下',[1,2]],['末尾那份呢',[5]],['前面两个差在哪',[1,2]],['看下排在最前的那一篇',[1]],['往后翻一页',[1,2,3,4,5,6,7]]]){
  c=await me.send(c,text);assert.deepEqual(last(c).results?.map(r=>r.n),ns,text);
 }
 c=await me.send(c,'更新我的木雕图册1，名称改为刻刀');
 assert.match(last(c).card.fields.title,/刻刀/);
 c=await me.send(c,'帮我把我那个木雕图册2摘要改成古法');
 assert.equal(last(c).card.fields.summary,'古法');
 c=await me.send(c,'将我名下的木雕图册1摘要换成刻刀选型');
 assert.equal(last(c).card.fields.summary,'刻刀选型');
 assert.equal(calls.length,0);
 c=await me.send(c,'聊聊音乐的发展史');
 assert.equal(calls.length,1);assert.equal(calls[0].length,2);
});


test('terminology, writing advice and draft requests stay distinct from search',async t=>{
 const {owner}=await session(t),me=assistant(owner),{calls}=modelStub(t);
 let c=await me.grant();
 for(const text of ['啥叫提示词优化','什么是提示词设计','要是把标题改成周报，会不会更明白？']){
  c=await me.send(c,text);
  const turn=c.turns.at(-1);
  assert.ok(turn.model&&!turn.card&&!turn.results,text);
 }
 for(const text of ['帮我建个新资产吧','新建一个 Skill 草稿','create a new asset']){
  c=await me.send(c,text);
  assert.ok(!c.turns.at(-1).card&&!c.turns.at(-1).model,text);
  assert.equal(calls.length,3);
 }
 const draft=await me.send(c,'给我建个Agent，叫红茶老师，带我泡茶');
 assert.equal(draft.turns.at(-1).card?.type,'agent');
 assert.doesNotMatch(JSON.stringify(calls),/建个新资产|新建一个 Skill 草稿|create a new asset/);
 assert.equal(calls.length,4);
});

test('text confirmation retains only the latest preview and cannot revive superseded, consumed or cancelled cards',async t=>{
 const {owner,db}=await session(t),me=assistant(owner);
 const count=async()=>Number((await db.query('SELECT count(*) FROM assets')).rows[0].count);
 const before=await count();
 let c=await me.send({},'新建一个 Skill，标题是月例会，正文是先收集问题再讨论');
 const first=c.turns.at(-1).proposalId;
 c=await me.send(c,'摘要改为月度议题准备');
 const {proposalId,expires}=c.turns.at(-1);
 assert.ok(first&&proposalId&&first!==proposalId);
 c=await me.send(c,'确认');
 assert.equal(await count(),before);
 assert.ok(c.turns[0].cancelled);
 assert.equal(c.turns[1].proposalId,proposalId);
 assert.equal(c.turns[1].expires,expires);
 assert.ok(!c.turns[1].cancelled&&!c.turns[2].card);
 const save=(chat,id,requestId=randomUUID())=>me.post('save-draft',chat,{requestId,proposalId:id,confirmed:true});
 assert.equal((await save(c,first)).statusCode,410);
 const key=randomUUID(),saved=await save(c,proposalId,key);
 assert.equal(saved.statusCode,201,saved.body);
 assert.equal((await save(c,proposalId,key)).json().asset_id,saved.json().asset_id);
 assert.equal((await save(saved.json(),proposalId)).statusCode,409);
 const asset=(await db.query('SELECT a.working_status,a.published_revision_id,r.content FROM assets a JOIN asset_revisions r ON a.working_revision_id=r.id WHERE a.id=$1',[saved.json().asset_id])).rows[0];
 assert.equal(asset.working_status,'draft');
 assert.equal(asset.published_revision_id,null);
 assert.equal(asset.content.summary,'月度议题准备');
 let other=await me.send({},'新建一个 Prompt，标题是答疑，正文是提炼问题');
 const cancelled=other.turns.at(-1).proposalId;
 other=(await me.post('cancel',other,{proposalId:cancelled})).json();
 other=await me.send(other,'确认');
 assert.ok(other.turns[0].cancelled);
 assert.equal((await save(other,cancelled)).statusCode,410);
 assert.equal(await count(),before+1);
});

test('account consent isolates legacy grants, permits, concurrent settings, logins and conversation epochs',async t=>{
 const {db,owner,other,app,origin}=await session(t),{calls}=modelStub(t);
 const read=async client=>(await client.get(consentPath)).json();
 const key='00000000-0000-0000-0000-000000000000';
 await db.query(`INSERT INTO assistant_requests(owner_id,op,request_id,chat_id,digest,result,expires_at)
   VALUES($1,'consent',$2,$2,'prior-chat','{"allowed":true}','infinity')`,[(await read(owner)).account,key]);
 assert.equal((await read(owner)).state,'unset');
 const {account,revision}=await read(owner);
 assert.equal((await owner.post(consentPath,{protocol:2,scope:'account',account,revision,enabled:true})).statusCode,400);
 const old=randomUUID(),permit=randomUUID(),text='给小书店写一段问候语';
 const legacy={grant:randomUUID(),protocol:2,turns:[]};
 await db.query(`INSERT INTO document_drafts(owner_id,doc_id,base_version,kind,content,visibility)
   VALUES($1,$2,-1,'capture_chat',$3,'private')`,[account,old,JSON.stringify(legacy)]);
 await db.query(`INSERT INTO assistant_requests(owner_id,op,request_id,chat_id,digest,expires_at)
   VALUES($1,'consent',$2,$3,'legacy',now()+interval '1 hour')`,[account,permit,old]);
 const me=assistant(owner),c=(await owner.get('/workspace/chats/'+old+'?protocol=2')).json();
 assert.equal(c.modelEnabled,false);
 assert.equal((await me.turn(c,text)).json().error.code,'CONSENT_REQUIRED');
 assert.equal((await me.post('consent',c,{enabled:true})).statusCode,400);
 assert.equal((await me.post('turn',c,{text,permit,requestId:randomUUID()})).statusCode,403);
 assert.equal((await me.send({},'找公开库旧标题')).turns.length,1);
 assert.equal((await read(owner)).state,'unset');
 const input={account,revision,protocol:2,scope:'account-ai',enabled:false};
 assert.equal((await other.post(consentPath,input)).statusCode,403);
 assert.equal((await owner.post(consentPath,{...input,csrf:'wrong'})).statusCode,403);
 const pair=await Promise.all([owner.post(consentPath,input),owner.post(consentPath,input)]);
 assert.deepEqual(pair.map(r=>r.statusCode).sort(),[200,409]);
 assert.equal((await read(other)).state,'unset');
 assert.equal((await read(owner)).state,'denied');
 assert.equal((await db.query("SELECT content ? 'grant' AS old FROM document_drafts WHERE doc_id=$1",[old])).rows[0].old,false);
 assert.equal((await db.query("SELECT 1 FROM assistant_requests WHERE request_id=$1",[permit])).rows.length,0);
 assert.equal((await me.turn({},text)).json().error.code,'CONSENT_DENIED');
 assert.equal(calls.length,0);
 async function login(client){
   assert.equal((await client.post('/logout',{})).statusCode,303);
   const res=await app.inject({url:'/login',method:'POST',headers:{origin,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams({email:'writer@example.test',password:'a'}).toString()});
   const cookie=res.headers['set-cookie'].split(';')[0];
   const get=url=>app.inject({url,headers:{cookie}});
   const csrf=(await get('/workspace/new')).body.match(/name="csrf" value="([^"]+)"/)[1];
   return {get,post:(url,payload)=>app.inject({url,method:'POST',headers:{origin,cookie},payload:{csrf,...payload}})};
 }
 const second=await login(owner);
 assert.equal((await read(second)).state,'denied');
 const allowed=await choose(second,true),third=await login(second);
 assert.deepEqual(await read(third),allowed);
 const api=assistant(third),binding={account,revision:allowed.revision};
 const first=(await api.turn({},text,binding)).json();
 assert.ok(first.turns[0].model);
 assert.equal((await api.turn({},'你好',binding)).statusCode,200);
 assert.equal(calls[1].length,2);
 assert.equal((await api.turn({},'你好')).statusCode,409);
 await choose(third,false);
 const next=await choose(third,true);
 assert.equal((await api.turn(first,text,binding)).statusCode,409);
 assert.equal((await api.turn(first,'继续聊',{account,revision:next.revision})).statusCode,200);
 assert.equal(calls.length,3);
 assert.equal(calls.at(-1).length,2);
 assert.equal((await db.query("SELECT 1 FROM document_drafts WHERE owner_id=$1 AND content ? 'grant'",[account])).rows.length,0);
});
