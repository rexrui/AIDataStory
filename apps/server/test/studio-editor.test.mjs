import test from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {csrfFor} from '../dist/identity/security.js';
import {editor,proposalForm} from '../dist/assets/views.js';
import {types,fields,contentFrom} from '../dist/assets/model.js';

test('temporary editor shares the real content controls without a working-copy write path',()=>{
 for(const type of Object.keys(types)){
  const available=[['office','Office <theme>']];
  const full=editor({type,available,content:contentFrom(type,{}),csrf:'fixture'});
  const temporary=proposalForm(type,available);
  const controls=markup=>[...markup.matchAll(/<(input|textarea|select) id="field-(\w+)"[^>]*>/g)].map(([tag,kind,name])=>{
   if(kind!=='select')assert.ok(tag.includes('maxlength="'+fields[name]+'"'));
   return [kind,name];
  });
  assert.deepEqual(controls(temporary),controls(full));
  assert.match(temporary,/id="field-body"/);
  assert.match(temporary,/Office &lt;theme&gt;/);
  assert.match(temporary,/method="dialog"/);
  assert.doesNotMatch(temporary,/action=|studio-edit|visibility|data-files|docId|csrf|type="file"|<script/);
 }
});

test('opening and applying a long proposal rotates confirmation without creating a document or revision',async t=>{
 const db=await openDb({dataDir:'memory://'}),origin='https://editor.test',app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 const auth=identityStore(db),token=await auth.register('tester@example.test','tester','fixture','tester');
 const account=(await auth.actor(token)).id,headers={origin,cookie:'ads_session='+token};
 const post=(op,args={})=>app.inject({method:'POST',url:'/workspace/assistant/studio/'+op,headers,payload:{account,csrf:csrfFor(token),protocol:3,...args}});
 const url='/workspace/assistant/editor/ai_app';
 assert.equal((await app.inject({url})).statusCode,403);
 assert.equal((await app.inject({url:'/workspace/assistant/editor/invalid',headers})).statusCode,404);
 const {chatId,seq}=(await post('open')).json();
 const turn=await post('turn',{chatId,seq,requestId:randomUUID(),remote:false,text:'整理成 AI App',type:'ai_app',inputs:[{text:'巡检登记，复核日期和结论。'}]});
 const draft=JSON.parse(turn.body.trim().split('\n').at(-1));
 assert.equal(draft.draft?.type,'ai_app',turn.body);
 const key={chatId,seq:draft.seq,proposalId:draft.proposalId};
 const template=await app.inject({url,headers});
 assert.equal(template.json().account,account);
 const {editorURL}=template.json();
 assert.match(editorURL,/^\/document-editor\.mjs\?v=[0-9a-f]{16}$/);
 const ordinary=await app.inject({url:'/workspace/new?type=ai_app',headers});
 assert.ok(ordinary.body.includes(editorURL));
 assert.match((await app.inject({url:editorURL,headers})).body,/mountAssetBody/);
 assert.match(template.headers['cache-control'],/no-store/);
 assert.doesNotMatch(template.json().html,/巡检登记/);
 const body='开头\n'+'检查。'.repeat(4000)+'\n结尾';
 const changed=(await post('edit',{...key,values:{body}})).json();
 assert.equal(changed.draft.values.body,body);
 assert.notEqual(changed.proposalId,key.proposalId);
 assert.equal((await post('save',{...key,requestId:randomUUID(),confirmed:true})).statusCode,409);
 for(const table of ['assets','asset_revisions','document_drafts','document_uploads','asset_events']){
  assert.equal((await db.query('SELECT count(*)::int AS n FROM '+table)).rows[0].n,0,table);
 }
});
