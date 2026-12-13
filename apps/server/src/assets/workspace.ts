import type {Asset} from './store.js';
import {esc} from '../identity/views.js';
import {types} from './model.js';
import {mark, sky, symbols} from './index-art.js';

export function workspace(list:Asset[],f:{q:string;status:string;type:string;sort:string},statuses:string[][],csrf:string,removed:boolean){
 const link=(type:string)=>'/workspace?'+esc(new URLSearchParams({...f,type}).toString());
 const options=(pairs:string[][],val:string)=>pairs.map(([v,n])=>`<option value="${esc(v)}"${v===val?' selected':''}>${esc(n)}</option>`).join('');
 const active=Boolean(f.type||f.q||f.status);
 const rows=list.map(a=>{
   const status=a.deleted_at?'deleted':a.hidden_at?'hidden':a.published_revision_id?'public':a.working_status;
   const name=statuses.find(([v])=>v===status)?.[1]||status;
   const modified=status==='public'&&a.working_revision_id!==a.published_revision_id;
   const title=esc(a.content.title||'未命名资产');
   return `<article class="atlas-row ix-line" data-kind="${a.type}">
     <span class="ix-glyph">${mark(a.type)}</span>
     <div class="ix-description">
       <h2><a href="/workspace/${a.id}?read=1&amp;from=%2Fworkspace" title="${title}">${title}</a><small>${types[a.type]}</small></h2>
       <p>${esc(a.content.summary||'')}</p>
     </div>
     <span class="ix-state" data-state="${status}">${mark(status)}${esc(name)}${modified?' · 有修改':''}</span>
     <time>${esc(a.updated||'')}</time>
     <a class="atlas-edit ix-action" href="/workspace/${a.id}">${mark('draft')}编辑</a>
   </article>`;
 }).join('');
 return `<div class="atlas-space ix-space">${symbols}
   <header class="ix-heading"><div><h1>我的资产</h1><p>${active?'筛选结果：':'当前显示 '}${list.length} 条资产${active&&list.length?'　<a href="/workspace">清除筛选</a>':''}</p></div>
     ${sky}<a class="ix-primary" href="/workspace/new">${mark('add')}新建资产</a>
   </header>
   <div class="ix-layout">
     <nav class="ix-rail" aria-label="资产范围">
       ${[['','全部资产'],...Object.entries(types)].map(([t,label])=>`<a href="${link(t)}"${f.type===t?' aria-current="page"':''}>${mark(t||'all')}${label}</a>`).join('')}
       <a href="/favorites">${mark('star')}我的收藏</a>
       <details><summary>更多工具</summary><a href="/moderation-notices">治理结果</a><a href="/settings/tokens">CLI 授权</a></details>
     </nav>
     <div class="ix-library">${removed?'<p role="status">资产已删除，记录仅管理员可查。</p>':''}
       <form class="atlas-filter" action="/workspace" role="search">
         <input type="hidden" name="type" value="${esc(f.type)}">
         <label>${mark('search')}<input type="search" aria-label="搜索我的资产" name="q" value="${esc(f.q)}" placeholder="搜索资产名称或用途…" maxlength="100" autocomplete="off"></label>
         <select id="ix-status" aria-label="资产状态筛选" name="status">${options(statuses,f.status)}</select>
         <select id="ix-order" name="sort" aria-label="排序">${options([['recent','最近更新'],['old','最早更新'],['name','名称排序']],f.sort)}</select>
         <button type="submit">筛选</button>
       </form>
       <div class="ix-records">
         ${list.length?`<div class="ix-columns"><span>资产信息</span><span>状态</span><span>更新时间</span><span>操作</span></div>${rows}`:
          `<div class="ix-empty"><h2>${active?'没有符合条件的资产':'还没有资产'}</h2><a href="${active?'/workspace':'/workspace/new'}">${active?'清除筛选':'创建第一条资产'}</a></div>`}
         ${list.length===100?'<p>当前显示前 100 条，可用搜索与筛选缩小范围。</p>':''}
       </div>
       <form class="ix-capture" method="post" action="/workspace/capture">
         <input type="hidden" name="csrf" value="${esc(csrf)}">
         <label for="atlas-note">${mark('spark')}AI 快速记录</label>
         <select name="type" aria-label="记录为哪类资产">${options(Object.entries(types),f.type||'prompt')}</select>
         <textarea id="atlas-note" name="note" required maxlength="4000" rows="2" placeholder="描述一个想法，或粘贴一段笔记…" aria-describedby="capture-notice"></textarea>
         <small id="capture-notice">发送至火山方舟整理，核对后保存</small>
         <button aria-label="整理笔记" title="整理笔记">${mark('send')}</button>
       </form>
     </div>
   </div>
 </div>`;
}
