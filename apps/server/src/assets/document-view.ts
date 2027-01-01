import {fileList,types,subtypes,type AssetType,type Content} from './model.js';
import type {Asset} from './store.js';
import {tabs,materialPane} from './material-view.js';
import {relationPanel,type Knowledge} from '../knowledge/views.js';
import {esc} from '../identity/views.js';
import {readingBody} from './rich-content.js';

import {builtinOrigins,builtinPaths,isRegisteredHtml,retiredHome} from './experience-package.js';

export type Reader={edit?:string;modified?:boolean;state?:string;teamCopy?:string;experience?:string;internal?:boolean};
export function documentDetail(type:AssetType,c:Content,fileUrl:string|undefined,a:Asset|undefined,back:string,topic:string,previewId?:string,knowledge?:Knowledge,reader?:Reader){
 const metadata:Array<[string,string]>=[['目标',c.goal],['适用人群',c.audience],['工作流程',c.workflow],['能力边界',c.bounds],['工具类型',Object.hasOwn(subtypes,c.subtype)?subtypes[c.subtype as keyof typeof subtypes]:''],['权限说明',c.permissions],['依赖',c.dependencies],['风险提示',c.risks]];
 const details=metadata.filter(([,v])=>v);
 const list=fileList(c),file=list[0];
 const prefix=fileUrl?.slice(0,fileUrl.lastIndexOf('/')+1);
 const {html,markdown}=readingBody(c);
 const body=html.replace(/<img\b[^>]*>/g,tag=>{
  const id=tag.match(/data-file="([^"]+)"/)?.[1];
  if(!id||!list.some(f=>f.id===id))return '';
  if(previewId)return tag.replace('<img','<img alt="正文插图" src="/workspace/media/'+esc(previewId)+'/'+id+'"');
  return prefix?tag.replace('<img','<img alt="正文插图" loading="lazy" src="'+esc(prefix+id+'/image')+'"'):'<span>〔正文图片〕</span>';
 });
 const source=/^https?:\/\//i.test(c.source)&&URL.canParse(c.source)?`<a href="${esc(c.source)}" rel="noopener noreferrer" target="_blank">${esc(new URL(c.source).hostname)} ↗</a>`:esc(c.source||'未填写');
 const hasBody=Boolean(c.body?.trim()||body.includes('<img')||body.includes('〔正文图片〕'));
 const trackedCopy=reader?.teamCopy||a&&(type==='prompt'||type==='skill');
 const copy=!hasBody?'':trackedCopy
  ?`<button type="button" class="doc-action" data-copy-source="${esc(reader?.teamCopy??'/assets/'+a?.id+'/copy')}"${reader?.teamCopy?' data-team':''}>复制正文</button>`
  :'<button class="doc-action" type="button" data-document-copy>复制正文</button>';
 const tags=(c.tags||'').split(/[,，、]/).map(t=>t.trim()).filter(Boolean);
 const properties=tags.length||c.source;
 const navigation=tabs(c,knowledge);
 const link=c.url&&/^https?:\/\//i.test(c.url)&&URL.canParse(c.url)&&!new URL(c.url).username&&!new URL(c.url).password;
 // A source is normally attribution only. This published Skill has a registered workbench.
 const registeredSource=type==='skill'&&a?.id==='4ebb77aa-f745-4c54-81a3-692f70c7491e'&&
   a.published_revision_id&&!c.url&&!c.experience&&c.source==='https://iceblueai.com/skills/RexHua/video-remix/';
 const retired=link&&builtinOrigins.has(new URL(c.url).origin)&&[retiredHome,retiredHome+'index.html'].includes(new URL(c.url).pathname);
 const entry=reader?.experience||(link&&!retired?c.url:registeredSource?c.source:'');
 const internal=reader?.experience||reader?.internal||isRegisteredHtml(entry,builtinOrigins,builtinPaths);
 const backLabel=back.startsWith('/workspace')?'我的资产':back.startsWith('/authors/')?'作者页':back.startsWith('/favorites')?'我的收藏':back.startsWith('/discover')?'发现':'列表';

 return `<article class="document-reader" data-document-reader>
 ${a||reader?`<div class="document-reading-top"><a class="detail-back" href="${esc(back)}">← 返回${backLabel}</a></div>`:''}
 <div class="document-layout">
  <aside class="document-outline"><span>本页目录</span><nav aria-label="文档目录">
   <a href="#document-top" aria-current="location">概览</a>
   ${hasBody?'<a href="#document-body">资产正文</a>':''}
   ${details.map(([name],i)=>`<a href="#document-section-${i}">${esc(name)}</a>`).join('')}
   ${properties?'<a href="#document-properties">标签与来源</a>':''}
  </nav></aside>
  <div class="document-paper">
   <header class="document-title" id="document-top">
    <div class="document-overline"><span class="document-kind">${types[type]}</span><span>${esc(topic||'未分类')}</span><span>${esc(reader?.state??(a?'已发布版':'工作版本'))}${a?.published_revision_id?' · 修订 '+esc(a.published_revision_id.slice(0,8)):''}</span>${reader?.modified?'<span class="doc-modified">有未发布修改</span>':''}</div>
    <h1>${esc(c.title||'未命名资产')}</h1>
    ${c.summary?`<p class="document-summary">${esc(c.summary)}</p>`:''}
    <div class="document-byline">
     ${a?`<a href="/authors/${esc(a.owner||'')}">${esc(a.author||'作者')} ↗</a>${a.updated?`<span>更新于 ${esc(String(a.updated).slice(0,10))}</span>`:''}`:''}
     ${hasBody?`<span>${c.body.replace(/\s/g,'').length.toLocaleString('zh-CN')} 字</span>`:''}

     ${entry?`<a class="doc-action" href="${esc(entry)}" target="_blank" rel="noopener noreferrer">${internal?'在线体验':'外部入口'} ↗</a>`:''}
     ${copy}
     ${reader?.edit?`<a class="doc-action doc-edit" href="/workspace/${esc(reader.edit)}">编辑资产</a>`:''}
     ${markdown&&!trackedCopy?'<template data-markdown-source>'+esc(markdown)+'</template>':''}
    </div><small ${trackedCopy?'data-copy-status':'data-document-copy-status'} role="status"></small>
   </header>
   ${navigation}
   <div id="asset-body" data-pane="body"${navigation?' role="tabpanel" aria-labelledby="tab-body"':''}>
   ${hasBody?`<section id="document-body" class="document-section"><div class="document-prose" data-document-body>${body}</div></section>`:!details.length&&!file&&!link?'<p class="document-empty">还没有正文。</p>':''}
   ${details.map(([name,value],i)=>`<section id="document-section-${i}" class="document-section"><h2>${esc(name)}</h2><div class="document-text">${esc(value)}</div></section>`).join('')}
   ${properties?`<section id="document-properties" class="document-section document-properties"><h2>标签与来源</h2><div class="document-tags">${tags.map(t=>`<span>${esc(t)}</span>`).join('')}</div>${c.source?`<p>来源　${source}</p>`:''}</section>`:''}
  </div>
  ${materialPane(c,knowledge,undefined,prefix)}
  ${relationPanel(knowledge)}
  </div>
 </div></article><script type="module" src="/document-reader.mjs"></script>`;
}
