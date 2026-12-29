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
