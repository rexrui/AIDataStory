import {readMarkdown} from './markdown-renderer.mjs';
import sanitizeHtml from 'sanitize-html';
import {decodeHTML} from 'entities';

export const richLimit=120000;
const options:sanitizeHtml.IOptions={
 allowedTags:['p','br','h1','h2','h3','h4','h5','h6','strong','b','em','i','u','s','del','ul','ol','li','blockquote','pre','code','hr','a','table','thead','tbody','tr','td','th','img'],
 allowedAttributes:{img:['data-file','data-size'],a:['href','title','target','rel'],td:['colspan','rowspan'],th:['colspan','rowspan'],ol:['start']},
 allowedSchemes:['https','http','mailto'],allowProtocolRelative:false,
 exclusiveFilter:frame=>frame.tag==='img'&&!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(frame.attribs['data-file']??''),
 transformTags:{img:(_tag,attrs)=>({tagName:'img',attribs:{'data-file':attrs['data-file']||'','data-size':/^(25|50|75|100)$/.test(attrs['data-size'])?attrs['data-size']:'100'}}),a:(_tag,attrs)=>({tagName:'a',attribs:{href:attrs.href||'',target:'_blank',rel:'noopener noreferrer'}}),
  td:cell('td'),th:cell('th')},
};
function cell(tagName:string){return (_tag:string,attrs:Record<string,string>)=>({tagName,attribs:Object.fromEntries(['colspan','rowspan'].flatMap(k=>/^\d{1,2}$/.test(attrs[k]||'')&&Number(attrs[k])>0?[[k,attrs[k]]]:[]))});}
export function cleanRich(html:string):string{
 if(html.length>richLimit)throw Object.assign(new Error('Rich content length exceeds limit'),{statusCode:413});
 return sanitizeHtml(html,options);
}
export function richText(html:string):string{
 return renderedText(cleanRich(html));
}
// Authorized labels can expand past the write limit after sanitization.
export function renderedText(html:string):string{
 const safe=html.replace(/<br\s*\/?>/gi,'\n').replace(/<\/(?:p|h[1-6]|li|pre|blockquote|tr)>/gi,'\n').replace(/<\/(?:td|th)>/gi,'\t');
 return decodeHTML(sanitizeHtml(safe,{allowedTags:[],allowedAttributes:{}})).replace(/\t\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim();
}
type Body={body?:string;bodyHtml?:string};
export function readingBody(content:Body):{html:string;markdown?:string}{
 // Only text and plain paragraph wrappers are candidates. Never flatten
 // rich marks, code, images or permission-resolved reference labels.
 const rich=content.bodyHtml?sanitizeHtml(content.bodyHtml,options):'';
 if(rich&&/<(?!\/?p>|br\s*\/?>)/i.test(rich))return {html:rich};
 const source=rich?decodeHTML(rich.replace(/<p>/gi,'').replace(/<br\s*\/?>|<\/p>/gi,'\n').replace(/\n$/,'')):content.body||'';
 if(source.length<=40000){
  const html=readMarkdown(source);
  if(html&&html.length<=richLimit*2)return {html:sanitizeHtml(html,options),markdown:source};
 }
 return {html:rich||'<p class="document-plain">'+escapeText(source)+'</p>'};
}
export function renderBody(content:Body):string{
 return readingBody(content).html;
}
export const escapeText=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
