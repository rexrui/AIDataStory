import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const source=await readFile(new URL('../../web/app-theme.js',import.meta.url),'utf8');
function page(time,saved,blocked=false){
 let now=Date.parse(time);const choices=[],events={},docEvents={},store=new Map(saved?[['aidatastory-theme',saved]]:[]),ticks=[];
 const root={dataset:{}},target={before(){}};
 const document={documentElement:root,querySelector:()=>target,querySelectorAll:()=>choices,addEventListener:(k,cb)=>docEvents[k]=cb,createElement:()=>({dataset:{},setAttribute(k,v){this[k]=v;},append(...nodes){choices.push(...nodes);}})};
 const context={document,Date:{now:()=>now},Event:class{},localStorage:{getItem:k=>{if(blocked)throw Error();return store.get(k)||null;},setItem:(k,v)=>{if(blocked)throw Error();store.set(k,v);}},window:{addEventListener:(k,fn)=>events[k]=fn,dispatchEvent(){}},setInterval:fn=>ticks.push(fn)};
 vm.runInNewContext(source,context);docEvents.DOMContentLoaded();
 return {root,store,choices,setTime:time=>{now=Date.parse(time);ticks.forEach(fn=>fn());},choose:mode=>choices.find(b=>b.dataset.themeChoice===mode).onclick(),events};
}
test('always light without a manual choice, irrespective of Beijing clock or legacy storage',()=>{
 const p=page('2026-12-05T22:59:59Z','dark');
 assert.equal(p.root.dataset.theme,'light');
 p.setTime('2026-12-06T11:00:00Z');assert.equal(p.root.dataset.theme,'light');
 assert.equal(p.store.size,1);
});
test('only explicit light/dark choices persist and synchronize',()=>{
 const p=page('2026-12-06T03:00:00Z');
 assert.equal(p.choices.length,2);p.choose('dark');
 assert.equal(p.root.dataset.theme,'dark');
 const [key]=p.store.keys();
 assert.equal(p.store.get(key),'dark');
 p.store.set(key,'light');p.events.storage({key});
 assert.equal(p.root.dataset.theme,'light');
 p.choose('dark');p.store.clear();p.events.pageshow({persisted:true});
 assert.equal(p.root.dataset.theme,'light');
});
test('storage denied: starts light and switches without throwing',()=>{
 const p=page('2026-12-06T12:00:00Z',null,true);
 assert.equal(p.root.dataset.theme,'light');p.choose('dark');
 assert.equal(p.choices[1]['aria-pressed'],'true');
});
