import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {randomUUID} from 'node:crypto';

test('model exception restarts only valid semantic pages, including focus, without hiding SQL failures',async t=>{
 const hooks=registerHooks({load(url,context,next){
  if(!url.endsWith('/discovery/concepts.js'))return next(url,context);
  return {format:'module',shortCircuit:true,source:`
    export const modelVersion='fixture';
    export function concepts(){
     if(globalThis.failConcepts)throw Error('simulated model failure');
     return [['合同','contract']];
    }`};
 }});
 t.after(()=>{hooks.deregister();delete globalThis.failConcepts;});
 const {createApp}=await import('../dist/app.js');
 const {openDb}=await import('../dist/db.js');
 const {assetStore}=await import('../dist/assets/store.js');
 const {contentFrom}=await import('../dist/assets/model.js');
 const {discover,filters}=await import('../dist/discovery/store.js');
 const db=await openDb({dataDir:'memory://'});
 const app=createApp(db,{origin:'http://localhost'});
 t.after(async()=>{await app.close();await db.close();});
 const owner=randomUUID(),store=assetStore(db);
 await db.query("INSERT INTO users(id,email,password_hash,nickname) VALUES($1,'fixture@example.test','unused','Demo')",[owner]);
 const create=title=>store.create(owner,'skill',contentFrom('skill',{title,topic:'office',body:'说明'}),'private',true);
 const center=await create('合同');
 for(const title of ['合同甲','合同乙','contract']){
  const id=await create(title);
  await db.query("INSERT INTO asset_links(owner_id,src,dst,kind,shared) VALUES($1,$2,$3,'ref',true)",[owner,'a:'+center,'a:'+id]);
 }
 const defaultWeb=async()=> (await app.inject('/discovery-data?q=合同')).json();
 assert.equal((await defaultWeb()).total,4);
 assert.equal((await app.inject('/api/v1/assets?q=合同')).json().total,3);
 assert.equal((await store.owned(owner,undefined,{q:'合同',status:'',blend:true})).length,4);
 const routes=['/discovery-data','/api/v1/assets','/discovery-focus/'+center];
 const get=(path,cursor='',q='合同')=>app.inject(path+'?'+new URLSearchParams({q,mode:'semantic',limit:1,cursor}));
 const pages=[];
 for(const route of routes){
  const a=(await get(route)).json();
  assert.equal(a.effective_mode,'semantic');
  assert.ok(a.next_cursor);
  pages.push(a);
 }
 globalThis.failConcepts=true;
 assert.equal((await defaultWeb()).total,3);
 assert.equal((await store.owned(owner,undefined,{q:'合同',status:'',blend:true})).length,3);
 for(const [i,route] of routes.entries()){
  const first=(await get(route)).json();
  assert.equal(first.effective_mode,'fulltext');
  assert.equal(first.fallback_reason,'unavailable');
  assert.equal(first.total,pages[i].total-1);
  const page=(await get(route,pages[i].next_cursor)).json();
  assert.deepEqual(page,{...first,pagination_reset:true});
  assert.equal((await get(route,pages[i].next_cursor,'同')).statusCode,400);
  globalThis.failConcepts=false;
  const pinned=(await get(route,first.next_cursor)).json();
  assert.equal(pinned.effective_mode,'fulltext');
  assert.equal(pinned.pagination_reset,false);
  globalThis.failConcepts=true;
 }
 await assert.rejects(discover({query:async()=>{throw Error('SQL fault');}},filters({mode:'semantic',q:'合同'})),/SQL fault/);
});
