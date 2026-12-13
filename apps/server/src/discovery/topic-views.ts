import { esc } from '../identity/views.js';
import type { Topic } from './store.js';

export function topicManager(topics:Topic[],csrf:string,notice='',error=''){
 const token=`<input type="hidden" name="csrf" value="${esc(csrf)}">`;
 const row=(t:Topic)=>{
  const id=esc(t.id),name=esc(t.name),fixed=t.slot<5;
  const fields=token+`<input type="hidden" name="id" value="${id}">`;
  return `<li class="topic-entry" data-topic-slot="${t.slot}"><div class="topic-entry-head"><span class="topic-index">${String(t.slot+1).padStart(2,'0')}</span><h3>${name}</h3>${fixed?'<span class="topic-lock">固定 · 不可移除</span>':''}</div>
  <details class="topic-disclosure"><summary>编辑名称</summary><form class="topic-inline" method="post" action="/admin/topics">${fields}<label for="topic-name-${id}">主题名称<input id="topic-name-${id}" name="name" value="${name}" maxlength="20" required></label><button class="secondary studio-button" name="action" value="rename">保存名称</button></form></details>
  ${fixed?'':`<details class="topic-disclosure topic-remove"><summary>移除主题</summary><p>仅未被资产使用的主题可移除。此操作不会删除任何资产。</p><form method="post" action="/admin/topics">${fields}<button class="secondary studio-button editor-delete" name="action" value="remove">确认移除「${name}」</button></form></details>`}</li>`;
 };
 const fixed=topics.filter(t=>t.slot<5),custom=topics.filter(t=>t.slot>=5);
 return `<div class="asset-studio topic-studio">
 <div class="topic-head"><p>主题用于组织资产，并在星图上形成星云。改名不会改变已有资产的归属。</p><span><strong>${topics.length}</strong> / 20 个主题</span></div>
 ${error?`<p class="studio-feedback studio-error" role="alert">${esc(error)}</p>`:notice?`<p class="studio-feedback studio-success" role="status">${esc(notice)}</p>`:''}
 <div class="topic-columns"><section class="topic-panel"><h2>固定主题</h2><p>前五个主题可以改名，不可移除。</p><ul>${fixed.map(row).join('')}</ul></section>
 <section class="topic-panel"><h2>自定义主题</h2><p>按需要扩展，最多 15 个。</p>
 ${topics.length<20?`<form class="topic-inline topic-add" method="post" action="/admin/topics">${token}<label for="new-topic">新主题名称<input id="new-topic" name="name" maxlength="20" placeholder="例如：数据分析" required></label><button class="primary studio-button" name="action" value="add">新增主题</button></form>`:'<p class="topic-capacity">已达到 20 个主题的上限。</p>'}
 ${custom.length?`<ul>${custom.map(row).join('')}</ul>`:'<p class="topic-empty">还没有自定义主题。</p>'}</section></div></div>`;
}
