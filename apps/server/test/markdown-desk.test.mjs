import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {draftFromHTML,mountMarkdown,toHTML} from '../client/markdown-desk.mjs';

// Reuse Turndown's own server-side DOM to exercise the dialog handlers.
const {createWindow}=createRequire(import.meta.resolve('turndown'))('@mixmark-io/domino');
function openDesk(t,original){
 const window=createWindow(),{document}=window;
 if(!window.Element.prototype.append){
  window.Element.prototype.append=function(...nodes){for(const node of nodes)this.appendChild(node);};
  t.after(()=>{delete window.Element.prototype.append;});
 }
 const prompts=[],changes=[],actions={};
 Object.assign(globalThis,{window,document,confirm:message=>{prompts.push(message);return false;}});
 t.after(()=>{delete globalThis.window;delete globalThis.document;delete globalThis.confirm;});
 const create=document.createElement.bind(document),toolbar=create('div'),input=create('input');
 Object.defineProperty(document,'createElement',{value:tag=>tag==='input'?input:create(tag)});
 toolbar.append(create('button'),create('button'));
 mountMarkdown({
  editor:{getHTML:()=>original,commands:{setContent:html=>changes.push(html),focus(){}}},
  form:create('form'),toolbar,
  button(label,text,fn){actions[label]=fn;return create('button');}
 });
 const dialog=document.querySelector('dialog'),source=dialog.querySelector('textarea');
 Object.defineProperties(dialog,{
  showModal:{value:()=>{dialog.open=true;}},
  close:{value:()=>{dialog.open=false;}}
 });
 Object.defineProperty(source,'focus',{value:()=>{}});
 actions.Markdown();
 const importText=value=>{
  input.files=[new File([value],'draft.md')];
  return input.onchange();
 };
 return {dialog,source,prompts,changes,importText,apply:actions.应用到正文};
}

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

const photo='<img data-file="12121212-3456-4567-8888-131313131313" data-size="75">';
test('Apply warns on invalidated or missing images and cancellation preserves both drafts',async t=>{
 const {dialog,source,prompts,changes,apply,importText}=openDesk(t,photo);
 const original=source.value;
 await importText('另一篇文章');
 assert.equal(source.value,'另一篇文章');
 for(const value of [source.value,original.replace('-75)','-50)'),'`'+original+'`']){
  source.value=value;
  apply();
  assert.match(prompts.pop(),/图片/);
  assert.equal(dialog.open,true);
  assert.equal(source.value,value);
  assert.deepEqual(changes,[]);
 }
 globalThis.confirm=()=>true;
 source.value=original.replace('-75)','-50)');
 apply();
 assert.equal(dialog.open,false);
 assert.doesNotMatch(changes[0],/<img/);
});

test('Apply checks repeated references without warning when all images survive',t=>{
 const {source,prompts,changes,apply}=openDesk(t,photo+photo);
 const original=source.value;
 source.value=original.split('\n')[0];
 apply();
 assert.match(prompts.pop(),/图片/);
 source.value='正文\n\n'+original;
 apply();
 assert.equal(prompts.length,0);
 assert.equal(changes[0].match(/<img/g).length,2);
});

test('custom column widths are lossy but default minimum widths are not',()=>{
 const table=(attrs,style)=>draftFromHTML('<table><colgroup><col style="'+style+'"></colgroup><tr><th '+attrs+'>甲</th></tr></table>').lossy;
 assert.equal(table('','min-width: 25px'),false);
 assert.equal(table('colwidth="142"',''),true);
 assert.equal(table('','width: 142px;'),true);
});

test('import explains and enforces both Apply limits before replacing a draft',async t=>{
 const {dialog,source,importText,changes,apply}=openDesk(t,'<p>原文</p>');
 const notice=dialog.querySelector('p');
 assert.match(notice.textContent,/4 万|40000/);
 assert.equal(source.maxLength,40000);
 for(const value of ['a'.repeat(40001),'&'.repeat(30000)]){
  await importText(value);
  assert.equal(source.value,'原文');
  assert.match(notice.textContent,/长度|过长|超出/);
 }
 await importText('文'.repeat(40000));
 assert.equal(source.value.length,40000);
 apply();
 assert.equal(changes.length,1);
});
test('Markdown preserves only canonical asset and document UUID links',()=>{
 const id='12345678-1234-1234-abcd-123456789012';
 for(const copied of ['/workspace/'+id+'?read=1#top','/assets/'+id+'?from=home']){
  const d=draftFromHTML('<p><a href="'+copied+'">受保护的名称</a></p>');
  assert.ok(d.markdown.includes('](/assets/'+id+')'),'copied owner links must not fall back to plain labels');
 }
 for(const href of ['/assets/'+id,'/assets/'+id+'/docs/'+id]){
  const d=draftFromHTML('<p><a href="'+href+'">文档</a></p>');
  assert.ok(d.markdown.includes(href));
  assert.ok(toHTML(d.markdown,d.images).includes('href="'+href+'"'));
  assert.ok(!toHTML('[test]('+href+'/extra)',new Map()).includes('href='));
 }
});
test('Apply never turns a protected Markdown link into code, image alt text or escaped text',t=>{
 const href='/assets/12345678-1234-1234-abcd-123456789012';
 const {source,changes,dialog,apply}=openDesk(t,'<p><a href="'+href+'">保密文档</a></p>');
 const link=source.value;
 for(const value of ['`'+link+'`','```\n'+link+'\n```','!'+link,'\\'+link,'    '+link,link+'\n\n`'+link+'`']){
  source.value=value;
  apply();
  assert.equal(dialog.open,true,'an invalidated reference must leave the draft editable');
  assert.equal(source.value,value);
  assert.match(dialog.querySelector('p').textContent,/引用/);
  assert.deepEqual(changes,[]);
 }
 source.value='保留链接 '+link;
 apply();
 assert.equal(dialog.open,false);
 assert.ok(changes[0].includes(href));
});

test('formatting a selection preserves all untouched spaces and literal paragraph gaps',()=>{
 const lines=Array.from({length:120},(_,i)=>'第'+i+'项 逐项核对，保留空格  和换行。');
 const source=lines.join('\n\n');
 const html=source.split('\n').map(v=>'<p>'+v+'</p>').join('').replace('第0项','<strong>第0项</strong>');
 const expected=source.replace('第0项','**第0项**');
 const {markdown,lossy}=draftFromHTML(html,{lineParagraphs:true});
 assert.equal(lossy,false);
 assert.equal(markdown,expected);
 assert.equal(toHTML(markdown).split('空格  和').length-1,120);
 assert.equal(draftFromHTML('<p>首  行</p><p>中\t行</p><p></p><p></p><p>末  行</p>',{lineParagraphs:true}).markdown,
  '首  行\n中\t行\n\n\n末  行');
});

test('rich Markdown conversion preserves repeated whitespace alongside authorized links and code',()=>{
 const href='/assets/12121212-3456-4567-8888-131313131313';
 const {markdown,lossy}=draftFromHTML('<p><strong>粗体</strong> 未改  文字</p><p><a href="'+href+'">合法  引用</a> 和 <code>a   b</code></p>');
 assert.equal(lossy,false);
 assert.equal(markdown,'**粗体** 未改  文字\n\n[合法  引用]('+href+') 和 `a   b`');
 assert.ok(toHTML(markdown).includes('href="'+href+'"'));
});
