import {entry,privateHome} from './default-address.js';
import {splitTags} from './assist.js';
import type {Asset} from './store.js';
import {esc} from '../identity/views.js';
import {types,subtypes} from './model.js';
export const icon=(id:string)=>`<img alt="" src="/atlas-media/${id}.png">`;
export const label=(id:string)=>id==='ai_app'?'App':types[id as keyof typeof types]||'';
export const topicLabel=(name?:string|null)=>`<span class="asset-topic">${esc(name||'未分类')}</span>`;
export function workspace(list:Asset[],f:{q:string;status:string;type:string;sort:string;topic_id:string;days:string;tag:string;page:string;page_size:string},account:string,topics:string[][],statuses:string[][],csrf:string,removed:boolean,drafts=''){
 const total=list[0]?.total??0,current=Number(f.page),pages=Math.ceil(total/Number(f.page_size));
 const pageLink=(page:number)=>'/workspace?'+esc(new URLSearchParams({...f,page:String(page)}).toString());
 const link=(type:string)=>'/workspace?'+esc(new URLSearchParams({...f,type,page:"1"}).toString());
 const options=(pairs:string[][],val:string)=>pairs.map(([v,n])=>`<option value="${esc(v)}"${v===val?' selected':''}>${esc(n)}</option>`).join('');
 const active=Boolean(f.type||f.q||f.status||f.topic_id||f.days||f.tag);
 return `<div class="atlas-space" data-account="${account}"><div class="atlas-scroll">${drafts}<div class="atlas-hero">${icon('orbit')}<div><h1>我的资产</h1><p>记录、整理和复用你的 AI 资产。</p></div><a class="primary" href="/workspace/new">＋ 新建资产</a></div>
 <div class="atlas-layout"><nav class="atlas-nav" aria-label="资产范围">${['',...Object.keys(types)].map(t=>`<a href="${link(t)}" ${f.type===t?'aria-current="page"':''}>${t?icon(label(t)):'<span>▤</span>'}${label(t)||'全部资产'}</a>`).join('')}<a href="/favorites">☆　我的收藏</a><details><summary>更多工具</summary><a href="/moderation-notices">治理结果</a><a href="/settings/tokens">CLI 授权</a></details></nav>
 <div class="atlas-library">${removed?'<p role="status">资产已删除，记录仅管理员可查。</p>':''}<form class="atlas-filter" action="/workspace" role="search"><input type="hidden" name="type" value="${esc(f.type)}"><input type="search" aria-label="搜索我的资产" name="q" value="${esc(f.q)}" placeholder="搜索名称、正文或附件" maxlength="400"><select name="topic_id" aria-label="主题">${options(topics,f.topic_id)}</select><input name="tag" aria-label="筛选标签" placeholder="标签" maxlength="80" value="${esc(f.tag)}"><select name="days" aria-label="更新时间">${options([['','全部时间'],['7','近 7 天'],['30','近 30 天'],['90','近 90 天']],f.days)}</select><select aria-label="状态" name="status">${options(statuses,f.status)}</select><select name="sort" aria-label="排序">${options([['recent','最近更新'],['old','最早更新'],['name','名称排序'],['title_desc','名称倒序'],['type','类型正序'],['type_desc','类型倒序'],['topic','主题正序'],['topic_desc','主题倒序'],['status','状态正序'],['status_desc','状态倒序']],f.sort)}</select><select name="page_size" aria-label="每页数量">${options(['20','50','100'].map(n=>[n,n+' 条/页']),f.page_size)}</select><button type="submit">筛选</button><a class="secondary" href="/workspace">重置筛选</a></form>
 ${active?`<p role="status">筛选结果：${total} 条</p>`:''}
 <div class="catalog-grid catalog-heading"><span>资产名称</span><span>资产说明</span><span>主题类型</span><span>标签</span><span>资产类型</span><span>资产状态</span><span>更新时间</span><span>操作</span></div>
 ${list.map(a=>{
  const s=a.deleted_at?'deleted':a.hidden_at?'hidden':a.published_revision_id?'public':a.working_status;
  const st=statuses.find(([v])=>v===s)?.[1]||s;
  const title=esc(a.content.title||'未命名资产'),summary=esc(a.content.summary||'暂无说明');
  const tags=splitTags(a.content.tags||'');
  const from=encodeURIComponent(active||current>1||f.page_size!=='20'||f.sort!=='recent'?'/workspace?'+new URLSearchParams(f):'/workspace');
  return `<div class="catalog-grid catalog-entry atlas-row" data-asset="${a.id}">
   <div class="catalog-name"><div class="atlas-info">${icon(label(a.type))}</div><a class="atlas-title" title="${title}" href="${esc(workspaceLink(a,from))}">${title}</a></div>
   <div class="catalog-description" title="${summary}">${summary}</div>
   <div class="catalog-topic">${topicLabel(a.topic_name)}</div>
   <div class="catalog-tags" title="${esc(tags.join('、'))}"><div class="tag-lines">${tags.map(t=>`<span>${esc(t)}</span>`).join('')||'—'}</div></div>
   <div class="catalog-type">${label(a.type)}</div>
   <div class="catalog-state" data-state="${s}">${esc(st)}${s==='public'&&a.working_revision_id!==a.published_revision_id?' · 有修改':''}</div>
   <time>${esc(a.updated||'—')}</time>
   <div class="catalog-actions workspace-actions">
    <a class="atlas-edit" href="/workspace/${a.id}"><span>${s==='deleted'?'查看并恢复':'编辑'}</span></a>
    ${a.deleted_at||a.hidden_at?'':`<a href="/workspace/${a.id}/history" aria-label="查看「${title}」的历史版本">历史</a>`}
   </div>
  </div>`;
 }).join('')}
 ${list.length?'':`<div class="studio-empty"><h3>${active?'没有符合条件的资产':'还没有资产'}</h3><a href="${active?'/workspace':'/workspace/new'}">${active?'清除筛选':'创建第一条资产'}</a></div>`}${total?`<nav class="catalog-pages" data-pages data-total="${total}" aria-label="分页">共 ${total} 条　${current>1?`<a rel="prev" href="${pageLink(current-1)}">上一页</a>`:''} ${current} / ${pages} ${current<pages?`<a rel="next" href="${pageLink(current+1)}">下一页</a>`:''}</nav>`:''}
 </div></div></div></div>`;
}

function workspaceLink(a:Asset,from:string){
 if(a.deleted_at)return '/workspace/'+a.id+'?read=1&from='+from;
 const path=entry({...a,visibility:a.hidden_at?'hidden':a.published_revision_id?'public':a.working_status,
   modified:!!a.published_revision_id&&a.published_revision_id!==a.working_revision_id})??'/assets/'+a.id;
 return path===privateHome?path:path+(path.includes('?')?'&':'?')+'from='+from;
}
