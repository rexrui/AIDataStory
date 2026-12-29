import {editorURL} from '../assets/editor-resource.js';
import { topics, type Profile } from './store.js';
import {shellStyles,shellScript} from './shell-resources.js';

export const esc = (s:string) => s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
const hidden=(token:string)=>`<input type="hidden" name="csrf" value="${esc(token)}">`;
const mark='<i class="glass-mark" aria-hidden="true"></i>';
const favicon='data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHZpZXdCb3g9IjAgMCAxNiAxNiIgd2lkdGg9IjE2IiBoZWlnaHQ9IjE2IiBmaWxsPSJub25lIj4KPHN0eWxlPkBtZWRpYShwcmVmZXJzLWNvbG9yLXNjaGVtZTpkYXJrKXs6cm9vdHstLXJpbTojNDJlNGQxOy0tYm9keTojMGRiMmFhOy0tZm9vdDojNjBkZGZmOy0tamFkZTojNTJmZWUxOy0tYXJjOiM1M2U2ZGF9fTwvc3R5bGU+CjxwYXRoIGZpbGw9InZhcigtLWJvZHksIzAwNzc3MykiIGZpbGwtcnVsZT0iZXZlbm9kZCIgZD0iTTggLjJDOS42IDQuNiAxMS40IDYuNCAxNS44IDggMTEuNCA5LjYgOS42IDExLjQgOCAxNS44IDYuNCAxMS40IDQuNiA5LjYgLjIgOCA0LjYgNi40IDYuNCA0LjYgOCAuMlpNOCA0Ljk1IDQuOTUgOCA4IDExLjA1IDExLjA1IDhaIi8+CjxwYXRoIGZpbGw9InZhcigtLWphZGUsIzM1ZGZiZikiIGQ9Ik04IC4yQzYuNCA0LjYgNC42IDYuNCAuMiA4TDQuNTUgNy41NSA4IDQuMVoiLz4KPHBhdGggZmlsbD0iI2EwZmZlZCIgZD0iTTggMS4yIDggNC4xIDQuNTUgNy41NSA2IDUuMzNaIi8+CjxwYXRoIGZpbGw9InZhcigtLXJpbSwjMTViY2E1KSIgZD0iTTggLjJDOS42IDQuNiAxMS40IDYuNCAxNS44IDhMMTIgNy42IDkuNDUgNS4yWiIvPgo8cGF0aCBmaWxsPSJ2YXIoLS1mb290LCMxNmJlZGQpIiBkPSJNOCAxNS44QzkuNiAxMS40IDExLjQgOS42IDE1LjggOEwxMS43IDguMyA4IDEyWiIvPgo8cGF0aCBmaWxsPSJ2YXIoLS1yaW0sIzAwYWM5NCkiIGQ9Ik0uMiA4QzQuNiA5LjYgNi40IDExLjQgOCAxNS44TDggMTIgNC4zIDguM1oiLz4KPHBhdGggZmlsbD0iIzg2ZmZlYyIgZD0iTTQuOTUgOCA4IDExLjA1IDExLjA1IDggOCAxMi4yWiIvPgo8cGF0aCBmaWxsPSJ2YXIoLS1ib2R5LCMwMDg3ODUpIiBkPSJNOCA2LjM1IDkuNjUgOCA4IDkuNjUgNi4zNSA4WiIvPgo8cGF0aCBmaWxsPSJ2YXIoLS1qYWRlLCMxNWRkYzkpIiBkPSJNOCA2LjM1IDkuNjUgOCA4IDguNDUgNi4zNSA4WiIvPgo8cGF0aCBmaWxsPSJ2YXIoLS1hcmMsIzAwOWU5YSkiIGQ9Ik0xLjU1IDZRMi4wNSAyLjEgNi4xNSAxLjU1UTMuNDUgMy41IDEuNTUgNlpNMTQuNDUgMTBRMTMuOTUgMTMuOSA5Ljg1IDE0LjQ1UTEyLjU1IDEyLjUgMTQuNDUgMTBaIi8+Cjwvc3ZnPgo=';
export function page(title:string, body:string, actor?:Profile, csrf='', extraHead='', layout='workbench') {
  const analytics=layout==='analytics';
  const active=analytics||title==='用户管理'?title:layout==='reports'?'举报审核':layout==='library'?'我的资产':layout!=='workbench'?'发现':title==='新建资产'?'创建':['我的资产','编辑资产'].includes(title)?'我的资产':'';
  const nav=(href:string,label:string,name=label)=>`<a href="${href}"${active===name?' class="nav-active" aria-current="page"':''}>${label}</a>`;
  const admin=actor?.role==='admin'?nav('/admin/topics','主题管理')+nav('/admin/tags','标签管理')+nav('/admin/reports','举报审核')+nav('/admin/users','用户管理')+nav('/admin/analytics','访问监控')+nav('/admin/teams','团队与成员'):'';
  const auth=['注册','登录'].includes(title);
  const assetEditor=['编辑资产','新建资产'].includes(title)&&body.includes('class="asset-studio studio-editor"');
  const reading=title==='资产预览'||body.includes('data-document-reader');
  const documentPage=title==='子文档'||assetEditor||reading||body.includes('data-file-api')||title==='历史版本'||body.includes('class="draft-list"');
  const content=analytics||layout==='library'||layout==='discovery'?body:layout==='detail'?`<section class="detail-view">${body}</section>`:`<section class="workbench${assetEditor?' editor-shell':reading?' reading-shell':''}">${auth?'<div class="wb-auth wb-paper">':''}${title==='子文档'||assetEditor||reading||title==='附件预览'||title==='历史版本'?'':`<span class="eyebrow">${auth?'ACCOUNT':title==='个人设置'?'SETTINGS':'WORKSPACE'}</span><h1>${esc(title)}</h1>`}${body}${auth?'</div>':''}</section>`;
  return `<!doctype html><html lang="zh-CN" data-theme="light"><head><meta charset="utf-8"><meta name="color-scheme" content="only light"><meta name="theme-color" content="#f5f8fa"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)} · AIDataStory</title><link rel="icon" href="${favicon}">${assetEditor?'<link rel="modulepreload" href="'+editorURL+'">':''}<link rel="stylesheet" href="/product-tokens.css"><link rel="stylesheet" href="${layout==='discovery'?shellStyles.discovery:documentPage?shellStyles.document:shellStyles.base}">${documentPage?'<script type="module" src="/knowledge.mjs"></script>':''}${analytics?'':`<script src="${shellScript}" ${assetEditor?' data-editor':''}></script>`}${assetEditor?'<script type="module" src="'+editorURL+'"></script>':''}${extraHead}</head><body><a class="skip" href="${layout==='discovery'?'#results':'#main'}">跳到主要内容</a><header class="header"><a class="brand" href="/" aria-label="返回宣传首页">${mark} AIDataStory</a><nav aria-label="产品导航">${nav('/discover','发现')}${nav('/workspace','我的资产')}${nav('/workspace/new','＋ 创建','创建')}${admin?`<span class="admin-wide">${admin}</span><button type="button" class="admin-compact" popovertarget="admin-links">管理 ▾</button><div id="admin-links" popover>${admin}</div>`:''}</nav><div class="identity real-identity">${actor?`<a href="/settings">${analytics?'个人设置':esc(actor.nickname)+'<span class="sr-only"> · 个人设置</span>'}</a><form method="post" action="/logout">${hidden(csrf)}<button class="quiet">退出</button></form>`:'<a class="account-entry" href="/login">登录 / 注册</a>'}</div></header>${analytics?'':`<button type="button" data-assistant-toggle data-account="${actor?.id??'guest'}" aria-label="打开 AI 资产助手" aria-expanded="false" aria-controls="capture-chat" aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Home" title="AI 资产助手 · 拖动或方向键移动，Home 复位">${mark}<span>AI 助手</span></button>`}<main id="main" tabindex="-1">${content}</main></body></html>`;
}
const codeField=(required:boolean)=>`<label>用户名 Code<input name="user_code" minlength="3" maxlength="32" pattern="[A-Za-z][A-Za-z0-9_\\-]{2,31}" autocapitalize="none" spellcheck="false" aria-describedby="code-help"${required?' required':''}></label>
  <small id="code-help">${required?'':'可留空。'}3–32 位，以英文字母开头，可含英文字母、数字、下划线和短横线。不区分大小写，保存后不能修改。</small>`;
export const copyCodeScript=`const input=document.getElementById('bound-code');
document.getElementById('copy-code').addEventListener('click',async()=>{
  const status=document.getElementById('code-status');
  try {
    await navigator.clipboard.writeText(input.value);
    status.textContent='已复制';
  } catch {
    input.select();
    status.textContent='已选中，请手动复制';
  }
});`;
export function authForm(kind:'register'|'login', error='', asset='') {
  const register=kind==='register';
  return `<p>${register?'创建账号，开始积累自己的 AI 资产。':'继续管理你的个人 AI 资产。'}</p>${error?`<p class="alert" role="alert">${esc(error)}</p>`:''}<form class="fields" method="post" action="/${kind}${asset?'?asset='+esc(asset):''}">
  ${register?codeField(true)+'<label>昵称<input name="nickname" autocomplete="nickname" maxlength="40" required></label>':''}<label>邮箱<input name="email" type="email" autocomplete="username" maxlength="254" required></label><label>密码<input name="password" type="password" autocomplete="${register?'new-password':'current-password'}" required></label>
  ${register?'<p class="help">注册后可在账号安全页保存一次性恢复码。</p>':''}<button class="primary">${register?'创建账号':'登录'}</button></form><div class="auth-links">${register?'<p>已有账号？ <a href="/login">返回登录</a></p>':'<p>还没有账号？ <a href="/register">注册账号</a></p><p><a href="/recover">使用恢复码重置密码</a></p>'}</div>`;
}
export function settingsForm(actor:Profile, csrf:string, saved:boolean, error='',available:ReadonlyArray<readonly [string,string]>=topics) {
  return `<section id="assistant-settings" aria-labelledby="ai-title"><strong id="ai-title">远程 AI</strong><p data-ai-notice></p><div class="actions"><span role="status">正在读取授权…</span><button type="button" hidden></button></div></section><script type="module" src="/ai-consent.mjs"></script><p>兴趣可多选，也可以不选，随时回来修改。</p>${saved?'<p role="status">已保存设置。</p>':''}${error?`<p class="alert" role="alert">${esc(error)}</p>`:''}<form class="fields" method="post" action="/settings">${hidden(csrf)}
  ${actor.user_code?`<label>用户名 Code<input id="bound-code" value="${esc(actor.user_code)}" readonly></label>
  <div class="actions"><button type="button" id="copy-code">复制 Code</button><small id="code-status" role="status">已绑定，不能修改</small></div><script src="/copy-code.js" defer></script>`:codeField(false)}
  <label>昵称<input name="nickname" maxlength="40" value="${esc(actor.nickname)}" required></label><label>简介<textarea name="bio" maxlength="300" rows="3">${esc(actor.bio)}</textarea></label><fieldset><legend>感兴趣的主题</legend>${available.map(([id,name])=>`<label class="choice"><input type="checkbox" name="interests" value="${esc(id)}"${actor.interests.includes(id)?' checked':''}>${esc(name)}</label>`).join('')}</fieldset><div class="actions"><button class="primary">保存设置</button><a href="/discover">进入发现</a></div></form>`;
}
export const topicView=()=>`<p>仅系统管理员可访问。主题增删将在发现阶段接入。</p><ul>${topics.map(([,name])=>`<li>${name}</li>`).join('')}</ul>`;
