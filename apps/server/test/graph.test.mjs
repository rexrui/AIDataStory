import {test} from 'node:test';
import assert from 'node:assert/strict';
import {relationshipRows} from '../../web/discovery-views.mjs';

const center={title:'作者 <A>'},labels={inline:'正文引用',calls:'调用',material:'资料引用'};
const rows=edges=>relationshipRows(center,{title:'目标 B',edges},labels);

test('group by direction and kind without losing distinct document sources',()=>{
 const edge={direction:'out',kind:'inline',source:'第一章',href:'/assets/a/docs/1'};
 const html=rows([edge,edge,{...edge,source:'第二章',href:'/assets/a/docs/2'},
  {direction:'in',kind:'material'},{direction:'out',kind:'calls'}]);
 assert.equal(html.match(/class="focus-edge"/g).length,3);
 assert.match(html,/aria-label="作者 &lt;A&gt;，正文引用，目标 B"/);
 assert.match(html,/aria-label="目标 B，资料引用，作者 &lt;A&gt;"/);
 assert.match(html,/作者 &lt;A&gt; → <b>调用<\/b> → 目标 B/);
 assert.equal(html.match(/第一章/g).length,1);
 assert.match(html,/href="\/assets\/a\/docs\/2">第二章/);
});

test('empty or undirected input never implies a path',()=>{
 assert.equal(rows([]),'');
 assert.equal(rows([{kind:'inline'}]),'');
});

test('render provenance as escaped text and retain the target document',()=>{
 const html=rows([{direction:'in',kind:'inline',source:'<img>',href:'//example.invalid',
  target:'引用 & 附录',targetHref:'/assets/a/docs/3'}]);
 assert.doesNotMatch(html,/<img>|href="\/\//);
 assert.match(html,/&lt;img&gt; → <a href="\/assets\/a\/docs\/3">引用 &amp; 附录/);
});
