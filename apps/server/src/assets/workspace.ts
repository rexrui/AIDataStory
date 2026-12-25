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
 <div class="atlas-library">${removed?'<p role="status">资产已删除，记录仅管理员可查。</p>':''}<form class="atlas-filter" action="/workspace" role="search"><input type="hidden" name="type" value="${esc(f.type)}"><input type="search" aria-label="搜索我的资产" name="q" value="${esc(f.q)}" placeholder="搜索名称、正文或附件" maxlength="400"><select name="topic_id" aria-label="主题">${options(topics,f.topic_id)}</select><input name="tag" aria-label="筛选标签" placeholder="标签" maxlength="80" value="${esc(f.tag)}"><select name="days" aria-label="更新时间">${options([['','全部时间'],['7','近 7 天'],['30','近 30 天'],['90','近 90 天']],f.days)}</select><select aria-label="状态" name="status">${options(statuses,f.status)}</select><select name="sort" aria-label="排序">${options([['recent','最近更新'],['old','最早更新'],['name','名称排序'],['title_desc','名称倒序'],['type','类型正序'],['type_desc','类型倒序'],['topic','主题正序'],['topic_desc','主题倒序'],['status','状态正序'],['status_desc','状态倒序']],f.sort)}</select><select name="page_size" aria-label="每页数量">${options(['20','50','100'].map(n=>[n,n+' 条/页']),f.page_size)}</select><button>筛选</button><button name="mode" value="fulltext" title="在我的资产列表中仅搜索标题和正文">全文检索</button><button name="mode" value="semantic">语义检索</button></form>
 ${active?`<p role="status">筛选结果：${total} 条　${list.length?'<a href="/workspace">清除筛选</a>':''}</p>`:''}
 <div class="catalog-grid catalog-heading"><span>资产名称</span><span>资产说明</span><span>主题类型</span><span>标签</span><span>资产类型</span><span>资产状态</span><span>更新时间</span><span>操作</span></div>
 ${list.map(a=>{
  const s=a.deleted_at?'deleted':a.hidden_at?'hidden':a.published_revision_id?'public':a.working_status;
  const st=statuses.find(([v])=>v===s)?.[1]||s;
  const title=esc(a.content.title||'未命名资产'),summary=esc(a.content.summary||'暂无说明');
  const tags=splitTags(a.content.tags||'');
  const from=encodeURIComponent(active||current>1||f.page_size!=='20'||f.sort!=='recent'?'/workspace?'+new URLSearchParams(f):'/workspace');
  return `<div class="catalog-grid catalog-entry atlas-row" data-asset="${a.id}">
   <div class="catalog-name"><div class="atlas-info">${icon(label(a.type))}</div><a class="atlas-title" title="${title}" href="/workspace/${a.id}?read=1&amp;from=${from}">${title}</a></div>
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
 </div></div></div><form class="atlas-capture" method="post" action="/workspace/capture" autocomplete="off">
  <input type="hidden" name="csrf" value="${esc(csrf)}">
  <label for="atlas-note">
   <svg aria-hidden="true" viewBox="0 0 32 32" width="32" height="32" fill="currentColor">
    <path d="M14 4C15.5 13 18 15.5 27 17C18 18.5 15.5 21 14 30C12.5 21 10 18.5 1 17C10 15.5 12.5 13 14 4Z"/>
    <path d="M25 0Q26 6 32 7Q26 8 25 14Q24 8 18 7Q24 6 25 0Z"/>
   </svg><span>AI 资产助手</span>
  </label>
  <textarea id="atlas-note" name="note" required maxlength="4000" rows="1" aria-label="AI 资产助手" aria-describedby="capture-help" placeholder="说说你的想法，或让我查找资产…"></textarea>
  <span class="capture-preview" aria-hidden="true"></span>
  <div class="capture-meta">
   <button type="button" data-intent="找">站内查找</button>
   <button type="button" id="capture-help" aria-haspopup="dialog">站内模式 · 开启 AI 对话</button>
   <small role="status"></small>
   <small class="capture-keys">⌘ / Ctrl + Enter</small>
  </div>
  <button type="submit" aria-label="发送消息" title="发送消息（⌘ / Ctrl + Enter）" disabled>
   <svg aria-hidden="true" viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20V4m-7 7 7-7 7 7"/></svg>
  </button>
  <button type="button" class="capture-history" aria-label="查看对话历史" title="查看对话历史" aria-haspopup="dialog">
   <svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 5v5h5M3.3 10A9 9 0 1 1 5 18M12 7v5l3 2"/></svg>
  </button>
 </form></div>
 <dialog id="capture-chat" aria-label="AI 资产助手">
  <template id="chat-labels">${esc(JSON.stringify({types,subtypes,topics:Object.fromEntries(topics)}))}</template>
  <div class="chat-top">
   <button type="button" class="chat-history" aria-expanded="false" aria-controls="chat-side">☰　历史</button>
   <strong>AI 资产助手</strong>
   <button type="button" class="chat-new">＋ 新对话</button>
   <button type="button" class="chat-close" aria-label="收起对话" title="收起对话">×</button>
  </div>
  <aside id="chat-side" aria-label="对话历史" hidden>
   <div class="chat-caption">对话历史 <small>仅自己可见</small></div>
   <div class="chat-list"></div>
  </aside>
  <div class="chat-room">
   <div class="chat-log" role="log" aria-label="对话消息" tabindex="0"></div>
   <div class="chat-bottom">
    <div class="chat-status" role="status"></div>
    <div class="chat-tools">
     <button type="button" class="chat-search">站内查找</button>
     <button type="button" class="chat-ai" aria-controls="chat-consent">站内模式 · 开启 AI 对话</button>
    </div>
    <section id="chat-consent" aria-labelledby="consent-title" hidden>
     <strong id="consent-title">允许发送对话给火山方舟吗？</strong>
     <p>为连续回答，仅发送本条消息及本会话本次授权后最近最多 6 轮模型对话文字。不会自动发送站内查询结果、卡片、资产正文或附件。请勿输入敏感信息。可随时撤销，已发送的内容无法收回。</p>
     <button type="button" class="chat-grant chat-primary">同意并发送</button>
     <button type="button" class="chat-local">仅站内查找</button>
     <button type="button" class="consent-close" aria-label="关闭授权提示">×</button>
    </section>
    <form class="chat-compose">
     <textarea rows="2" aria-label="对话内容" placeholder="说说你的想法，或让我查找资产…" maxlength="4000" required></textarea>
     <button class="chat-primary" type="submit" aria-label="发送消息" title="发送消息（⌘ / Ctrl + Enter）">↑</button>
    </form>
    <small>Enter 换行 · ⌘ / Ctrl + Enter 发送</small>
   </div>
  </div>
 </dialog>`;
}
