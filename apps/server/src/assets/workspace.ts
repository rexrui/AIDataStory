import {splitTags} from './assist.js';
import type {Asset} from './store.js';
import {esc} from '../identity/views.js';
import {types} from './model.js';
export const icon=(id:string)=>`<img alt="" src="/atlas-media/${id}.png">`;
export const label=(id:string)=>id==='ai_app'?'App':types[id as keyof typeof types]||'';
export const topicLabel=(name?:string|null)=>`<span class="asset-topic">${esc(name||'未分类')}</span>`;
export function workspace(list:Asset[],f:{q:string;status:string;type:string;sort:string;topic_id:string},topics:string[][],statuses:string[][],csrf:string,removed:boolean,drafts=''){
 const link=(type:string)=>'/workspace?'+esc(new URLSearchParams({...f,type}).toString());
 const options=(pairs:string[][],val:string)=>pairs.map(([v,n])=>`<option value="${esc(v)}"${v===val?' selected':''}>${esc(n)}</option>`).join('');
 const active=Boolean(f.type||f.q||f.status||f.topic_id);
 return `<div class="atlas-space"><div class="atlas-scroll">${drafts}<div class="atlas-hero">${icon('orbit')}<div><h1>我的资产</h1><p>记录、整理和复用你的 AI 资产。</p></div><a class="primary" href="/workspace/new">＋ 新建资产</a></div>
 <div class="atlas-layout"><nav class="atlas-nav" aria-label="资产范围">${['',...Object.keys(types)].map(t=>`<a href="${link(t)}" ${f.type===t?'aria-current="page"':''}>${t?icon(label(t)):'<span>▤</span>'}${label(t)||'全部资产'}</a>`).join('')}<a href="/favorites">☆　我的收藏</a><details><summary>更多工具</summary><a href="/moderation-notices">治理结果</a><a href="/settings/tokens">CLI 授权</a></details></nav>
 <div class="atlas-library">${removed?'<p role="status">资产已删除，记录仅管理员可查。</p>':''}<form class="atlas-filter" action="/workspace" role="search"><input type="hidden" name="type" value="${esc(f.type)}"><input type="search" aria-label="搜索我的资产" name="q" value="${esc(f.q)}" placeholder="搜索名称、正文或附件" maxlength="100"><select name="topic_id" aria-label="主题">${options(topics,f.topic_id)}</select><select aria-label="状态" name="status">${options(statuses,f.status)}</select><select name="sort" aria-label="排序">${options([['recent','最近更新'],['old','最早更新'],['name','名称排序']],f.sort)}</select><button>筛选</button></form>
 ${active?`<p role="status">筛选结果：${list.length} 条　${list.length?'<a href="/workspace">清除筛选</a>':''}</p>`:''}
 <div class="catalog-grid catalog-heading"><span>资产名称</span><span>资产说明</span><span>主题类型</span><span>标签</span><span>资产类型</span><span>资产状态</span><span>更新时间</span><span>操作</span></div>
 ${list.map(a=>{
  const s=a.deleted_at?'deleted':a.hidden_at?'hidden':a.published_revision_id?'public':a.working_status;
  const st=statuses.find(([v])=>v===s)?.[1]||s;
  const title=esc(a.content.title||'未命名资产'),summary=esc(a.content.summary||'暂无说明');
  const tags=splitTags(a.content.tags||'');
  const from=encodeURIComponent(active||f.sort!=='recent'?'/workspace?'+new URLSearchParams(f):'/workspace');
  return `<div class="catalog-grid catalog-entry atlas-row">
   <div class="catalog-name"><div class="atlas-info">${icon(label(a.type))}</div><a class="atlas-title" title="${title}" href="/workspace/${a.id}?read=1&amp;from=${from}">${title}</a></div>
   <div class="catalog-description" title="${summary}">${summary}</div>
   <div class="catalog-topic">${topicLabel(a.topic_name)}</div>
   <div class="catalog-tags" title="${esc(tags.join('、'))}">${tags.slice(0,3).map(t=>`<span>${esc(t)}</span>`).join('')||'—'}${tags.length>3?`<span>+${tags.length-3}</span>`:''}</div>
   <div class="catalog-type">${label(a.type)}</div>
   <div class="catalog-state" data-state="${s}">${esc(st)}${s==='public'&&a.working_revision_id!==a.published_revision_id?' · 有修改':''}</div>
   <time>${esc(a.updated||'—')}</time>
   <a class="atlas-edit catalog-actions" href="/workspace/${a.id}">${s==='deleted'?'查看并恢复':'编辑'}</a>
  </div>`;
 }).join('')}
 ${list.length?'':`<div class="studio-empty"><h3>${active?'没有符合条件的资产':'还没有资产'}</h3><a href="${active?'/workspace':'/workspace/new'}">${active?'清除筛选':'创建第一条资产'}</a></div>`}${list.length===100?'<p>当前显示前 100 条，可用搜索与筛选缩小范围。</p>':''}
 </div></div></div><form class="atlas-capture" method="post" action="/workspace/capture"><input type="hidden" name="csrf" value="${esc(csrf)}"><div><label for="atlas-note">✦ AI<span> 快速记录</span></label><select name="type" aria-label="记录为哪类资产">${options(Object.keys(types).map(k=>[k,label(k)]),f.type||'prompt')}</select></div><textarea id="atlas-note" name="note" required maxlength="4000" rows="1" placeholder="描述一个想法，或粘贴一段笔记…"></textarea><button aria-label="整理笔记" title="发送至火山方舟并整理">↑</button></form></div>`;
}
