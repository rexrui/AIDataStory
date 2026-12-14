import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contentFrom,validate} from '../dist/assets/model.js';
import {assetDetail,assetPreview,editor} from '../dist/assets/views.js';

test('rich body survives content, edit, readonly preview and reading without trusting HTML',()=>{
 const c=contentFrom('prompt',{title:'富文本',summary:'说明',topic:'knowledge',body:'old',bodyHtml:'<h2>标题</h2><p>Hello <strong>世界</strong></p><table><tbody><tr><td>表格</td></tr></tbody></table>'});
 assert.match(c.bodyHtml||'',/<h2>标题<\/h2>/);assert.match(c.body,/Hello 世界/);assert.match(c.body,/表格/);
 assert.equal(validate('prompt',c,true),'');
 assert.match(editor({type:'prompt',content:c,csrf:'t'}),/data-rich-editor/);
 assert.match(assetDetail('prompt',c),/<h2[^>]*>标题<\/h2>/);
 const preview=assetPreview({type:'prompt',content:c,csrf:'t',available:[],visibility:'draft'});
 assert.match(preview,/name="bodyHtml"/);assert.doesNotMatch(preview,/contenteditable|<textarea/);
});
test('removes script, event handlers, dangerous links, remote images and inline style',()=>{
 const c=contentFrom('skill',{bodyHtml:'<p style="color:white" onclick="bad()">safe<script>evil()</script><img src="https://tracking.example/a"><a href="javascript:alert(1)">link</a><iframe src="https://evil.example"></iframe></p>'});
 assert.equal(typeof c.bodyHtml,'string');assert.doesNotMatch(c.bodyHtml,/script|onclick|style=|<img|<iframe|javascript:/i);
 const corrupted={...contentFrom('agent',{}),bodyHtml:'<img onerror="evil()"><p>safe</p>'};
 assert.doesNotMatch(assetDetail('agent',corrupted),/onerror|<img/);
});
test('allows longer text documents but rejects excessive formatted content',()=>{
 assert.equal(validate('prompt',contentFrom('prompt',{body:'x'.repeat(20000)}),false),'');
 assert.throws(()=>contentFrom('prompt',{bodyHtml:'x'.repeat(120001)}),/length|large|上限/i);
});
test('legacy text is escaped rather than reinterpreted as rich HTML',()=>{
 const c=contentFrom('prompt',{body:'<script>literal prompt</script>\nline 2'});
 assert.equal(c.bodyHtml,undefined);const html=assetDetail('prompt',c);
 assert.match(html,/&lt;script&gt;literal prompt/);assert.doesNotMatch(html,/<script>literal/);
});

test('writing starts with title, summary and a single body before the property inspector',()=>{
 for(const type of ['prompt','skill','agent','tool','ai_app']){
  const markup=editor({type,content:contentFrom(type,{}),csrf:'test',canUpload:true});
  const order=['name="title"','name="summary"','data-rich-editor','id="editor-01"'].map(n=>markup.indexOf(n));
  assert.ok(order[0]>=0&&order.every((n,i)=>!i||n>order[i-1]),type+' document order');
  assert.equal(markup.match(/name="body"/g)?.length,1);
  assert.equal(markup.match(/name="visibility"/g)?.length,1);
  assert.match(markup,/data-doc-focus/);
  assert.match(markup,/data-doc-properties/);
  assert.match(markup,/name="attachmentAccess"/);
 }
});
test('readonly preview offers only resume, while public reuse uses the existing copy endpoint',()=>{
 const content=contentFrom('skill',{title:'Read',body:'hello',source:'https://example.org/library'});
 const preview=assetPreview({type:'skill',content,csrf:'test',visibility:'private',available:[]});
 assert.ok(!preview.includes('href="/discover"'),'preview must not navigate away from unsaved text');
 assert.match(preview,/value="resume"/);
 assert.doesNotMatch(preview,/data-copy-source|contenteditable/);
 const published=assetDetail('skill',content,undefined,{id:'abc',owner:'author'},'/discover?view=list');
 assert.match(published,/data-copy-source="\/assets\/abc\/copy"/);
 assert.equal(published.match(/复制正文/g)?.length,1);
 assert.match(published,/href="\/discover\?view=list"/);
 assert.doesNotMatch(assetDetail('skill',contentFrom('skill',{})),/复制正文/);
});
