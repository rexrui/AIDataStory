import {test} from 'node:test';
import assert from 'node:assert/strict';
import {contentFrom,validate} from '../dist/assets/model.js';
import {assetDetail,assetPreview,editor} from '../dist/assets/views.js';
import {renderBody} from '../dist/assets/rich-content.js';

test('Markdown in plain assets and paragraph-only imports renders on first read without rewriting the source',()=>{
 const body='## 操作步骤\n\n- **第一项**\n- 第二项\n\n|列|值|\n|---|---|\n|A|1|\n\n~~~js\n<x>\n~~~';
 for(const bodyHtml of [undefined,'<p>'+body.replaceAll('<','&lt;').replaceAll('\n','</p><p>')+'</p>']){
  const c=contentFrom('skill',{body,bodyHtml});
  for(const html of [assetDetail('skill',c),assetPreview({type:'skill',content:c,csrf:'x',visibility:'draft',available:[]})]){
   for(const markup of ['<h2>操作步骤</h2>','<ul>','<strong>第一项</strong>','<table>','<pre><code>&lt;x&gt;'])assert.ok(html.includes(markup),markup);
   assert.ok(html.includes('data-markdown-source'));
  }
  assert.equal(c.body,body);
 }
 assert.match(renderBody({bodyHtml:'<p>## A<br />**B**</p>'}),/<h2>A<\/h2>\s*<p><strong>B/);
});
test('reader preserves literal prompts, rich code and existing links and never trusts Markdown HTML or remote images',()=>{
 assert.match(renderBody({body:'  a_b\n    c <d>  '}),/document-plain/);
 const rich='<pre><code>## 保持原样</code></pre><p>**原样** <strong>内容</strong></p>';
 assert.equal(renderBody({bodyHtml:rich}),rich);
 const html=renderBody({body:'# 正文\n<script>bad()</script>\n[x](javascript:alert(1)) ![远程](https://example.test/x) [凭据](https://u:p@example.test) [资料](https://example.test)'});
 assert.match(html,/&lt;script&gt;/);
 assert.match(html,/<a href="https:\/\/example.test\/?"/);
 assert.doesNotMatch(html,/<script|<img|href="(?:javascript|https:\/\/u:p)/);
});
test('editor has a pre-rendered body and a single source before any scripts run',()=>{
 const markup=editor({type:'prompt',content:contentFrom('prompt',{bodyHtml:'<h2>预先可读</h2>'}),csrf:'x'});
 assert.ok(markup.includes('data-editor-preview')&&markup.includes('<h2>预先可读</h2>'));
 assert.equal(markup.match(/name="body"/g)?.length,1);
});

test('rich body survives content, edit, readonly preview and reading without trusting HTML',()=>{
 const c=contentFrom('prompt',{title:'富文本 | Rich Text',summary:'说明',topic:'knowledge',body:'old',bodyHtml:'<h2>标题</h2><p>Hello <strong>世界</strong></p><table><tbody><tr><td>表格</td></tr></tbody></table>'});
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
  assert.match(markup,/id="quick-run"/);
  const content=contentFrom(type,{});
  const current={id:'example',version:1,working_status:'private',content,type};
  const edit=editor({type,content,current,csrf:'test',pending:true});
  assert.doesNotMatch(edit,/data-doc-focus|data-doc-properties|doc-assist|quick-(?:record|text|run|result)|字段预览与填入/);
  for(const item of ['id="editor-01"','name="tags"','/studio-assist.mjs','继续上次编辑','保存修改','data-rich-editor'])assert.ok(edit.includes(item),type+' '+item);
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
