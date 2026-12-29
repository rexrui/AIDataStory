import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {csrfFor} from '../dist/identity/security.js';

test('native workspace saves a long proposal once, updates its card and protects concurrent edits',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://editor.test',app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const auth=identityStore(db),token=await auth.register('tester@example.test','tester','fixture','tester');
 const account=(await auth.actor(token)).id,headers={origin,cookie:'ads_session='+token};
 const post=(op,args={})=>app.inject({method:'POST',url:'/workspace/assistant/studio/'+op,headers,payload:{account,csrf:csrfFor(token),protocol:3,...args}});
 const {chatId,seq}=(await post('open')).json();
 const turn=await post('turn',{chatId,seq,requestId:randomUUID(),remote:false,text:'整理成 AI App',type:'ai_app',inputs:[{text:'巡检登记，复核日期和结论。'}]});
 const draft=JSON.parse(turn.body.trim().split('\n').at(-1));
 assert.equal(draft.draft?.type,'ai_app',turn.body);
 const key={chatId,seq:draft.seq,proposalId:draft.proposalId};
 const body='开头\n'+'检查。'.repeat(4000)+'\n结尾';
 const changed=(await post('edit',{...key,values:{body}})).json();
 assert.equal(changed.draft.values.body,body);
 assert.notEqual(changed.proposalId,key.proposalId);
 assert.equal((await post('save',{...key,requestId:randomUUID(),confirmed:true})).statusCode,409);
 for(const table of ['assets','asset_revisions','document_drafts','document_uploads','asset_events']){
  assert.equal((await db.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,0,table);
 }
 const csrf=csrfFor(token);
 const bridge=card=>app.inject({method:'POST',url:'/workspace/assistant/editor',headers,payload:{account,csrf,chatId,seq:card.seq,proposalId:card.proposalId}});
 assert.equal((await bridge(key)).statusCode,409);
 const {path}= (await bridge(changed)).json();
 const page=await app.inject({url:path,headers});
 assert.ok(page.body.includes(body));
 assert.equal((await app.inject({url:path,headers})).statusCode,409);
 const docId=page.body.match(/name="docId" value="([^"]+)"/)[1];
 const handoff=page.body.match(/name="handoff" value="([^"]+)"/)[1];
 assert.ok(!path.includes(handoff));
 const submit=action=>app.inject({url:'/workspace/assistant/editor/submit/new',method:'POST',headers,payload:{action,csrf,docId,handoff,seq:'studio:0',visibility:'draft',type:'ai_app',title:'巡检',body}});
 assert.equal((await submit('preview')).statusCode,200);
 assert.equal((await submit('')).statusCode,409);
 const saved=await submit('save');
 assert.equal(saved.statusCode,303,saved.body.slice(0,200));
 assert.equal((await submit('save')).statusCode,409);
 const state=(await post('state',{chatId,restore:true})).json();
 assert.equal(state.saved,true);
 assert.equal(state.target.id,docId);
 assert.equal(state.draft.values.body,body);
 assert.equal((await bridge(state)).json().path,'/workspace/'+docId);
 const updated=(await post('edit',{chatId,seq:state.seq,proposalId:state.proposalId,values:{title:'修订'}})).json();
 const existing=(await bridge(updated)).json().path;
 const markup=(await app.inject({url:existing,headers})).body;
 const ticket=markup.match(/name="handoff" value="([^"]+)"/)[1];
 const payload={handoff:ticket,csrf,type:'ai_app',seq:'studio:0',docId,version:1,title:'保留手改',action:'save'};
 const recover=await app.inject({url:'/workspace/snapshot',method:'POST',headers,payload:{
  csrf,type:'ai_app',seq:'0',docId,version:1,title:'另一页未提交的恢复稿'
 }});
 assert.equal(recover.statusCode,200);
 const verify=()=>app.inject({url:'/workspace/assistant/editor/check',method:'POST',headers,payload:{csrf,id:docId,handoff:ticket}});
 assert.equal((await verify()).statusCode,412);
 const recoveryConflict=await app.inject({url:'/workspace/assistant/editor/submit/'+docId,method:'POST',headers,payload});
 assert.equal(recoveryConflict.statusCode,409);
 assert.match(recoveryConflict.body,/<textarea readonly[^>]*>\s*保留手改<\/textarea>/);
 assert.doesNotMatch(recoveryConflict.body,/另一页未提交的恢复稿/);
 assert.equal((await assetStore(db).owned(account,docId))[0].version,1);
 assert.equal((await db.query('SELECT content FROM document_drafts WHERE doc_id=$1',[docId])).rows[0].content.title,'另一页未提交的恢复稿');
 assert.equal((await bridge(updated)).statusCode,409);
 await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[docId]);
 assert.equal((await verify()).statusCode,409);
 const hidden=await app.inject({url:'/workspace/assistant/editor/submit/'+docId,method:'POST',headers,payload});
 assert.doesNotMatch(hidden.body,/保留手改|另一页未提交的恢复稿/);
 await db.query('UPDATE assets SET hidden_at=NULL WHERE id=$1',[docId]);
 await db.query('DELETE FROM document_drafts WHERE doc_id=$1',[docId]);
 assert.ok(await assetStore(db).update(account,docId,1,contentFrom('ai_app',{title:'并发更新',body}),'draft',false));
 const conflict=await app.inject({url:'/workspace/assistant/editor/submit/'+docId,method:'POST',headers,payload});
 assert.equal(conflict.statusCode,409);
 assert.match(conflict.body,/保留手改/);
 assert.equal((await assetStore(db).owned(account,docId))[0].content.title,'并发更新');
 await post('close',{chatId});
 const revoked=await app.inject({url:'/workspace/assistant/editor/submit/'+docId,method:'POST',headers,payload});
 assert.equal(revoked.statusCode,409);
 assert.doesNotMatch(revoked.body,/保留手改/);
});

test('one-use workspace navigation is typed, isolated and rechecked before submission',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://workspace.test',app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const auth=identityStore(db),token=await auth.register('owner@example.test','owner','fixture','owner');
 const other=await auth.register('second@example.test','second','fixture','second');
 const account=(await auth.actor(token)).id,headers={origin,cookie:'ads_session='+token},csrf=csrfFor(token);
 const post=(op,payload={})=>app.inject({method:'POST',url:'/workspace/assistant/'+op,headers,payload:{account,csrf,protocol:3,...payload}});
 for(const [type,extra] of Object.entries({
  prompt:{},skill:{},tool:{permissions:'只读目录',dependencies:'演示系统',risks:'不修改',subtype:'cli'},
  agent:{goal:'核对清单',bounds:'不代签',workflow:'先核对再报送'},ai_app:{url:'https://example.test/visit',audience:'分店主管'}
 })){
  const {chatId,seq}=(await post('studio/open')).json();
  const turn=await post('studio/turn',{chatId,seq,type,text:'整理为 '+type,remote:false,requestId:randomUUID(),inputs:[{text:'巡检时记录日期与结论。'}]});
  const draft=JSON.parse(turn.body.trim().split('\n').at(-1));
  assert.equal(draft.draft?.type,type);
  const values={...extra,title:'巡检'+type,body:'  起点 '+type+'\n\n中间  双空格\n结尾  '};
  const card=(await post('studio/edit',{chatId,seq:draft.seq,proposalId:draft.proposalId,values})).json();
  const request={chatId,seq:card.seq,proposalId:card.proposalId};
  assert.equal((await post('editor',{...request,csrf:'invalid'})).statusCode,403);
  const {path}=(await post('editor',request)).json();
  assert.ok(path.startsWith('/workspace/new?type='+type+'&handoff='));
  const ordinary=await app.inject({url:'/workspace/new?type='+type,headers});
  assert.doesNotMatch(ordinary.body,/data-handoff|中间  双空格/);
  for(const url of [path+'&resume=1',path+'&revision=1',path.replace('/new?','/'+randomUUID()+'?')]){
   const denied=await app.inject({url,headers});
   assert.equal(denied.statusCode,409);
   assert.doesNotMatch(denied.body,/中间  双空格/);
  }
  assert.equal((await app.inject({url:path,headers:{origin,cookie:'ads_session='+other}})).statusCode,409);
  const page=await app.inject({url:path,headers});
  assert.equal(page.statusCode,200);
  assert.match(page.body,/id="studio-edit" autocomplete="off" data-handoff/);
  assert.match(page.body,/action="\/workspace\/assistant\/editor\/submit\/new"/);
  assert.match(page.body,/name="seq" value="studio:0"/);
  assert.match(page.body,/data-rich-source/);
  for(const value of Object.values(values))assert.ok(page.body.includes(value),type+' '+value);
  const docId=page.body.match(/name="docId" value="([^"]+)"/)[1];
  const handoff=page.body.match(/name="handoff" value="([^"]+)"/)[1];
  const form={...values,handoff,type,seq:'studio:0',docId,visibility:'draft',action:'save'};
  const submit=changes=>post('editor/submit/new',{...form,...changes});
  for(const changes of [{docId:randomUUID()},{type:'invalid'},{visibility:'public'},{action:' '},{action:'publish'},{action:'withdraw'}]){
   assert.equal((await submit(changes)).statusCode,changes.type?400:409);
  }
  assert.equal((await post('editor/check',{handoff})).statusCode,204);
  await post('studio/edit',{...request,values:{title:'已改'}});
  assert.equal((await submit({})).statusCode,409);
  assert.equal((await post('editor/check',{handoff})).statusCode,409);
 }
 for(const table of ['assets','asset_revisions','document_drafts','document_uploads']){
  assert.equal((await db.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,0);
 }
});

test('long or numerous sensitive fields save once and return only a safe working-copy link',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://projection.test',app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const auth=identityStore(db),token=await auth.register('author@example.test','author','fixture','author');
 const account=(await auth.actor(token)).id,csrf=csrfFor(token),headers={origin,cookie:'ads_session='+token};
 const post=(op,payload={})=>app.inject({method:'POST',url:'/workspace/assistant/'+op,headers,payload:{account,csrf,protocol:3,...payload}});
 for(const body of ['客户：'+'合成测试'.repeat(3200),Array.from({length:110},(_,i)=>'联系人：合成测试'+i).join('。')]){
  const {chatId,seq}=(await post('studio/open')).json();
  const turn=await post('studio/turn',{chatId,seq,requestId:randomUUID(),remote:false,text:'整理成 AI App',type:'ai_app',inputs:[{text:'登记检查结果。'}]});
  const draft=JSON.parse(turn.body.trim().split('\n').at(-1));
  const key=card=>({chatId,seq:card.seq,proposalId:card.proposalId});
  const opened=await post('editor',key(draft));
  const page=await app.inject({url:opened.json().path,headers});
  const docId=page.body.match(/name="docId" value="([^"]+)"/)[1];
  const handoff=page.body.match(/name="handoff" value="([^"]+)"/)[1];
  const save=()=>post('editor/submit/new',{action:'save',docId,handoff,seq:'studio:0',visibility:'draft',type:'ai_app',title:'长字段'+body.length,body});
  const result=await save();
  assert.equal(result.statusCode,303);
  assert.equal(result.headers.location,'/workspace/'+docId);
  assert.equal((await save()).statusCode,409);
  const state=(await post('studio/state',{chatId,restore:true})).json();
  assert.equal(state.saved,true);
  assert.equal(state.projectionLimited,true);
  assert.equal(state.target.id,docId);
  assert.doesNotMatch(JSON.stringify(state),/合成测试|长字段/);
  assert.match(state.draft.values.summary,/工作版/);
  assert.equal((await post('editor',key(state))).json().path,'/workspace/'+docId);
  assert.equal((await post('studio/save',{...key(state),confirmed:true,requestId:randomUUID()})).statusCode,409);
  assert.equal((await post('studio/edit',{...key(state),values:{body:'替换'}})).statusCode,409);
  const [saved]=await assetStore(db).owned(account,docId);
  assert.equal(saved.version,1);
  assert.equal(saved.content.body,body);
 }
});
