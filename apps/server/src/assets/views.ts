import {picker,relationPanel,type Knowledge} from '../knowledge/views.js';
import {tabs,materialPane} from './material-view.js';
import {randomUUID} from 'node:crypto';
import {safeMetadata} from './documents.js';
import { esc } from '../identity/views.js';
import { topics } from '../identity/store.js';
import { contentFrom, titleError, fields, uuid, subtypes, types, type AssetType, type Content } from './model.js';
import type { Asset } from './store.js';
import {readingBody} from './rich-content.js';
import {documentDetail} from './document-view.js';

// 主题固定颜色（与前端原型一致的星图配色）
export const topicColors:Record<string,string>={knowledge:'#7161cf',content:'#008cc0',marketing:'#b27a22',finance:'#168e86',office:'#087cc3'};

export function discoverView(list:Asset[]){
  // 按主题分组，供星图做水彩星云与聚类；节点带标题、用途、主题、颜色
  const nodes=list.map(a=>({id:a.id,type:a.type,title:a.content.title||'未命名资产',summary:a.content.summary||'',topic:a.content.topic||'',color:topicColors[a.content.topic]||'#489fbd'}));
  const data=JSON.stringify(nodes).replace(/</g,'\\u003c');
  return `<section class="discover-map" aria-label="资产宇宙星图">
  <div class="map-intro"><p class="eyebrow">AI DATA STORY · ATLAS</p><h1>资产宇宙</h1><p>点击星点，探索公开资产</p></div>
  <div id="universe" class="universe" role="img" aria-label="公开资产星图"><div id="graph-labels"></div><div class="map-tools"><button type="button" id="zoom-out" aria-label="缩小星图">−</button><output id="zoom-value">100%</output><button type="button" id="zoom-in" aria-label="放大星图">＋</button><span></span><button type="button" id="fit-view">全景</button><button type="button" id="map-list">列表</button></div><div class="map-caption"><span class="legend-dot"></span> 每个星点对应一条公开资产</div></div>
  <script id="discover-data" type="application/json">${data}</script>
  <div id="asset-list-panel">${assetList(list,false)}</div></section>`;
}

const marks={prompt:'P',skill:'S',tool:'T',agent:'A',ai_app:'↗'};
const typeHints={prompt:'可复用指令',skill:'方法与步骤',tool:'接口与插件',agent:'目标与边界',ai_app:'应用与入口'};
const typeMark=(type:AssetType)=>`<span class="studio-mark" data-kind="${type}" aria-hidden="true">${marks[type]}</span>`;
export function assetList(list:Asset[],mine:boolean,filtered=false){
  if(mine)return `<section class="studio-list" aria-label="资产列表"><div class="studio-list-head"><h2>${filtered?'筛选结果':'资产列表'}</h2><div class="studio-list-meta"><p role="status">${filtered?'筛选结果：':''}${list.length} 条${list.length===100?' · 当前最多显示 100 条':''}</p>${filtered&&list.length?'<a href="/workspace">清除筛选</a>':''}</div></div>
  ${list.length?`<ul class="studio-records">${list.map(a=>`<li><a class="studio-record" href="/workspace/${a.id}${a.deleted_at?'?read=1&amp;from=%2Fworkspace':''}">${typeMark(a.type)}<div class="studio-record-text"><span class="studio-type">${types[a.type]}</span><h3>${esc(a.content.title||'未命名资产')}</h3>${a.content.summary?`<p>${esc(a.content.summary)}</p>`:''}</div><span class="studio-status" data-status="${a.deleted_at?'deleted':a.hidden_at?'hidden':a.published_revision_id?'public':a.working_status}">${state(a)}</span><span class="studio-arrow" aria-hidden="true">↗</span></a></li>`).join('')}</ul>`:`<div class="studio-empty"><span class="studio-empty-mark" aria-hidden="true">${filtered?'⌕':'＋'}</span><h3>${filtered?'没有符合条件的资产':'还没有资产'}</h3><p>${filtered?'试试其他关键词，或清除筛选。':'先保存一条草稿，准备好以后再公开。'}</p><a class="secondary studio-button" href="${filtered?'/workspace':'/workspace/new'}">${filtered?'清除筛选':'创建第一条资产'}</a></div>`}</section>`;
  return list.length?`<ul class="asset-list">${list.map(a=>`<li><p class="eyebrow">${types[a.type]}</p><a href="/assets/${a.id}">${esc(a.content.title||'未命名资产')}</a>${a.content.summary?`<p>${esc(a.content.summary)}</p>`:''}</li>`).join('')}</ul>`:'<p class="help">还没有公开资产。</p>';
}
const state=(a:Asset)=>a.deleted_at?'已删除':a.hidden_at?'已隐藏':a.published_revision_id?(a.published_revision_id===a.working_revision_id?'公开':'公开版仍在线 · 有未发布修改'):a.working_status==='private'?'私有':'草稿';
export function assetDetail(type:AssetType,c:Content,fileUrl?:string,published?:Asset,back='/discover',previewTopic?:string,previewId?:string,knowledge?:Knowledge){
  const displayTopic=previewTopic??published?.topic_name??topics.find(([id])=>id===c.topic)?.[1]??'';
  return documentDetail(type,c,fileUrl,published,back,displayTopic,previewId,knowledge);
}
export function assetPreview({type,content,csrf,current,available,visibility,removeAttachment=false,reselect=false,values={}}:{type:AssetType;content:Content;csrf:string;current?:Asset;available:ReadonlyArray<readonly [string,string]>;visibility:''|'draft'|'private'|'public';removeAttachment?:boolean;reselect?:boolean;values?:Record<string,unknown>}){
  const endpoint=current?'/workspace/'+current.id:'/workspace/new';
  const hidden=(name:string,value:string)=>`<input type="hidden" name="${name}" value="${esc(value)}">`;
  const retained=hidden('materials',JSON.stringify(content.materials??[]))+['docId','seq','sourceRevision','fileRefs'].map(k=>typeof values[k]==='string'?hidden(k,values[k]):'').join('')+Object.keys(fields).map(key=>hidden(key,key==='body'&&content.bodyHtml?content.body:typeof values[key]==='string'?values[key]:content[key as keyof typeof fields]??'')).join('')+(content.bodyHtml?hidden('bodyHtml',content.bodyHtml):'')+(typeof values.attachmentAccess==='string'?hidden('attachmentAccess',values.attachmentAccess):'');
  const status={draft:'草稿',private:'私有',public:'公开'}[visibility||'draft'];
  return `<div class="asset-studio asset-reading"><div class="reading-bar"><div><p class="eyebrow">ASSET PREVIEW</p><p class="reading-notice" role="status">预览 · 未保存、未公开</p><p>${current?.deleted_at&&!visibility?'当前状态：已删除':`拟设状态：${status}`} · 仅你可见</p></div><form method="post" action="${endpoint}">${hidden('csrf',csrf)}${hidden('type',type)}${hidden('visibility',visibility)}${current?hidden('version',String(current.version)):''}${removeAttachment?hidden('removeAttachment','1'):''}${reselect?hidden('reselect','1'):''}${retained}<button type="submit" class="secondary studio-button" name="action" value="resume">← 返回编辑</button></form></div>${reselect?'<p class="editor-note">附件仅预览名称；返回编辑后需重新选择文件再保存。</p>':''}${assetDetail(type,content,undefined,undefined,undefined,available.find(([id])=>id===content.topic)?.[1],typeof values.docId==='string'&&uuid.test(values.docId)?values.docId:undefined)}</div>`;
}
function editorFields(type:AssetType,c:Content,error:string,available:ReadonlyArray<readonly [string,string]>,temporary=false){
  const missing=error.startsWith('请填写名称、用途')?(['title','summary','topic'] as const).filter(key=>!c[key]):[];
  const invalid=(key:keyof typeof fields)=>(key==='title'&&error===titleError)||missing.some(k=>k===key)||(key==='url'&&error.startsWith('外部入口必须'))||(key==='topic'&&error.startsWith('请选择有效主题'));
  const attrs=(key:keyof typeof fields)=>`id="field-${key}" name="${key}"${invalid(key)?' aria-invalid="true" aria-describedby="studio-error"':''}`;
  const {html,markdown}=readingBody(c);
  // The preview isn't interactive. Keep resolved link destinations only in the original draft.
  const firstBody=markdown?html:c.bodyHtml?html.replace(/<a\b[^>]*>/gi,'<a>'):
    '<p>'+esc(c.body||'').replace(/\r\n?|\n/g,'</p><p>')+'</p>';
  const input=(key:keyof typeof fields,label:string,multi=false)=>key==='body'?`<div class="document-edit-field" data-rich-editor><label for="field-body">${label}</label><textarea ${attrs(key)} maxlength="${fields[key]}" rows="14" data-rich-source>\n${esc(c.body||'')}</textarea>
    ${temporary?'</div>':`<noscript>当前为纯文本模式，保存会移除正文格式。</noscript>
    <div class="rich-editor-shell" data-editor-preview${markdown?' data-markdown':''}>
      <div class="rich-toolbar" role="status">正在加载编辑工具…</div>
      <div class="rich-editor-canvas"><div class="document-prose">${firstBody}</div></div>
    </div>
    <template data-rich-initial>${esc(c.bodyHtml||'')}</template></div>`}`:`<label>${label}${multi?`<textarea ${attrs(key)} maxlength="${fields[key]}" rows="${key==='summary'?3:5}">\n${esc(c[key]??'')}</textarea>`:`<input ${attrs(key)} maxlength="${fields[key]}" value="${esc(c[key]??'')}">`}</label>`;
  const select=(key:'topic'|'subtype',label:string,options:ReadonlyArray<readonly [string,string]>)=>`<label><span id="label-${key}">${label}</span><select ${attrs(key)} aria-labelledby="label-${key}"><option value="">请选择</option>${options.map(([id,name])=>`<option value="${esc(id)}"${c[key]===id?' selected':''}>${esc(name)}</option>`).join('')}</select></label>`;
  const bodyLabel={prompt:'Prompt 正文',skill:'Skill 正文',tool:'工具说明',agent:'场景与能力说明（可选）',ai_app:'展示说明'}[type];
  const specific={
    prompt:'',skill:'',
    tool:select('subtype','工具类型',Object.entries(subtypes))+input('url','外部入口')+input('permissions','权限说明')+input('dependencies','依赖')+input('risks','风险提示'),
    agent:input('goal','目标')+input('audience','适用人群（可选）')+input('workflow','工作流程（可选）',true)+input('dependencies','数据与系统依赖（可选）',true)+input('bounds','能力边界',true)+input('url','外部入口（可选）'),
    ai_app:input('audience','适用人群')+input('url','外部入口')
  }[type];
  const writing=`      <div class="doc-lead">
        <label class="sr-only" for="field-title">名称</label>
        <input ${attrs('title')} maxlength="${fields.title}" placeholder="中文名 | 英文名" aria-details="title-guide" value="${esc(c.title||'')}">
        <small id="title-guide">例如：会议提纲 | Meeting Outline · 草稿可稍后补齐</small>
        <label class="sr-only" for="field-summary">用途说明</label>
        <textarea ${attrs('summary')} maxlength="${fields.summary}" rows="1" placeholder="用一句话说明用途…">\n${esc(c.summary||'')}</textarea>
      </div>
      ${input('body',bodyLabel,true)}
      ${specific?`<section class="doc-specific"><h2>${types[type]} 信息</h2><div class="fields">${specific}</div></section>`:''}`;
  const properties=`${select('topic','主题',available)}
     ${input('tags','标签')}${input('source','来源（选填）')}`;
  return {writing,properties,invalid,missing};
}

// Render only the ordinary editor's content controls. No document identifier,
// snapshot hooks, attachment controls, visibility settings or write endpoint.
export function proposalForm(type:AssetType,available:ReadonlyArray<readonly [string,string]>){
  const {writing,properties}=editorFields(type,contentFrom(type,{}),'',available,true);
  return `<form method="dialog" autocomplete="off">
    <header><button type="button" data-close>← 返回会话</button><strong>${types[type]} · 临时编辑</strong>
      <button type="submit" data-apply>应用到会话</button></header>
    <p role="status">应用后仍需在会话中确认保存。</p>
    <div class="layout"><main><div class="paper">${writing}</div></main>
     <details id="editor-01"><summary>资产属性</summary>${properties}</details></div>
  </form>`;
}
export function editor({type,content:c,review='',knowledge,csrf,current,docId=current?.id??randomUUID(),seq='0',sourceRevision,pending=false,returning=false,error='',notice='',canUpload=false,reselect=false,removeAttachment=false,resumed=false,attachmentAccess='',saveStatus=current?.deleted_at?'':current?.published_revision_id&&!current.hidden_at?'public':current?.working_status,available=topics}:{type:AssetType;content:Content;csrf:string;current?:Asset;docId?:string;review?:string;knowledge?:Knowledge;seq?:string;sourceRevision?:string;pending?:boolean;returning?:boolean;error?:string;notice?:string;canUpload?:boolean;reselect?:boolean;removeAttachment?:boolean;resumed?:boolean;attachmentAccess?:string;saveStatus?:''|'draft'|'private'|'public';available?:ReadonlyArray<readonly [string,string]>}){
  const endpoint=current?'/workspace/'+current.id:'/workspace/new';
  const hidden=`<input type="hidden" name="docId" value="${esc(docId)}"><input type="hidden" name="seq" value="${pending?'0':esc(seq)}">${sourceRevision?`<input type="hidden" name="sourceRevision" value="${esc(sourceRevision)}">`:''}<input type="hidden" name="csrf" value="${esc(csrf)}"><input type="hidden" name="type" value="${type}">${current?`<input type="hidden" name="version" value="${current.version}">`:''}`;
  const {writing,properties,invalid,missing}=editorFields(type,c,error,available);
  const labels={title:'名称',summary:'用途说明',topic:'主题',source:'来源',license:'许可'};
  const firstInvalid=(['title','summary','topic','url'] as const).find(invalid);
  const upload=canUpload;

  const recovery=Boolean(current?.deleted_at);
  return `<div class="asset-studio studio-editor">
  <div class="doc-command">
    <div class="editor-heading"><a class="editor-back" href="${recovery?'/discover?deleted=1':'/workspace'}">${recovery?'← 返回已删除资产':'← 我的资产'}</a><span aria-hidden="true">/</span>
     ${typeMark(type)}<h1>${recovery?'恢复资产':current?'编辑资产':'新建资产'} · ${types[type]}</h1>
    </div>
      <div class="editor-toolbar" role="group" aria-label="资产操作"><p></p><div class="editor-buttons">${current&&!recovery?`<a class="secondary studio-button editor-delete" href="${endpoint}/delete">删除资产…</a>`:''}<button form="studio-edit" class="secondary studio-button" name="action" value="preview">预览</button><button form="studio-edit" class="primary studio-button" name="action" value="${recovery?'restore':'save'}">${recovery?'保存并恢复':current?'保存修改':'保存资产'}</button></div></div>

  </div>
    ${review}
    ${error?`<div id="studio-error" role="alert" class="studio-feedback studio-error" tabindex="-1" autofocus><strong>这次操作未提交</strong><p>${esc(error)}</p>${missing.length?`<ul>${missing.map(key=>`<li><a href="#field-${key}">${labels[key]}</a></li>`).join('')}</ul>`:firstInvalid?`<a href="#field-${firstInvalid}">前往该字段</a>`:''}</div>`:''}${notice?`<p class="studio-feedback studio-success" role="status">${esc(notice)}</p>`:''}${reselect?'<p class="help">临时附件没有保存，如需提交请重新选择。</p>':''}
  ${recovery?`<p class="recovery-note"><strong>仅管理员可恢复</strong> · 原所有者：${esc(current?.author??'')}。选择恢复后的状态并保存，预览不会恢复资产。</p>`:''}

  <div class="doc-options">
      ${current?'':`<nav class="doc-types" aria-label="资产类型">${(Object.keys(types) as AssetType[]).map(id=>`<a href="/workspace/new?type=${id}" title="${typeHints[id]}"${id===type?' aria-current="page"':''}>${types[id]}</a>`).join('')}</nav>`}

    ${current?`<span class="doc-version">${state(current)}${current.published_revision_id&&!current.hidden_at?`　<a href="/assets/${current.id}">查看当前公开版 ↗</a>`:''}</span>`:''}

    <button type="button" data-doc-focus aria-pressed="false" disabled>专注写作</button>
    <button type="button" data-doc-properties aria-controls="editor-01" aria-expanded="true" disabled>收起属性</button>
  </div>
  ${pending||returning?`<div class="doc-recover" role="status">${pending?`<a href="${current?endpoint+'?resume=1':'/workspace/new?resume='+docId}">继续上次编辑</a> · 云端有未提交内容`:'正在编辑恢复稿 · 手动保存后才生效'} <button type="button" data-discard="${pending?esc(seq):''}">丢弃恢复稿</button></div>`:''}
  <details class="doc-assist"><summary>字段预览与填入</summary>
  <section class="studio-section quick-record"><label for="quick-text">粘贴来源链接或记录，核对后手动填入。</label><textarea id="quick-text" maxlength="4000" rows="3" aria-label="快速记录原文" placeholder="例如：记录这个 GitHub 项目，用来把研究笔记整理成演示文稿…"></textarea><footer><small>仅在本页预览，不会自动保存。</small><button type="button" id="quick-run" class="secondary">预览填入</button></footer><div id="quick-result" aria-live="polite"></div></section><script type="module" src="/studio-assist.mjs"></script>
  </details>
  ${tabs(c,knowledge,true)}
  <form id="studio-edit" data-saved="${esc(JSON.stringify(current?safeMetadata(current.content).map(f=>f.id):[]))}" data-files="${esc(JSON.stringify(safeMetadata(c)))}" ${recovery?'data-deleted':''} ${pending?'data-pending':''} class="doc-compose" method="post" action="${endpoint}"${upload?' enctype="multipart/form-data"':''}${resumed||error||review&&!notice?' data-unsaved':''}>${hidden}
    <div id="asset-body" role="tabpanel" aria-labelledby="tab-body" data-pane="body" class="document-paper doc-writing">
      ${writing}
    </div>
    ${materialPane(c,knowledge,{upload,type,access:attachmentAccess})}
    <aside id="editor-01" class="doc-inspector" aria-label="资产属性面板">
     <h2>资产属性</h2>
     <label class="editor-status"><span id="label-save-status">资产状态</span><select name="visibility" aria-labelledby="label-save-status" aria-describedby="visibility-hint">${recovery?'<option value="">已删除 · 选择恢复状态</option>':''}<option value="draft"${saveStatus==='draft'?' selected':''}>草稿</option><option value="private"${saveStatus==='private'?' selected':''}>私有</option><option value="public"${saveStatus==='public'?' selected':''}${current?.hidden_at?' disabled':''}>公开</option></select></label>
     <p id="visibility-hint" class="editor-field-hint">${current?.published_revision_id?'改为草稿或私有并保存时，旧公开链接会立即下架。':'草稿和私有仅自己可见。选择公开并保存后，访客可见。'}</p>
     ${current?.published_revision_id?'<details class="withdraw-only"><summary>只撤回公开版本</summary><p>将已保存版本转为草稿，不提交本次修改。</p><button type="submit" class="secondary" name="action" value="withdraw" formnovalidate>立即撤回</button></details>':''}
     ${properties}
    </aside>
  </form>
  ${relationPanel(knowledge)}${picker}</div>`;
}
