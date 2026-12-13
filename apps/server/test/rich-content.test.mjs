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
