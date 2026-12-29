import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
import {page} from '../dist/identity/views.js';

const source=await readFile(new URL('../../web/app-theme.js',import.meta.url),'utf8');

test('shell declares light before any blocking resource, with no appearance menu',()=>{
 const html=page('Example','');
 assert.match(html,/data-theme="light".*name="color-scheme" content="only light".*name="theme-color" content="#f5f8fa"/);
 assert.ok(html.indexOf('name="color-scheme"')<html.indexOf('<link'));
 assert.doesNotMatch(html,/theme-switch|data-theme-choice|外观主题/);
});

test('shell bootstrap needs neither preferences nor storage and still restores safe return links',()=>{
 for(const from of ['/discover?view=list','/workspace','//example.invalid']){
  const back={href:'/workspace'},events={},saved=new Map();
  const document={documentElement:{dataset:Object.freeze({theme:'light'})},querySelector:()=>back,
   addEventListener:(name,callback)=>events[name]=callback};
  const location={pathname:'/workspace/'+'a'.repeat(36),search:'?from='+encodeURIComponent(from)};
  vm.runInNewContext(source,{document,location,URLSearchParams,sessionStorage:{setItem:(k,v)=>saved.set(k,v),getItem:k=>saved.get(k)}});
  events.DOMContentLoaded();
  assert.equal(back.href,from.startsWith('//')?'/workspace':from);
 }
});

test('editor still prevents early submission while scripts are loading',()=>{
 const events={},root={dataset:{},hasAttribute:()=>true};
 const document={documentElement:root,currentScript:{hasAttribute:k=>k==='data-editor'},addEventListener:(name,fn)=>events[name]=fn,querySelector:()=>null};
 vm.runInNewContext(source,{document});
 assert.equal(root.dataset.editorLoading,'');
 let prevented=false;
 events.submit({target:{id:'studio-edit'},preventDefault(){prevented=true;},stopImmediatePropagation(){}});
 assert.ok(prevented);
});

test('all three delivered shell styles and both scripts use light-only, versioned resources',async t=>{
 const {default:Fastify}=await import('fastify');
 const {createHash}=await import('node:crypto');
 const {registerShellResources,shellScript,shellStyles,discoveryScript}=await import('../dist/identity/shell-resources.js');
 const app=Fastify();
 t.after(()=>app.close());
 registerShellResources(app);
 for(const url of [...Object.values(shellStyles),shellScript,discoveryScript]){
  const response=await app.inject(url);
  assert.equal(response.statusCode,200);
  assert.equal(url.split('?v=')[1],createHash('sha256').update(response.rawPayload).digest('hex').slice(0,20));
  assert.match(response.headers['cache-control'],/immutable/);
  const stale=await app.inject(url.split('?')[0]+'?v=previous');
  assert.doesNotMatch(stale.headers['cache-control']??'',/immutable/);
  assert.deepEqual(stale.rawPayload,response.rawPayload);
  assert.doesNotMatch(response.body,/manualTheme|theme-switch|data-theme-choice|app-theme-change|data-theme=dark|color-scheme:\s*dark/);
  if(url.includes('.css?'))assert.match(response.body,/color-scheme:only light;background:var\(--ui-bg\)/);
 }
});
