import {referencePath,idPattern} from './reference-path.mjs';
import {rendererFor,safeLink} from './markdown-renderer.mjs';
import TurndownService from 'turndown';


const markdownLimit=40000,htmlLimit=120000;
const lengthNotice='Markdown 长度最多 4 万字符，转换后的正文最多 12 万字符。';
const markdownRenderer=rendererFor();
// Ask the Markdown parser whether a link inserted here really is a link.
// An unfinished inline code span is still plain text until its closing ticks.
function acceptsReference(value,end){
 const before=value.slice(0,end-2);
 if(before.endsWith('!'))return false;
 let ticks=0;
 for(const [run] of before.slice(before.lastIndexOf('\n\n')+1).matchAll(/(?<!\\)\x60+/g)){
  if(!ticks)ticks=run.length;
  else if(ticks===run.length)ticks=0;
 }
 if(ticks)return false;
 const probe='/assets/'+crypto.randomUUID();
 const tokens=markdownRenderer.parse(before+'[引用]('+probe+')'+value.slice(end),{});
 return tokens.some(t=>t.children?.some(c=>c.type==='link_open'&&c.attrGet('href')===probe));
}
function unsafeReference(token){
 const raw=/(?:^|[^\w.])\/(?:assets|workspace)\/[\da-f-]{36}/i;
 if(token.type==='inline')return token.children.some(unsafeReference);
 if(token.type==='image'&&referencePath(token.attrGet('src')))return true;
 const origin=globalThis.location?.origin;
 return raw.test(origin?token.content.replaceAll(origin,''):token.content);
}
export function toHTML(markdown,images,preview=false){
 return markdownRenderer.render(markdown,{images,preview});
}
function prepareDraft(value,images){
 if(value.length>markdownLimit)return;
 // Count actual image tokens: a reference inside a code block restores nothing.
 const remaining=new Map(Array.from(images,([ref,image])=>[ref,image.count]));
 const env={images,remaining};
 const tokens=markdownRenderer.parse(value,env);
 if(tokens.some(unsafeReference))return {invalidReference:true};
 const html=markdownRenderer.renderer.render(tokens,markdownRenderer.options,env);
 if(html.length<=htmlLimit)return {html,missing:remaining.size>0};
}

export function draftFromHTML(html,{lineParagraphs=false}={}){
 const images=new Map();
 let lossy=false;
 const service=new TurndownService({
  headingStyle:'atx',codeBlockStyle:'fenced',bulletListMarker:'-',emDelimiter:'*',
  defaultReplacement(content,node){
   if(!['TBODY','THEAD','COLGROUP','COL'].includes(node.nodeName))lossy=true;
   return content;
  }
 });
 const escape=service.escape.bind(service);
 service.escape=text=>escape(text).replace(/[&~<]/g,ch=>'\\'+ch);
 service.addRule('strike',{filter:['s','del'],replacement:text=>'~~'+text+'~~'});
 service.addRule('invalid-link',{
  filter:node=>node.nodeName==='A'&&!safeLink(node.getAttribute('href')),
  replacement(text){lossy=true;return text;}
 });
 service.addRule('asset-reference',{
  filter:node=>node.nodeName==='A'&&!!referencePath(node.getAttribute('href')),
  replacement:(text,node)=>'['+text+']('+referencePath(node.getAttribute('href'))+')'
 });
 service.addRule('image',{filter:'img',replacement(_,node){
  const id=node.getAttribute('data-file'),size=node.getAttribute('data-size')||'100';
  if(!idPattern.test(id)||!['25','50','75','100'].includes(size)){
   lossy=true;
   return '［图片无法转换］';
  }
  const ref='#image-'+id+'-'+size,src=node.getAttribute('src')||'';
  const count=(images.get(ref)?.count||0)+1;
  images.set(ref,{id,size,count,src:/^\/workspace\/media\/[\w-]+\/[\w-]+$/.test(src)?src:''});
  return '\n\n![正文图片]('+ref+')\n\n';
 }});
 service.addRule('cell',{filter:['td','th'],replacement(text,node){
  if(Number(node.getAttribute('colspan'))>1||Number(node.getAttribute('rowspan'))>1||text.trim().includes('\n'))lossy=true;
  return '| '+text.trim().replace(/\n+/g,' ').replaceAll('|','\\|')+' ';
 }});
 service.addRule('row',{filter:'tr',replacement(text,node){
  const first=node.closest('table').querySelector('tr')===node;
  const cells=Array.from(node.children);
  if(cells.some(cell=>first!==(cell.nodeName==='TH')))lossy=true;
  return text+'|\n'+(first?'| --- '.repeat(cells.length)+'|\n':'');
 }});
 service.addRule('table',{filter:'table',replacement(text,node){
  if(node.querySelector('[colwidth],col[width]')||
   Array.from(node.querySelectorAll('col[style]')).some(col=>/(?:^|;)\s*width\s*:/i.test(col.getAttribute('style'))))lossy=true;
  return '\n\n'+text.trim()+'\n\n';
 }});
 // Turndown collapses whitespace *before* its text rules. The input is
 // serialized editor HTML. Protect only text runs, never tag attributes.
 // For a plain-line document each paragraph boundary is exactly one LF.
 const runs=[];
 const prefix='\uE000'+crypto.randomUUID().replaceAll('-','');
 const hold=value=>prefix+runs.push(value)+'\uE001';
 const protectedHTML=html.replace(/<[^>]*>|[ \t]{2,}|\t/g,value=>value.startsWith('<')?value:hold(value));
 const input=lineParagraphs?protectedHTML.replaceAll('</p><p>',()=>hold('\n')):protectedHTML;
 const markdown=service.turndown(input).replace(new RegExp(prefix+'(\\d+)\uE001','g'),(_,index)=>runs[index-1]);
 return {markdown,images,lossy};
}
export function mountMarkdown({editor,toolbar,form,button,getSource}){
 const personal=form.hasAttribute('data-note');
 const dialog=document.createElement('dialog');
 dialog.className='md-desk';dialog.setAttribute('aria-label','Markdown');
 dialog.innerHTML='<header><strong>Markdown</strong></header><textarea aria-label="Markdown 源文" spellcheck="false"></textarea><article class="document-prose" hidden></article><p role="status"></p><footer></footer>';
 document.body.append(dialog);
 const source=dialog.querySelector('textarea'),preview=dialog.querySelector('article'),notice=dialog.querySelector('p');
 source.maxLength=markdownLimit;
 source.oninput=()=>{
  const end=source.selectionStart;
  if(source.value.slice(end-2,end)!=='[['||!acceptsReference(source.value,end))return;
  document.dispatchEvent(new CustomEvent('knowledge-pick',{detail:hit=>{
   const title=hit.title.replace(/[\\[\]_*\x60~<>]/g,ch=>'\\'+ch);
   source.setRangeText('['+title+']('+hit.href+')',end-2,end,'end');
   source.focus();
  }}));
 };
 let draft;
 const switchView=editing=>{
  source.hidden=!editing;preview.hidden=editing;
  toggle.textContent=editing?'预览':'编辑';toggle.setAttribute('aria-label',toggle.textContent);
  if(!editing)preview.innerHTML=toHTML(source.value,draft.images,true);
  else source.focus();
 };
 const toggle=button('预览','预览',()=>switchView(source.hidden));
 const note=()=>{notice.textContent=(draft.lossy?'原文包含 Markdown 无法完整表达的格式。应用前请检查预览。':personal?'应用后替换正文。请保留引用链接。':'仅应用后替换正文。图片引用只在本资产中有效。')+'最多 4 万字符。';};
 const close=()=>{if(source.value===draft.markdown||confirm('放弃尚未应用的 Markdown 修改？'))dialog.close();};
 dialog.oncancel=e=>{e.preventDefault();close();};
 dialog.querySelector('header').append(toggle,button('关闭','关闭',close));
 const importFile=document.createElement('input');
 importFile.type='file';importFile.accept='.md,.markdown';importFile.hidden=true;
 importFile.onchange=async()=>{
  const f=importFile.files[0];importFile.value='';
  if(!f)return;
  if(f.size>markdownLimit*4){notice.textContent=lengthNotice;return;}
  try{
   const value=await f.text();
   if(value.includes('\0'))throw Error();
   if(!prepareDraft(value,draft.images)){notice.textContent=lengthNotice;return;}
   if(source.value!==draft.markdown&&!confirm('替换窗口中的 Markdown？'))return;
   source.value=value;switchView(true);note();
  }catch{notice.textContent='请检查文件编码与长度。';}
 };
 dialog.querySelector('footer').append(button('导入 Markdown','导入 .md',()=>importFile.click()),
 button('复制 Markdown','复制',async()=>{
  try{await navigator.clipboard.writeText(source.value);notice.textContent='Markdown 已复制';}
  catch{switchView(true);source.select();notice.textContent='请使用系统复制快捷键';}
 }),button('下载 Markdown','下载 .md',()=>{
  const a=document.createElement('a');
  a.download=(form.elements.title.value.trim().slice(0,60)||'document')+'.md';
  a.href=URL.createObjectURL(new Blob([source.value],{type:'text/markdown;charset=utf-8'}));a.click();
  setTimeout(()=>URL.revokeObjectURL(a.href),1000);
 }),button('应用到正文','应用到正文',()=>{
  if(source.value!==draft.markdown){
   const result=prepareDraft(source.value,draft.images);
   if(!result){notice.textContent=lengthNotice;return;}
   if(result.invalidReference){notice.textContent='引用不能作为代码、图片或纯文本应用，请恢复链接或移除引用。';return;}
   const warning=(result.missing?'原有图片引用缺失或无效，应用后会丢失图片。':'')+(draft.lossy?'部分原有格式会改变。':'');
   if(warning&&!confirm(warning+'仍要应用？'))return;
   editor.commands.setContent(result.html.replace(/<br>\n/g,'<br>'),{parseOptions:{preserveWhitespace:true}});
  }
  dialog.close();editor.commands.focus();
 }));
 const open=button('Markdown','Markdown',()=>{
  const original=getSource?.();
  draft=original===undefined?draftFromHTML(editor.getHTML()):{markdown:original,images:new Map(),lossy:false};
  source.value=draft.markdown;note();dialog.showModal();switchView(true);
 });
 toolbar.insertBefore(open,toolbar.children[1]);
 form.addEventListener('submit',event=>{if(dialog.open)event.preventDefault();},true);
 window.addEventListener('beforeunload',event=>{
  if(dialog.open&&draft.markdown!==source.value){event.preventDefault();event.returnValue='';}
 });
 return open;
}
