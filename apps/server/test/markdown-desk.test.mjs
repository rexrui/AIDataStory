import test from 'node:test';
import assert from 'node:assert/strict';
import {draftFromHTML,toHTML} from '../client/markdown-desk.mjs';

test('Markdown renders available editor formats',()=>{
 assert.match(toHTML('## 标题'), /<h2>标题<\/h2>/);
 const html=toHTML('- **加粗** *斜体* ~~删除~~ [链接](https://example.org/a)\n\n```js\nif (x < y) {}\n```');
 for(const tag of ['ul','li','strong','em','s','pre','code'])assert.match(html,new RegExp('<'+tag+'[ >]'));
 assert.match(html,/href="https:\/\/example.org\/a"/);
 assert.match(html,/x &lt; y/);
});

test('raw HTML, external images and unsafe links cannot become active HTML',()=>{
 const html=toHTML('<script>alert(1)</script>\n<img src=x onerror=bad>\n![x](https://example.org/img)\n![x](data:image/png;base64,QQ==)');
 assert.doesNotMatch(html,/<(?:script|img)\b/i);
 for(const target of ['javascript:alert(1)','jav&#x61;script:bad','//example.org','https://a:b@example.org','data:text/html,bad','file:///a']){
  assert.doesNotMatch(toHTML('[链接]('+target+')'),/<a\b/);
 }
});

test('normal Tiptap markup round-trips without a warning; complex formats warn',()=>{
 const draft=draftFromHTML('<h2>标题</h2><p><strong>正文</strong></p><table><tbody><tr><th><p>甲</p></th><th><p>乙</p></th></tr><tr><td><p>1|2</p></td><td><p>三</p></td></tr></tbody></table>');
 assert.equal(draft.lossy,false);
 assert.match(toHTML(draft.markdown),/<th>甲<\/th>[\s\S]*<td>1\|2<\/td>/);
 assert.equal(draftFromHTML('<p><u>下划线</u></p>').lossy,true);
 assert.equal(draftFromHTML('<table><tr><td colspan="2">合并</td></tr></table>').lossy,true);
});

test('literal Markdown-like text in rich content remains plain text',()=>{
 const draft=draftFromHTML('<p>正文 &amp;lt; ~~文字~~ &lt;https://example.org&gt;</p>');
 assert.equal(toHTML(draft.markdown).trim(),'<p>正文 &amp;lt; ~~文字~~ &lt;https://example.org&gt;</p>');
});

test('protected images keep their identity and size, never exporting their private path',()=>{
 const id='12121212-3456-4567-8888-131313131313';
 const src='/workspace/media/private/'+id;
 const draft=draftFromHTML('<p>正文</p><img data-file="'+id+'" data-size="75" src="'+src+'">');
 assert.doesNotMatch(draft.markdown,/workspace|private/);
 assert.equal(draft.lossy,false);
 assert.doesNotMatch(toHTML(draft.markdown),/<img/);
 const restored=toHTML(draft.markdown,draft.images);
 assert.match(restored,new RegExp('data-file="'+id+'" data-size="75"'));
 assert.doesNotMatch(restored,/src=/);
 assert.match(toHTML(draft.markdown,draft.images,true),new RegExp('src="'+src+'"'));
 assert.doesNotMatch(toHTML(draft.markdown.replace('12121212','21212121'),draft.images,true),/<img/);
});
