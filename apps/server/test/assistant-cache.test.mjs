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
  const bytes=await readFile(new URL('../../web/capture-chat.'+ext,import.meta.url));
  const path='/shell-chat.'+ext+'?v=';
  const url=path+fingerprint(bytes);
  assert.ok(launcher.body.includes(url),url);
  const current=await app.inject(url);
  assert.match(current.headers['cache-control'],/immutable/);
  assert.deepEqual(current.rawPayload,bytes);
  const stale=await app.inject(path+fingerprint('previous'));
  assert.doesNotMatch(stale.headers['cache-control']??'',/immutable/);
  assert.deepEqual(stale.rawPayload,bytes);
 }
});
