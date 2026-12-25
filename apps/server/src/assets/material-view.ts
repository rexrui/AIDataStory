import {smallFileBytes} from './file-limits.js';
import {esc} from '../identity/views.js';
import type {Knowledge} from '../knowledge/views.js';
import {lineage} from '../knowledge/store.js';
import {docURL} from '../knowledge/search.js';
import {fileList,type AssetType,type Content} from './model.js';

type Edit={upload:boolean;type:AssetType;access:string};
export function tabs(c:Content,k?:Knowledge,editing=false){
 const count=fileList(c).length+(c.materialViews?.length??0)+(k?.rows.length??0);
 const canEdit=editing||k?.csrf;
 if(!canEdit&&!count&&!k?.net.total)return '';
 const tab=(id:string,label:string,pane:string,n?:number)=>`<button type="button" id="tab-${id}" role="tab" aria-controls="${pane}" data-tab="${id}" aria-selected="${id==='body'}">${label}${n===undefined?'':` <span data-count="${id}">${n}</span>`}</button>`;
 return `<nav class="kb-tabs" aria-label="资产内容"><div role="tablist" aria-label="切换内容">
  ${tab('body','正文','asset-body')}
  ${count||canEdit?tab('materials','资料','document-attachment',count):''}
  ${k&&(k.net.total||k.csrf)?tab('relations','关联','asset-knowledge',k.net.total):''}
 </div>${k?.csrf?`<a aria-label="历史版本" href="/workspace/${k.id}/history">历史</a>`:''}</nav>`;
}
function documents(k?:Knowledge,editing=false){
 if(!k)return '';
 const {rows,id,csrf}=k;
 const ordered=rows.map(doc=>({doc,path:lineage(rows,doc.id).map(d=>d.title)})).sort((a,b)=>a.path.join('/').localeCompare(b.path.join('/'),'zh-CN'));
 return ordered.map(({doc,path})=>{
  const where=path.slice(0,-1).join(' / ');
  const target=editing?'target="_blank" rel="noopener"':'';
  return `<div class="kb-item" data-doc-row>
   <small>在线文档</small><div>${where?`<small>${esc(where)} /</small> `:''}<a ${target} href="${docURL(id,doc.id)}">${esc(doc.title)}</a></div>
   ${csrf?`<small>${!doc.shared?'仅自己':doc.published?'跟随资产':'跟随上级'}</small><a ${target} href="${docURL(id,doc.id)}?edit=1">编辑</a>`:''}
  </div>`;
 }).join('');
}
function menu(k?:Knowledge,edit?:Edit){
 if(!edit&&!k?.csrf)return '';
 const target=edit?'target="_blank" rel="noopener"':'';
 const path='/workspace/'+k?.id;
 const item=(key:string,label:string)=>edit?`<button type="button" data-add="${key}">${label}</button>`:`<a href="${path}?add=${key}#document-attachment">${label}</a>`;
 return `<header><h2>资料</h2><button type="button" data-menu aria-label="添加资料" aria-controls="kb-menu" aria-expanded="false">＋ 添加资料</button></header>
 <div id="kb-menu" class="kb-menu" hidden>
  ${k?`<a href="${path}/docs/new" ${target}>新建在线文档</a>`:'<small>先保存草稿，再创建在线文档。</small>'}
  ${edit&&!edit.upload?'':item('file','上传文件')}${item('asset','引用已有资产')}${item('url','添加外部链接')}
  ${edit?.upload?`<div class="kb-upload">
   <label>新附件可见性<select name="attachmentAccess" aria-label="新附件可见性"><option value="private">仅自己</option><option value="inherit"${edit.access==='inherit'?' selected':''}>跟随资产</option></select></label>
   <input aria-label="上传附件" name="attachment" type="file" multiple accept=".pdf,.ppt,.pptx,.doc,.docx,.xls,.xlsx,.md,.txt,.json,.png,.jpg,.jpeg,.webp${edit.type==='skill'?',.zip':''}">
   <small>最多 10 个文件，每个最多 100 MiB。支持 PDF、Office、图片和文本；仅预览原件。</small></div>`:''}
 </div>`;
}
export function materialPane(c:Content,k?:Knowledge,edit?:Edit,filePrefix?:string){
 const links=c.materialViews??[];
 const files=fileList(c);
 if(!edit&&!k?.csrf&&!links.length&&!files.length&&!k?.rows.length)return '';
 const index=(f:string)=>k?.indexed.find(i=>i.file_id===f);
 const fileRows=files.map(f=>{
  const item=index(f.id);
  const size=f.size<1024?f.size+' B':f.size<1048576?(f.size/1024).toFixed(1)+' KiB':(f.size/1048576).toFixed(2)+' MiB';
  const url=filePrefix&&esc(filePrefix+f.id);
  return `<div class="kb-item" data-file="${esc(f.id)}"><small>${esc(f.name.split('.').pop()?.toUpperCase()||'文件')}</small>
   <div><strong>${esc(f.name)}</strong><small>${size}${k?.csrf?' · '+(f.access?'仅自己':'跟随资产'):''}</small></div>
   ${url?`<a href="${url}/view">站内预览</a><a href="${url}">下载原件 ↓</a>`:'<small>保存后可预览与下载</small>'}
   ${k?.csrf?f.size>smallFileBytes?'<small>超过 5 MiB，不解析全文</small>':`<small role="status" data-index-status>${item?item.truncated?'已部分解析':'已可检索':'未解析'}</small><button type="button" data-index="${esc(f.id)}">${item?'重新解析':'解析附件'}</button>`:''}
  </div>`;
 }).join('');
 const rows=links.map(l=>`<div class="kb-item"><small>${esc(l.type)}</small><div><a target="_blank" rel="noopener noreferrer" href="${esc(l.href)}">${esc(l.title)}</a></div>${k?.csrf?`<small>${l.access==='private'?'仅自己':'跟随资产'}</small>`:''}</div>`).join('');
 const heading=menu(k,edit);
 return `<section id="document-attachment" class="kb kb-materials" data-pane="materials" role="tabpanel" aria-labelledby="tab-materials" ${k?.csrf?`data-id="${k.id}" data-token="${esc(k.csrf)}"`:''}>
 ${heading}
 ${edit?`<input type="hidden" name="materials" value="${esc(JSON.stringify(c.materials??[]))}">
 <small>文件和链接随资产保存。跟随资产的资料在资产公开后可见。</small>
 <div data-links="${esc(JSON.stringify(links))}">${rows}</div>
 <div data-file-list data-indexed="${esc(JSON.stringify(k?.indexed.filter(i=>files.some(f=>f.id===i.file_id))??[]))}">${fileRows}</div>`:rows+fileRows}
 ${documents(k,!!edit)}
 ${k?.csrf?'<small class="kb-privacy">解析仅用于站内检索，不会授权外部 AI 读取文件。</small>':''}
 </section>`;
}
