import test from 'node:test';
import assert from 'node:assert/strict';
import {highlight} from '../../web/discovery-views.mjs';
import {usageView} from '../dist/community/usage-view.js';
import {discoveryData} from '../dist/assets/discovery.js';

test('highlight escapes the original text and treats search terms literally',()=>{
 assert.equal(highlight('<img> A+b 中文中文 &amp;', '中文 a+b img'),
  '&lt;<mark>img</mark>&gt; <mark>A+b</mark> <mark>中文</mark><mark>中文</mark> &amp;amp;');
 assert.equal(highlight('abc .* [','.* ['),'abc <mark>.*</mark> <mark>[</mark>');
 assert.equal(highlight('<script>', ''),'&lt;script&gt;');
});

test('discovery preserves the summary and includes only supplied search context',()=>{
 const asset={id:'a',content:{title:'title',body:'entire body',summary:'summary'}};
 const [legacy,full]=discoveryData([asset,{...asset,matched_fields:['body'],snippet:'…body'}]);
 assert.equal('snippet' in legacy,false);
 assert.equal(full.summary,'summary');
 assert.equal(full.snippet,'…body');
 assert.deepEqual(full.matched_fields,['body']);
 assert.ok(!JSON.stringify(full).includes('entire body'));
});

test('usage summary stays public, personal rating and irreversible confirmation are reader only',()=>{
 const state={stats:{views:3,downloads:2,reuses:1,rating_count:1,rating_average:4},rating:4,reused:true,version:2};
 for(const role of ['guest','author']){
  const view=usageView(state,'<form>',role);
  assert.match(view,/浏览 3 人 · 下载 2 人 · 复用 1 人/);
  assert.match(view,/平均 4 分 · 1 人评分/);
  assert.doesNotMatch(view,/我的评分|name="version"|<form>/);
  assert.equal(view.includes('登录后确认复用'),role==='guest');
 }
 const view=usageView(state,'<form>','reader');
 assert.match(view,/data-reuse hidden/);
 assert.match(view,/value="4" aria-label="4 分" required checked/);
 assert.match(view,/name="version" value="2"/);
 const first=usageView({...state,rating:null,reused:false,stats:{...state.stats,rating_average:null,rating_count:0}},'<form>','reader');
 assert.match(first,/暂无评分/);
 assert.doesNotMatch(first,/平均| checked/);
 assert.match(first,/autofocus data-cancel/);
 assert.match(first,/data-reused hidden/);
});
