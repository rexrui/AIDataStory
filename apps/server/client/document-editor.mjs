import {referencePath} from './reference-path.mjs';
import {documentImage,mountTools} from './document-tools.mjs';
import {formatLines,selectionTools} from './line-format.mjs';
import {Editor} from '@tiptap/core';
import {Plugin} from '@tiptap/pm/state';
import {AddMarkStep,RemoveMarkStep} from '@tiptap/pm/transform';
import StarterKit from '@tiptap/starter-kit';
import {TableKit} from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';

const form=document.querySelector('#studio-edit');
const escape=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const plainHTML=s=>'<p>'+escape(s).replace(/\r\n?|\n/g,'</p><p>')+'</p>';
const button=(label,text,fn)=>{const b=document.createElement('button');b.type='button';b.setAttribute('aria-label',label);b.title=label;b.textContent=text;b.addEventListener('mousedown',e=>e.preventDefault());b.addEventListener('click',fn);return b;};
let editor,source,htmlInput,plainMode=false,internal=false,dirty=false;
const note=form?.hasAttribute('data-note');
const save=form?.querySelector('.kb-primary')||form?.querySelector('button[name=action][value=save]')||document.querySelector('button[form="studio-edit"][value=save],button[form="studio-edit"][value=restore]');
const state=form?.querySelector('[data-note-state]')||document.createElement('span');state.className='document-save-state';state.setAttribute('role','status');state.textContent=note?'手动保存':'未修改';
// Code blocks strip marks; inline code and replacement links exclude them.
// Reject the entire formatting transaction (toolbar, input rule or shortcut).
// Deleting/replacing the text itself is still an ordinary edit.
function protectsReferences(tr){
 const destructive=tr.steps.some((step,i)=>{
  if(step instanceof RemoveMarkStep)return step.mark.type.name==='link'&&referencePath(step.mark.attrs.href);
  if(!(step instanceof AddMarkStep)||!step.mark.type.excludes(tr.doc.type.schema.marks.link))return false;
  let strips=false;
  tr.docs[i].nodesBetween(step.from,step.to,node=>{
   if(node.marks.some(m=>m.type.name==='link'&&referencePath(m.attrs.href)&&!m.eq(step.mark)))strips=true;
  });
  return strips;
 });
 if(destructive)state.textContent='已保留引用。请先删除整条引用，再更改格式或链接。';
 return !destructive;
}
document.querySelector('.editor-toolbar > p')?.replaceChildren(state);
function markDirty(){if(dirty)return;dirty=true;state.textContent='有未保存修改';state.dataset.dirty='true';if(save&&!note)save.title='保存本次修改；不会改变已选择的资产状态';}
if(form){
 if(form.hasAttribute('data-unsaved'))markDirty();
 const track=e=>{if(e.target.name)markDirty();};
 form.addEventListener('input',track);
 form.addEventListener('change',track);
 if(!note){
 const desk=form.closest('.studio-editor');
 const focus=desk.querySelector('[data-doc-focus]'),properties=desk.querySelector('[data-doc-properties]');
 if(focus&&properties){
 const inspector=form.querySelector('#editor-01');
 const narrow=matchMedia('(max-width:850px)');
 let focused=false,collapsed=false;
 function layout(){
  desk.classList.toggle('is-focused',focused);
  inspector.hidden=focused||collapsed;
  focus.textContent=focused?'退出专注':'专注写作';
  focus.setAttribute('aria-pressed',String(focused));
  properties.setAttribute('aria-expanded',String(!inspector.hidden));
  properties.textContent=narrow.matches?'资产属性 ↓':inspector.hidden?'展开属性':'收起属性';
 }
 focus.disabled=properties.disabled=false;
 focus.onclick=()=>{focused=!focused;layout();};
 properties.onclick=()=>{
  focused=false;
  collapsed=narrow.matches?false:!collapsed;
  layout();
  if(narrow.matches)inspector.scrollIntoView({block:'start'});
 };
 narrow.addEventListener('change',layout);
 document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&focused&&!e.defaultPrevented&&!document.querySelector('dialog[open]')){
   focused=false;layout();
  }
 });
 layout();
 }
 const summary=form.elements.summary;
 const resizeSummary=()=>{summary.style.height='auto';summary.style.height=summary.scrollHeight+4+'px';};
 if(!CSS.supports('field-sizing','content')){
 summary.addEventListener('input',resizeSummary);
 let lastWidth=0;
 new ResizeObserver(([entry])=>{
  if(lastWidth!==entry.contentRect.width){lastWidth=entry.contentRect.width;resizeSummary();}
 }).observe(summary.parentElement);
 }
 const visibility=form.elements.visibility;
 const explain=()=>{
  state.textContent=(dirty?'未保存 · ':'')+(visibility.selectedOptions[0]?.text||'未选择状态');
 };
 explain();
 form.addEventListener('input',explain);
 form.addEventListener('change',explain);
 }
}
// The same Tiptap instance factory and toolbar power both editors. Document
// persistence, uploads and reference pickers belong only to the workspace.
export function mountAssetBody({form,source,label,display,note=false,sync,isPlain,temporary=false,container=document.body,editorProps={}}){
 let editor;
 const shell=document.createElement('div');shell.className='rich-editor-shell';
 const toolbar=document.createElement('div');toolbar.className='rich-toolbar';toolbar.setAttribute('role','toolbar');toolbar.setAttribute('aria-label','正文格式');
 const canvas=document.createElement('div');canvas.className='rich-editor-canvas';
 const footer=document.createElement('div');footer.className='rich-footer';
 const count=document.createElement('span');const mode=document.createElement('span');mode.textContent=temporary?'输入 / 插入内容':'输入 / 插入内容 · [[ 引用';footer.append(mode,count);
 shell.append(toolbar,canvas,footer);source.after(shell);source.hidden=true;source.dataset.richActive='true';source.labels?.[0]?.setAttribute('for','document-editor');
 source.setAttribute('aria-label',label+'（纯文本）');
 const heading=document.createElement('select');heading.setAttribute('aria-label','段落样式');
 for(const [value,text]of [['0','正文'],['1','标题 1'],['2','标题 2'],['3','标题 3'],['4','标题 4'],['5','标题 5'],['6','标题 6']])heading.add(new Option(text,value));
 const mixed=new Option('混合样式','mixed');mixed.disabled=true;mixed.hidden=true;heading.add(mixed);
 heading.title='应用到选中的行或光标所在行';
 heading.addEventListener('change',()=>{formatLines(editor,Number(heading.value));update();});toolbar.append(heading);
 const controls=[];
 const add=(name,glyph,command,active)=>{const b=button(name,glyph,()=>command(editor.chain().focus()).run());if(active)controls.push([b,active]);toolbar.append(b);return b;};
 const separator=()=>{const s=document.createElement('span');s.className='rich-separator';s.setAttribute('aria-hidden','true');toolbar.append(s);};
 add('粗体','B',c=>c.toggleBold(),'bold').classList.add('rich-bold');add('斜体','I',c=>c.toggleItalic(),'italic').classList.add('rich-italic');add('下划线','U',c=>c.toggleUnderline(),'underline');add('删除线','S̶',c=>c.toggleStrike(),'strike');separator();
 add('无序列表','≡',c=>c.toggleBulletList(),'bulletList');add('有序列表','1.',c=>c.toggleOrderedList(),'orderedList');add('引用','❝',c=>c.toggleBlockquote(),'blockquote');add('代码块','‹/›',c=>c.toggleCodeBlock(),'codeBlock');separator();
 const linkDialog=document.createElement('dialog');linkDialog.className='document-link-dialog';
 const linkLabel=document.createElement('label');linkLabel.textContent='链接地址';const linkInput=document.createElement('input');linkInput.type='url';linkInput.placeholder='https://';linkInput.setAttribute('aria-label','链接地址');linkLabel.append(linkInput);
 const linkError=document.createElement('p');linkError.setAttribute('role','status');
 const linkActions=document.createElement('div');linkActions.append(button('取消链接设置','取消',()=>linkDialog.close()),button('插入链接','确定',()=>{const v=linkInput.value.trim();if(!v){editor.chain().focus().unsetLink().run();linkDialog.close();return;}try{const u=new URL(v);if(!['https:','http:','mailto:'].includes(u.protocol)||u.username||u.password)throw Error();editor.chain().focus().extendMarkRange('link').setLink({href:v}).run();linkDialog.close();}catch{linkError.textContent='请输入有效的 http、https 或 mailto 链接。';}}));
 linkDialog.append(linkLabel,linkError,linkActions);container.append(linkDialog);
 toolbar.append(button('设置链接','↗',()=>{linkInput.value=editor.getAttributes('link').href||'';linkError.textContent='';linkDialog.showModal();linkInput.focus();}));
 add('插入表格','▦',c=>c.insertTable({rows:3,cols:3,withHeaderRow:true}));add('分隔线','—',c=>c.setHorizontalRule());separator();add('撤销','↶',c=>c.undo());add('重做','↷',c=>c.redo());
 const paths={
  '粗体':'M7 4h6a4 4 0 0 1 0 8H7zm0 8h7a4 4 0 0 1 0 8H7z',
  '斜体':'M10 4h9M5 20h9M15 4 9 20',
  '下划线':'M6 4v7a6 6 0 0 0 12 0V4M4 21h16',
  '删除线':'M17 7c0-5-10-5-10 0 0 2 2 3 4 3M14 14c5 2 3 7-2 7-3 0-5-1-5-4M3 12h18',
  '无序列表':'M4 6h1m4 0h11M4 12h1m4 0h11M4 18h1m4 0h11',
  '有序列表':'M3 5l2-1v6m-2 0h4m-4 5c2-3 5 0 3 2l-3 3h4M11 7h9m-9 10h9',
  '引用':'M10 6H4v7h6V6m0 7q0 5-5 6M20 6h-6v7h6V6m0 7q0 5-5 6',
  '代码块':'M7 7l-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  '设置链接':'M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2m3 6a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2',
  '插入表格':'M3 4h18v16H3zM3 10h18M3 15h18M9 10v10m6-10v10',
  '分隔线':'M3 12h18',
  '撤销':'M9 5l-6 6 6 6M4 11h8q8 0 9 8',
  '重做':'M15 5l6 6-6 6m5-6h-8q-8 0-9 8'
 };
 for(const control of toolbar.querySelectorAll('button')){
  const d=paths[control.title];if(!d)continue;
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
  svg.setAttribute('aria-hidden','true');svg.setAttribute('viewBox','0 0 24 24');
  path.setAttribute('d',d);svg.append(path);control.replaceChildren(svg);
 }
 const tableTools=document.createElement('div');tableTools.className='rich-table-tools';tableTools.hidden=true;tableTools.setAttribute('role','group');tableTools.setAttribute('aria-label','表格操作');
 for(const [text,command]of [['加行','addRowAfter'],['加列','addColumnAfter'],['删行','deleteRow'],['删列','deleteColumn'],['删除表格','deleteTable']])tableTools.append(button(text,text,()=>editor.chain().focus()[command]().run()));shell.insertBefore(tableTools,canvas);
 const slash=document.createElement('div');slash.className='rich-slash';slash.hidden=true;slash.setAttribute('role','group');slash.setAttribute('aria-label','快捷插入');
 let option=0;
 const hideSlash=()=>{slash.hidden=true;};
 const highlight=()=>Array.from(slash.children).forEach((b,i)=>b.classList.toggle('is-active',i===option));
 function slashKey(e){
  if(slash.hidden||e.isComposing)return false;
  if(e.key==='Escape')hideSlash();
  else if(e.key==='ArrowDown'||e.key==='ArrowUp'){
   option=(option+(e.key==='ArrowUp'?-1:1)+slash.children.length)%slash.children.length;
   highlight();
  }else if(e.key==='Enter')slash.children[option].click();
  else return false;
  e.preventDefault();
  return true;
 }
 function suggest(){
  const {$from,empty}=editor.state.selection;
  if(!empty||$from.parent.type.name!=='paragraph'||$from.parent.textContent!=='/'||$from.parentOffset!==1)return hideSlash();
  option=0;highlight();
  slash.hidden=false;
  const pos=editor.view.coordsAtPos($from.pos);
  const box=shell.getBoundingClientRect();
  slash.style.top=(pos.bottom+slash.offsetHeight+8>innerHeight?pos.top-box.top-slash.offsetHeight-8:pos.bottom-box.top+6)+'px';
  slash.style.left=Math.max(0,Math.min(pos.left-box.left,box.width-slash.offsetWidth-2))+'px';
 }
 for(const [text,fn]of [['正文',c=>c.setParagraph()],['标题',c=>c.setHeading({level:2})],['列表',c=>c.toggleBulletList()],['引用',c=>c.toggleBlockquote()],['代码块',c=>c.toggleCodeBlock()],['表格',c=>c.insertTable({rows:3,cols:3,withHeaderRow:true})]])slash.append(button('插入'+text,text,()=>{const {from,$from}=editor.state.selection;const start=$from.start();fn(editor.chain().focus().deleteRange({from:start,to:from})).run();hideSlash();}));shell.insertBefore(slash,canvas);
 const outline=document.createElement('nav');
 outline.className='doc-writing-outline';
 outline.setAttribute('aria-label','写作目录');
 form.querySelector('#editor-01')?.append(outline);
 let outlineFrame;
 function drawOutline(){
  const titles=isPlain()?[]:[...canvas.querySelectorAll('h1,h2,h3,h4,h5,h6')].filter(h=>h.textContent.trim());
  outline.hidden=!titles.length;
  const title=document.createElement('h2');
  title.textContent='写作目录';
  outline.replaceChildren(title,...titles.map(h=>{
   const link=button('定位到 '+h.textContent,h.textContent,()=>{
    if(!canvas.contains(h))return;
    editor.commands.setTextSelection(editor.view.posAtDOM(h,0));
    editor.commands.focus(undefined,{scrollIntoView:false});
    h.scrollIntoView({block:'center'});
   });
   link.dataset.level=h.tagName;
   return link;
  }));
 }
 function scheduleOutline(){
  cancelAnimationFrame(outlineFrame);
  outlineFrame=requestAnimationFrame(drawOutline);
 }
 const update=()=>{heading.value=String([1,2,3,4,5,6].find(level=>editor.isActive('heading',{level}))||(editor.state.selection.empty||editor.isActive('paragraph')?0:'mixed'));for(const [b,active]of controls)b.setAttribute('aria-pressed',String(editor.isActive(active)));tableTools.hidden=!editor.isActive('table');};
 editor=new Editor({element:canvas,injectCSS:false,parseOptions:{preserveWhitespace:true},extensions:[...(note||temporary?[]:[documentImage(form)]),StarterKit.configure({heading:{levels:[1,2,3,4,5,6]},link:{openOnClick:false}}),TableKit.configure({table:{resizable:false}}),Placeholder.configure({placeholder:note?'输入 / 插入内容，输入 [[ 引用文档或资产…':'写下资产的用法、场景或步骤，输入 / 插入内容…'})],content:display||plainHTML(source.value),editorProps:{...editorProps,attributes:{id:'document-editor',role:'textbox','aria-label':label,'aria-multiline':'true',class:'document-prose'},handleKeyDown:(_view,e)=>slashKey(e)},onUpdate:()=>{sync();update();suggest();},onSelectionUpdate:()=>{update();if(!slash.hidden)suggest();},onBlur:()=>setTimeout(hideSlash,180)});
 if(!temporary)editor.registerPlugin(new Plugin({filterTransaction:protectsReferences}));
 selectionTools(editor,toolbar,button,container);
 editor.on('update',scheduleOutline);
 editor.on('destroy',()=>{cancelAnimationFrame(outlineFrame);linkDialog.remove();});
 return {editor,shell,toolbar,canvas,count,mode,tableTools,hideSlash,drawOutline,scheduleOutline,update};
}
const root=document.querySelector('[data-rich-editor]');
if(root&&form){
 source=root.querySelector('[data-rich-source]');
 const label=source.labels?.[0]?.textContent?.trim()||'资产正文';
 source.dataset.fieldLabel=label;
 const initial=root.querySelector('[data-rich-initial]')?.content.textContent||'';
 const preview=root.querySelector('[data-editor-preview]');
 const markdown=preview?.hasAttribute('data-markdown');
 let originalMarkdown=markdown?source.value:undefined;
 // A renderer newline after <br> is layout whitespace, not another break.
 const display=markdown?preview.querySelector('.document-prose').innerHTML.replace(/<br>\n/g,'<br>'):initial;
 htmlInput=document.createElement('input');htmlInput.type='hidden';htmlInput.name='bodyHtml';form.append(htmlInput);
 const sync=()=>{if(internal||!editor)return;originalMarkdown=undefined;internal=true;source.value=editor.getText({blockSeparator:'\n'});htmlInput.value=editor.getHTML();count.textContent=source.value.length.toLocaleString()+' / 40,000 字';source.dispatchEvent(new Event('input',{bubbles:true}));internal=false;};
 const {editor:instance,shell,toolbar,canvas,count,mode,tableTools,hideSlash,drawOutline,scheduleOutline,update}=
  mountAssetBody({form,source,label,display,note,sync,isPlain:()=>plainMode});
 editor=instance;
 {
  const pick=trigger=>{
   if(editor.isActive('codeBlock')||editor.isActive('code'))return;
   const {from,to}=editor.state.selection;
   document.dispatchEvent(new CustomEvent('knowledge-pick',{detail:hit=>{
    editor.chain().focus().insertContentAt({from:from-trigger,to},[
     {type:'text',text:hit.title,marks:[{type:'link',attrs:{href:hit.href}}]},
     {type:'text',text:' ',marks:[]}
    ]).run();
   }}));
  };
  toolbar.append(button('引用文档或资产','[[ 引用',()=>pick(0)));
  editor.on('update',()=>{
   const {$from,empty}=editor.state.selection;
   if(empty&&$from.parentOffset>=2&&$from.parent.textBetween($from.parentOffset-2,$from.parentOffset)==='[[')pick(2);
  });
 }
 drawOutline();
 if(initial&&initial.includes('/assets/'))source.value=editor.getText({blockSeparator:'\n'});
 // Formatting inferred for display is not a write. Keep the original body on metadata-only saves.
 // Do not manufacture rich markup for an unchanged plain working copy.
 // A real editor update sets both fields through sync().
 const existingPlain=!note&&!initial&&form.elements.namedItem('version')&&!/\/(?:assets|workspace)\/|\[\[/.test(source.value);
 htmlInput.value=markdown||existingPlain?initial:initial||editor.getHTML();count.textContent=source.value.length.toLocaleString()+' / 40,000 字';update();
 const richHint=mode.textContent;
 // Plain editing must never turn an authorized link label into public prose.
 // Only this local table can turn an unchanged marker back into a link.
 const plainLinks=new Map();
 function plainValue(){
  plainLinks.clear();
  const original=editor.getText({blockSeparator:'\n'});
  let next=0;
  return editor.getText({blockSeparator:'\n',textSerializers:{text:({node})=>{
   const href=referencePath(node.marks.find(m=>m.type.name==='link')?.attrs.href);
   if(!href)return node.text;
   let marker;
   do{marker='⟦引用 '+(++next)+'⟧';}while(original.includes(marker));
   plainLinks.set(marker,'<a href="'+escape(href)+'">'+escape(node.text)+'</a>');
   return marker;
  }}});
 }
 const restoreLinks=()=>plainHTML(source.value).replace(/⟦引用 \d+⟧/g,token=>plainLinks.get(token)||token);
 let baseline=source.value;
 source.addEventListener('input',()=>{
  if(internal)return;
  originalMarkdown=undefined;
  if(plainMode)htmlInput.value=source.value===baseline?editor.getHTML():plainLinks.size?restoreLinks():'';
  else{
   internal=true;
   editor.commands.setContent(plainHTML(source.value),{emitUpdate:false,parseOptions:{preserveWhitespace:true}});
   htmlInput.value=editor.getHTML();
   scheduleOutline();
   internal=false;
  }
  count.textContent=source.value.length.toLocaleString()+' / 40,000 字';
 });
 const toggle=button('切换纯文本编辑','纯文本',()=>{
  plainMode=!plainMode;
  scheduleOutline();
  source.hidden=!plainMode;
  canvas.hidden=plainMode;
  toolbar.querySelectorAll('button,select').forEach(n=>{if(n!==toggle)n.disabled=plainMode;});
  if(plainMode){
   source.value=plainValue();
   baseline=source.value;
   tableTools.hidden=true;hideSlash();
   mode.textContent='修改纯文本将清除正文格式'+(plainLinks.size?'，保留编号标记可保留引用':'');
   toggle.textContent='富文本';toggle.setAttribute('aria-label','切换富文本编辑');
   source.focus();
  }else{
   if(source.value!==baseline){
    editor.commands.setContent(restoreLinks(),{emitUpdate:false,parseOptions:{preserveWhitespace:true}});
    htmlInput.value=editor.getHTML();
   }
   pruneImages();
   mode.textContent=richHint;
   toggle.textContent='纯文本';toggle.setAttribute('aria-label','切换纯文本编辑');
   update();editor.commands.focus();
  }
 });
 toolbar.append(toggle);
 // The Markdown import/export dialog is optional, not a prerequisite for typing.
 const loadDesk=button('Markdown','Markdown',async()=>{
  if(loadDesk.hasAttribute('aria-busy'))return;
  loadDesk.setAttribute('aria-busy','true');
  loadDesk.textContent='加载中…';
  try{
   const {mountMarkdown}=await import('./markdown-desk.mjs');
   const open=mountMarkdown({editor,toolbar,form,button,getSource:()=>originalMarkdown});
   loadDesk.remove();
   if(plainMode)open.disabled=true;
   else open.click();
  }catch{
   loadDesk.removeAttribute('aria-busy');
   loadDesk.textContent='重试 Markdown';
   state.textContent='Markdown 加载失败，可重试或继续编辑正文';
  }
 });
 toolbar.insertBefore(loadDesk,toolbar.children[1]);
 form.addEventListener('submit',e=>{
  if(e.defaultPrevented)return;
  if(/\/(?:assets|workspace)\/|\[\[/.test(htmlInput.value||source.value)){
   // Dynamic labels (especially escaped text) do not count toward stored
   // document size. Only the server-authorized destination is persisted.
   const draft=document.createElement('template');
   draft.innerHTML=htmlInput.value||plainHTML(source.value);
   let count=0;
   for(const a of draft.content.querySelectorAll('a[href]')){
    const href=referencePath(a.getAttribute('href'));
    if(!href)continue;
    count++;
    const ref=document.createElement('a');
    ref.setAttribute('href',href);ref.textContent='引用';a.replaceWith(ref);
   }
   const text=document.createTreeWalker(draft.content,NodeFilter.SHOW_TEXT);
   while(text.nextNode()){
    if(!text.currentNode.parentElement?.closest('code,pre,a'))count+=(text.currentNode.data.match(/\[\[[^\[\]\n]{1,120}\]\]/g)||[]).length;
   }
   if(count>50){
    e.preventDefault();window.__documentSubmitting=false;
    state.textContent='每篇正文最多插入 50 个引用，请精简后重试。';state.dataset.dirty='true';return;
   }
   if(htmlInput.value)htmlInput.value=draft.innerHTML;
  }
  if((!htmlInput.value&&source.value.length>40000)||htmlInput.value.length>120000){e.preventDefault();state.textContent='正文过长，请精简后再保存';state.dataset.dirty='true';if(!plainMode)editor.commands.focus();else source.focus();}else{window.__documentSubmitting=true;}});
 const pruneImages=note?()=>{}:mountTools({editor,toolbar,form,button,state,isPlain:()=>plainMode,setClean:()=>{dirty=false;}});
 preview?.remove();
 delete document.documentElement.dataset.editorLoading;
}
if(form){
addEventListener('pageshow',()=>{window.__documentSubmitting=false;});
document.addEventListener('keydown',e=>{if(!e.isComposing&&!document.querySelector('dialog[open]')&&(e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='s'&&form&&save){e.preventDefault();form.requestSubmit(save);}});
window.addEventListener('beforeunload',e=>{if(dirty&&!window.__documentSubmitting){e.preventDefault();e.returnValue='';}});
}
