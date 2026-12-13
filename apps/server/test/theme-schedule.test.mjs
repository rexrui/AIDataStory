import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../../web/app-theme.js',import.meta.url),'utf8');
function page(time,saved){
 let now=Date.parse(time);const choices=[],events={},docEvents={},store=new Map(saved?[['aidatastory-theme',saved]]:[]),ticks=[];
 const root={dataset:{}},target={before(){}};
 const document={documentElement:root,querySelector:()=>target,querySelectorAll:()=>choices,addEventListener:(k,cb)=>docEvents[k]=cb,createElement:()=>({dataset:{},setAttribute(k,v){this[k]=v;},append(...nodes){choices.push(...nodes);}})};
 const context={document,Date:{now:()=>now},Event:class{},localStorage:{getItem:k=>store.get(k)||null,setItem:(k,v)=>store.set(k,v)},window:{addEventListener:(k,fn)=>events[k]=fn,dispatchEvent(){}},setInterval:fn=>ticks.push(fn)};
 vm.runInNewContext(source,context);docEvents.DOMContentLoaded();
 return {root,store,choices,setTime:time=>{now=Date.parse(time);ticks.forEach(fn=>fn());},choose:mode=>choices.find(b=>b.dataset.themeChoice===mode).onclick(),events};
}
test('automatic theme follows Beijing 07:00 and 19:00 boundaries, independent of host time zone',()=>{
 const p=page('2026-12-05T22:59:59Z');
 assert.equal(p.root.dataset.theme,'dark');assert.equal(p.root.dataset.themeMode,'auto');
 p.setTime('2026-12-05T23:00:00Z');assert.equal(p.root.dataset.theme,'light');
 p.setTime('2026-12-06T10:59:59Z');assert.equal(p.root.dataset.theme,'light');
 p.setTime('2026-12-06T11:00:00Z');assert.equal(p.root.dataset.theme,'dark');
});
test('only light/dark buttons; manual is page-local, new page always defaults to automatic',()=>{
 const p=page('2026-12-06T11:00:00Z');p.choose('light');
 assert.equal(p.choices.length,2);assert.equal(p.store.size,0);
 p.setTime('2026-12-06T12:00:00Z');assert.equal(p.root.dataset.theme,'light');
 const reloaded=page('2026-12-06T12:00:00Z','light');
 assert.equal(reloaded.root.dataset.theme,'dark');assert.equal(reloaded.root.dataset.themeMode,'auto','old preferences must not override automatic default');
});
