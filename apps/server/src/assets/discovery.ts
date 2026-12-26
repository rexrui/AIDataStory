import {help} from '../knowledge/views.js';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import type { Asset } from './store.js';
import type { Topic } from '../discovery/store.js';

const styles=['tokens','app','workbench','account','controls'];
export const productStyles=styles.map(name=>`<link rel="stylesheet" href="/product-${name}.css">`).join('');

export function registerProductAssets(app:FastifyInstance){
  const serve=(url:string,file:string)=>{
    const path=new URL('../../../web/'+file,import.meta.url);
    const type=file.endsWith('.css')?'text/css':'text/javascript';
    app.get(url,async(_req,reply)=>reply.type(type).send(await readFile(path)));
  };
  for(const name of styles){
    serve('/product-'+name+'.css','product-'+name+'.css');
    serve('/prototype/styles/'+name+'.css','product-'+name+'.css');
  }
  for(const name of ['asset-topology','asset-focus','product-discovery','list-tail','page-list']){
    serve('/'+name+'.mjs',name+'.mjs');
  }
  for(const name of ['atlas','state','compact-select','motion','views']){
    serve('/discovery-'+name+'.mjs','discovery-'+name+'.mjs');
    serve('/prototype/src/'+name+'.mjs','discovery-'+name+'.mjs');
  }
  serve('/prototype/src/graph.mjs','asset-topology.mjs');
  for(const name of ['geometry','nebula','search']){
    serve('/prototype/src/'+name+'.mjs','discovery-'+name+'.mjs');
  }
  // Cached discovery entry modules import buildCatalog only for the five original layouts.
  serve('/prototype/src/data.mjs','discovery-compat.mjs');
}

function scriptData(value:unknown){return JSON.stringify(value).replace(/</g,'\\u003c');}

export function discoveryView(assets:ReturnType<typeof discoveryData>,fallback:string,context:{
  topics:Topic[];total:number;next:string|null;mixed:boolean;canRecover:boolean;onlyDeleted:boolean;
  tabs:string;notice:string;account:string;query?:string;search?:unknown;
}){
  const {topics,total,next,mixed,canRecover,onlyDeleted,tabs,notice,account}=context;
  const params=new URLSearchParams(context.query);
  if(next)params.set('cursor',next);
  const scope=mixed?'可见':'公开';
  return `<section id="discovery"><div class="searchbar">
  <form id="search-form" role="search">
   <label class="type-field"><span class="sr-only">资产类型</span><select id="asset-type" aria-label="资产类型"><option value="">全部类型</option><option>Prompt</option><option>Skill</option><option>Tool</option><optgroup label="Tool 子类型"><option value="Tool:MCP Server">Tool · MCP Server</option><option value="Tool:API">Tool · API</option><option value="Tool:CLI">Tool · CLI</option><option value="Tool:插件">Tool · 插件</option><option value="Tool:其他">Tool · 其他</option></optgroup><option>Agent</option><option>AI App</option></select></label>
   <div class="input-field"><span aria-hidden="true">⌕</span><span class="sr-only">${mixed?'搜索可见资产':'搜索公开资产'}</span><input id="search-input" maxlength="200" placeholder="搜索资产、子文档或已解析附件" autocomplete="off" aria-label="搜索资产"></div>
   <button class="primary search-submit" type="submit">搜索 <span aria-hidden="true">↗</span></button>
  </form>
  <div id="search-modes" role="radiogroup" aria-label="检索模式" aria-describedby="mode-hint">
   <label><input type="radio" name="search-mode" value="" checked>综合</label>
   <label><input type="radio" id="full-mode" name="search-mode" value="fulltext">全文</label>
   <label><input type="radio" name="search-mode" value="semantic" id="semantic-mode">语义</label>
  </div>
  <div class="view-switch" role="group" aria-label="结果视图"><button id="graph-view" aria-pressed="true">星图</button><button id="list-view" aria-pressed="false">列表</button></div>
 </div>
 <div id="mode-hint">综合包含子文档与已解析附件，全文匹配标题和正文原词，语义查找意思相近的内容。</div>
 <div id="semantic-notice" hidden><span role="status">语义检索暂不可用，已用全文检索</span> <button class="secondary" id="retry-semantic">重试语义</button></div>
 <div class="discovery-filters">${tabs}${notice}<div class="contextbar" data-account="${account}"><div id="context"></div><div class="context-actions"><label><span class="sr-only">筛选主题</span><select id="topic-filter" aria-label="筛选主题"><option value="">全部主题</option></select></label><label class="tag-filter"><span class="sr-only">筛选标签</span><input id="tag-filter" form="search-form" placeholder="标签" maxlength="80"></label>${canRecover?`<button id="deleted-filter" type="button" class="atlas-recovery-filter" aria-pressed="${onlyDeleted}">仅看已删除</button>`:''}<span id="status" role="status" aria-live="polite"></span><button id="reset-query">重置筛选</button></div></div></div>
 <div id="results" tabindex="-1">
  <div id="graph-panel" class="graph-panel">
   <div class="map-intro"><h1>资产宇宙</h1><p>拖动旋转 · 滚轮缩放 · 选择星点探索关联</p></div>
   <canvas id="universe" aria-label="${scope}资产星图，可用列表视图访问所有资产" role="img"></canvas>
   <div id="graph-labels"></div>
   <div class="map-tools" role="group" aria-label="星图缩放"><button id="zoom-out" aria-label="缩小星图">−</button><output id="zoom-value" title="相对于全景的缩放比例" aria-live="off">100%</output><button id="zoom-in" aria-label="放大星图">＋</button><span></span><button id="fit-view">全景</button><button id="more-points" hidden>更多星点</button></div>
   <div class="map-caption"><span class="legend-dot"></span> ${mixed?'仅显示有权查看的资产 · 私有和草稿仅自己可见':'每个星点对应一条公开资产'}</div>
  </div>
  <section id="list-panel" class="list-panel" hidden aria-label="${scope}资产列表"><div class="list-heading"><div><span class="eyebrow">DISCOVER & REUSE</span><h1>发现可复用的 AI 资产</h1><p id="list-summary" class="list-summary" aria-live="polite"></p></div><div class="list-sort-wrap"><label>排序 <select id="list-sort" aria-label="排序"><option value="relevance">默认顺序</option><option value="updated">最近更新</option><option value="title">名称</option></select></label></div></div><div id="asset-list"></div><div id="more-results"></div></section>
  <aside id="inspector" class="inspector" aria-label="资产与关联" tabindex="-1" hidden><div data-center></div><header><strong>直接关联</strong>${help}</header><section data-connections aria-live="polite"></section></aside>
  <section id="empty-state" class="empty-state" hidden><span aria-hidden="true">⌕</span><h2>未找到匹配资产</h2><p>试试更简短的关键词，或清除类型与主题筛选。</p><button id="try-fulltext" class="secondary" hidden>试试全文检索</button> <button class="primary" data-clear>清除筛选</button></section>
 </div>
 <footer class="demo-footer"><a href="/">← 宣传首页</a><span>${mixed?'AIDataStory · 当前可见资产':'AIDataStory · 公开资产'}</span></footer>
</section>
<script id="discover-data" type="application/json">${scriptData(assets)}</script>
<script id="discover-context" type="application/json">${scriptData({topics,total,next,mixed,canRecover,onlyDeleted,search:context.search})}</script>
<noscript><section class="list-panel">${fallback}${next?'<a rel="next" href="/discover?'+params.toString().replaceAll('&','&amp;')+'">下一页</a>':''}</section></noscript>`;
}
export const discoveryData=(items:readonly {id:string;type:string;content:Asset['content'];author:string;updated:string;topic_name?:string|null;visibility?:string;modified?:boolean;mine?:boolean;revision?:string;team_revision?:string|null;matched_fields?:string[];snippet?:string}[])=>items.map(({id,type,content,author,updated,topic_name,visibility,mine,modified,revision,team_revision,matched_fields,snippet})=>({revision_id:revision,...(mine&&team_revision?{team_revision}:{}),...(matched_fields?{matched_fields,snippet}:{}),id,type,title:content.title,summary:content.summary,topic:topic_name===null&&(mine||visibility==='deleted')?'__unassigned':content.topic,tags:content.tags,subtype:content.subtype,author,updated,visibility:visibility??'public',mine:!!mine,modified:!!modified}));
