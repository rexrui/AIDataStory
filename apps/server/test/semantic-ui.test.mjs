import test from 'node:test';
import assert from 'node:assert/strict';
import {semanticMatch} from '../../web/discovery-views.mjs';
import {discoveryView} from '../dist/assets/discovery.js';

test('semantic label requires a nonempty semantic query without literal matches',()=>{
 const match={matched_fields:[]};
 assert(semanticMatch(match,'闭店巡查','semantic'));
 assert(!semanticMatch(match,'闭店巡查','fulltext'));
 assert(!semanticMatch(match,'  ','semantic'));
 assert(!semanticMatch({matched_fields:['body']},'闭店巡查','semantic'));
 assert(!semanticMatch({},'闭店巡查','semantic'));
});
test('initial discovery exposes the actual mode and keeps legacy search available',()=>{
 const search={requested_mode:'semantic',effective_mode:'fulltext',fallback_reason:'unavailable',pagination_reset:true};
 const html=discoveryView([],'',{topics:[],account:'guest',tabs:'',notice:'',search});
 const context=JSON.parse(html.match(/id="discover-context" type="application\/json">([^<]+)/)[1]);
 assert.deepEqual(context.search,search);
 assert.match(html,/value="" checked>综合/);
 assert.match(html,/重试语义/);
 assert.match(html,/试试全文检索/);
});

test('focus fallback replaces a multi-page window before adding further fulltext pages',async()=>{
 const {appendFocusPage}=await import('../../web/discovery-views.mjs');
 const groups=[];
 for(const id of ['a','b'])assert.equal(appendFocusPage(groups,{groups:[{id}]}),false);
 assert.equal(appendFocusPage(groups,{groups:[{id:'b'}],pagination_reset:true}),true);
 appendFocusPage(groups,{groups:[{id:'c'}]});
 assert.deepEqual(groups,[{id:'b'},{id:'c'}]);
});
test('offline concepts cover warehouse and accounting terms in both languages',async()=>{
 const {concepts}=await import('../dist/discovery/concepts.js');
 for(const [a,b] of [['库房','仓库'],['仓储','warehouse'],['bill','invoice'],['发票','bill'],['对账','reconciliation']]){
  assert.deepEqual(concepts(a),concepts(b));
 }
});
