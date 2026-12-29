import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import Fastify from 'fastify';
import {registerShellResources,shellScript} from '../dist/identity/shell-resources.js';

test('assistant launcher embeds the content-addressed dialog script and stylesheet',async t=>{
 const app=Fastify();
 t.after(()=>app.close());
 registerShellResources(app);
 const fingerprint=bytes=>createHash('sha256').update(bytes).digest('hex').slice(0,20);
 const launcher=await app.inject(shellScript);
 assert.equal(shellScript,'/shell-theme.js?v='+fingerprint(launcher.rawPayload));
 for(const ext of ['mjs','css']){
  const original=await readFile(new URL('../../web/capture-chat.'+ext,import.meta.url));
  const path='/shell-chat.'+ext+'?v=';
  const url=path+launcher.body.split(path)[1].slice(0,20);
  const bytes=(await app.inject(url)).rawPayload;
  assert.equal(url,path+fingerprint(bytes));
  if(ext==='css')assert.deepEqual(bytes,original);
  else{
   assert.doesNotMatch(bytes.toString(),/(?:chat-material|material-policy)\.mjs/);
   const dialog=await import('data:text/javascript;base64,'+bytes.toString('base64'));
   assert.equal(typeof dialog.mountChat,'function');
   assert.match(bytes.toString(),/function materialIntent/);
   assert.match(bytes.toString(),/function mountTimeline/);
   const bridge=bytes.toString().match(/\/shell-workspace-bridge\.mjs\?v=[a-f0-9]{20}/)?.[0];
   assert.ok(bridge);
   const module=await app.inject(bridge);
   assert.equal(bridge,'/shell-workspace-bridge.mjs?v='+fingerprint(module.rawPayload));
   assert.deepEqual(module.rawPayload,await readFile(new URL('../../web/studio-editor.mjs',import.meta.url)));
  }
  assert.ok(launcher.body.includes(url),url);
  const current=await app.inject(url);
  assert.match(current.headers['cache-control'],/immutable/);
  assert.deepEqual(current.rawPayload,bytes);
  const stale=await app.inject(path+fingerprint('previous'));
  assert.doesNotMatch(stale.headers['cache-control']??'',/immutable/);
  assert.deepEqual(stale.rawPayload,bytes);
 }
});
