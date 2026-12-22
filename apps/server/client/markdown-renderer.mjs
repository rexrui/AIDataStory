import MarkdownIt from 'markdown-it';

import {referencePath} from './reference-path.mjs';
export function safeLink(href){
 if(referencePath(href))return true;
 try{
  const url=new URL(href);
  return ['https:','http:','mailto:'].includes(url.protocol)&&!url.username&&!url.password;
 }catch{return false;}
}
export function rendererFor(){
const md=new MarkdownIt({html:false,breaks:true});
md.validateLink=href=>safeLink(href)||/^#image-[a-f\d-]+$/i.test(href);
md.renderer.rules.link_open=(tokens,i,options,env,renderer)=>{
 const token=tokens[i];
 if(!safeLink(token.attrGet('href')))return '<a>';
 token.attrSet('target','_blank');
 token.attrSet('rel','noopener noreferrer');
 return renderer.renderToken(tokens,i,options);
};
// The Markdown carries a local reference only. Never load a URL from the draft itself.
md.renderer.rules.image=(tokens,i,options,{images,preview,remaining})=>{
 const token=tokens[i],ref=token.attrGet('src'),image=images?.get(ref);
 if(!image)return md.utils.escapeHtml(token.content||'［图片未载入］');
 if(remaining?.has(ref)){
  const count=remaining.get(ref);
  if(count===1)remaining.delete(ref);
  else remaining.set(ref,count-1);
 }
 const {id,size,src}=image;
 const path=preview&&src?' src="'+md.utils.escapeHtml(src)+'"':'';
 return '<img data-file="'+id+'" data-size="'+size+'" alt="正文图片"'+path+'>';
};
return md;
}

let reader;
// Do not turn raw paths into links. Internal links use the authorized rich-body path.
export function readMarkdown(source){
 if(!reader){
  reader=rendererFor();
  reader.validateLink=href=>!referencePath(href)&&safeLink(href);
 }
 const env={};
 const tokens=reader.parse(source,env);
 // Keep ordinary prompts (including indentation, newlines and underscores) literal.
 const structured=tokens.some(t=>['heading_open','bullet_list_open','ordered_list_open','table_open','blockquote_open','fence','hr'].includes(t.type)
  ||t.children?.some(c=>['strong_open','em_open','s_open','link_open','code_inline'].includes(c.type)));
 if(!structured)return;
 return reader.renderer.render(tokens,reader.options,env);
}
