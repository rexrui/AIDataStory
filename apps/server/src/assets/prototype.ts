import {chart} from '../knowledge/views.js';
import type {Network} from '../knowledge/network.js';
import { readFile } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import type { Asset } from './store.js';
import type { Topic } from '../discovery/store.js';

const root=new URL('../../../../outputs/aidatastory-product-prototype/',import.meta.url);
const styleNames=['tokens.css','app.css','workbench.css','account.css','controls.css'];
const modules=['graph.mjs','atlas.mjs','data.mjs','nebula.mjs','geometry.mjs','state.mjs','search.mjs','compact-select.mjs','motion.mjs','views.mjs'];
export const productStyles=styleNames.map(name=>`<link rel="stylesheet" href="/prototype/styles/${name}">`).join('');

export function registerPrototypeAssets(app:FastifyInstance){
  app.get('/asset-topology.mjs',async(_r,p)=>p.type('text/javascript').send(await readFile(new URL('../../../web/asset-topology.mjs',import.meta.url))));
  for(const [dir,names,type] of [['styles',styleNames,'text/css'],['src',modules,'text/javascript']] as const){
    for(const name of names) app.get(`/prototype/${dir}/${name}`,async(_req,reply)=>reply.type(type).send(await readFile(new URL(`${dir}/${name}`,root))));
  }
  app.get('/product-discovery.mjs',async(_req,reply)=>reply.type('text/javascript').send(await readFile(new URL('../../../web/product-discovery.mjs',import.meta.url))));
}

let section:string|undefined;
export async function prototypeDiscovery(assets:ReturnType<typeof discoveryData>,fallback:string,topics:Topic[],total:number,next:string|null,mixed=false,canRecover=false,onlyDeleted=false,network?:Network){
  if(!section){
    const source=await readFile(new URL('index.html',root),'utf8');
    section=source.match(/<section id="discovery">[\s\S]*?(?=<section id="detail-view")/)?.[0];
    if(!section) throw new Error('Missing accepted discovery layout');
  }
  const data=JSON.stringify(assets).replace(/</g,'\\u003c');
  return section.replace('每个星点对应一条示例资产 <span class="caption-extra">· 连线为作者声明关联示例</span>',mixed?'公开与本人资产 · 私有和草稿仅自己可见':'每个星点对应一条公开资产')
    .replace('搜索公开资产、主题或用途','搜索资产、子文档或已解析附件')
    .replace('搜索公开资产',mixed?'搜索可见资产':'搜索公开资产')
    .replace('放大查看资产名称，点击星点探索详情','拖动旋转 · 滚轮缩放 · 点击资产查看详情')
    .replace('发现你的下一个好方法。','发现可复用的 AI 资产')
    .replace('</h1></div><label>排序 <select id="list-sort">','</h1><p id="list-summary" class="list-summary" aria-live="polite"></p></div><div class="list-sort-wrap"><label>排序 <select id="list-sort" aria-label="排序">')
    .replace('</select></label></div><div id="asset-list">','</select></label></div></div><div id="asset-list">')
    .replace('<button id="list-view"', '<button id="relations-view" aria-pressed="false">关系图谱</button><button id="list-view"')
    .replace('<div id="results" tabindex="-1">','<div id="results" tabindex="-1">'+chart)
    .replace('id="topic-filter"','id="topic-filter" aria-label="筛选主题"')
    .replace('id="fit-view">全景</button>','id="fit-view">全景</button><button id="more-points" hidden>更多星点</button>')
    .replace('<span id="status"',`<label class="tag-filter"><span class="sr-only">筛选标签</span><input id="tag-filter" form="search-form" placeholder="标签" maxlength="80"></label>${canRecover?`<button id="deleted-filter" type="button" class="atlas-recovery-filter" aria-pressed="${onlyDeleted}">仅看已删除</button>`:''}<span id="status"`)
    .replace('href="welcome.html"','href="/"')
    .replace('交互原型 · 全部内容为示例 · 非真实平台库存',mixed?'AIDataStory · 当前可见资产':'AIDataStory · 公开资产')
    +`<script id="discover-data" type="application/json">${data}</script><script id="discover-context" type="application/json">${JSON.stringify({topics,total,next,mixed,canRecover,onlyDeleted,network}).replace(/</g,'\\u003c')}</script><noscript><section class="list-panel">${fallback}</section></noscript>`;
}
export const discoveryData=(items:readonly {id:string;type:string;content:Asset['content'];author:string;updated:string;topic_name?:string|null;visibility?:string;mine?:boolean}[])=>items.map(({id,type,content,author,updated,topic_name,visibility,mine})=>({id,type,title:content.title,summary:content.summary,topic:topic_name===null&&(mine||visibility==='deleted')?'__unassigned':content.topic,tags:content.tags,subtype:content.subtype,author,updated,visibility:visibility??'public',mine:!!mine}));
