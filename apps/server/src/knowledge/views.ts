import {esc,page} from '../identity/views.js';
import type {Profile} from '../identity/store.js';
import {types,isType,type Attachment} from '../assets/model.js';
import {renderBody} from '../assets/rich-content.js';
import {labels,url,lineage,refPattern,type Pin,type Entry} from './store.js';
import type {Hit} from './search.js';
import type {Network} from './network.js';

const e=esc;
const type=(kind:string)=>isType(kind)?types[kind]:kind==='book'?'知识库':kind==='folder'?'目录':'文档';
const symbol=(kind:string)=>{
 const d=kind==='book'?'M4 5v14M9 4v15M14 5l5 14':kind==='folder'?'M2 6h7l2 2h11v11H2z':kind==='note'?'M5 3h9l5 5v13H5z M14 3v6h5 M9 13h6m-6 4h4':'M9 15l6-6M10 7l2-2a5 5 0 0 1 7 7l-2 2M14 17l-2 2a5 5 0 0 1-7-7l2-2';
 return `<svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" fill="none" aria-hidden="true"><path d="${d}"/></svg>`;
};
const form=(csrf:string,action:string,hidden:Record<string,string>,body:string,cls='')=>
 `<form method="post" action="/knowledge" class="${cls}">${Object.entries({csrf,action,...hidden}).map(([k,v])=>`<input type="hidden" name="${k}" value="${e(v)}">`).join('')}${body}</form>`;
const submit=(label:string,cls='')=>`<button class="${cls}">${label}</button>`;
const titleField=(label:string,title='')=>`<input name="title" required maxlength="120" aria-label="${label}" placeholder="${label}" value="${e(title)}">`;
const location=(rows:Entry[],r:Entry)=>lineage(rows,r.id).map(n=>n.title).join(' / ');
function folders(rows:Entry[],except=''){
 return `<select name="parent" required aria-label="目标目录"><option value="">选择目录</option>${rows.filter(r=>r.kind!=='note'&&!lineage(rows,r.id).some(n=>n.id===except)).map(r=>`<option value="${r.id}">${e(location(rows,r))}</option>`).join('')}</select>`;
}
const create=(csrf:string,parent:string,kind:string,name:string)=>form(csrf,'create',{parent,kind},titleField(name)+submit('创建','kb-primary'),'kb-line');
export function shell(body:string,actor:Profile|undefined,csrf:string){
 return page('知识库',body,actor,csrf,'<link rel="stylesheet" href="/document-workspace.css"><link rel="stylesheet" href="/knowledge.css"><script type="module" src="/knowledge.mjs"></script>','knowledge');
}
export function library(rows:Entry[],csrf:string,body:string,selected:string,q:string){
 const trail=lineage(rows,selected);
 function tree(parent:string|null):string{
  return rows.filter(n=>n.parent===parent).map(n=>{
   const link=`<a href="/knowledge/${n.id}"${n.id===selected?' aria-current="page"':''}>${symbol(n.kind)}<span>${e(n.title)}</span></a>`;
   const children=tree(n.id);
   return children?`<details${trail.includes(n)||!parent?' open':''}><summary>${link}</summary><div>${children}</div></details>`:link;
  }).join('');
 }
 return `<div class="kb"><aside class="kb-side">
 <div class="kb-side-top"><a href="/knowledge">${symbol('book')} 我的知识库</a><button type="button" data-tree aria-expanded="false">目录</button></div>
 <form class="kb-search" role="search" action="/knowledge"><input name="q" type="search" placeholder="搜索文档、资产和附件" aria-label="知识库全文搜索" maxlength="120" value="${e(q)}"><button aria-label="搜索" title="搜索">↵</button></form>
 <div class="kb-nav"><a class="kb-universe" href="/knowledge/graph?mine=1"><span>✧</span> 个人宇宙 <small>↗</small></a>
 <div class="kb-tree-label">知识库 <span>${rows.filter(n=>!n.parent).length}</span></div>
 <nav class="kb-tree" aria-label="知识库目录">${tree(null)}</nav>
 ${rows.length?`<details class="kb-add"><summary>＋ 新建知识库</summary>${create(csrf,'','book','知识库名称')}</details>`:''}</div></aside>
 <section class="kb-page">${body}</section></div>${picker()}`;
}
const picker=()=>`<dialog class="kb-picker"><header><strong>选择引用</strong><button type="button" aria-label="关闭选择" data-close>×</button></header><input type="search" aria-label="查找引用" placeholder="按名称查找" maxlength="120"><div data-options></div></dialog>`;
function choose(assets=false){
 return `<input type="hidden" name="${assets?'id':'to'}" value=""><button type="button" data-choose="${assets?'assets':'all'}">${assets?'选择资产':'选择文档或资产'}</button>`;
}
function connect(csrf:string,key:string,published=false){
 return `<details class="kb-add"><summary>＋ 添加关系</summary>${form(csrf,'link',{from:key},`<select name="kind" aria-label="关系类型"><option value="ref">引用</option><option value="depends">依赖</option><option value="calls">调用</option></select>${choose()}${published?'<label><input type="checkbox" name="shared" value="1">在公开图谱展示这条关系</label>':''}<button disabled class="kb-primary">添加关系</button>`,'kb-line')}</details>`;
}
export function relations(net:Network,key:string,csrf:string,compact=false,personal=!!csrf){
 const byKey=new Map(net.nodes.map(n=>[n.key,n]));
 const lines=net.edges.map(l=>{
  const out=l.src===key,other=byKey.get(out?l.dst:l.src)!;
  const href=personal?url(other.key):'/assets/'+other.key.slice(2);
  return `<div class="kb-related"><small>${out?labels[l.kind]+' →':'← 被'+labels[l.kind]}</small><a href="${href}">${e(other.title)}</a>${csrf&&l.mine&&l.kind!=='inline'?form(csrf,'unlink',{from:l.src,to:l.dst,kind:l.kind},submit('解除')):''}${csrf&&l.shared?'<small>公开</small>':''}</div>`;
 }).join('');
 return lines?`<section class="kb-links"><h2>关联与反向链接</h2>${net.truncated?'<small>仅展示前 300 条</small>':''}${lines}</section>`:compact?'':'<p class="kb-muted">还没有关联。添加引用、依赖或调用后，两端都能看到。</p>';
}
function editor(csrf:string,parent:string,n?:Entry,data?:{body:string;html:string}){
 const action=n?'save':'create';
 return `<div class="kb-writing"><form id="studio-edit" data-note method="post" action="/knowledge">
 <input type="hidden" name="csrf" value="${e(csrf)}"><input type="hidden" name="action" value="${action}"><input type="hidden" name="parent" value="${parent}"><input type="hidden" name="kind" value="note">
 ${n?`<input type="hidden" name="id" value="${n.id}"><input type="hidden" name="version" value="${n.version}">`:''}
 <div class="kb-heading"><a href="/knowledge/${n?.id||parent}">← 返回</a><small data-note-state role="status">仅自己可见 · 手动保存</small>${submit('保存文档','kb-primary')}</div>
 ${titleField('文档标题',n?.title)}<div data-rich-editor><label class="sr-only" for="kb-text">文档正文</label><textarea id="kb-text" data-rich-source name="body" maxlength="40000">${e(data?.body||'')}</textarea><template data-rich-initial>${e(data?.html||'')}</template></div>
 <p class="kb-muted">输入 [[ 选择已有文档或资产，保存后生成反向链接。</p></form></div><script type="module" src="/document-editor.mjs"></script>`;
}
const item=(title:string,kind:string,href:string,info='',suffix='')=>`<div class="kb-row"><a href="${href}">${symbol(kind)}<span>${e(title)}${info?`<small>${info}</small>`:''}</span></a><small>${type(kind)}</small>${suffix}</div>`;
export function article(rows:Entry[],n:Entry|undefined,csrf:string,refs:Pin[],note:{body:string;html:string}|undefined,net:Network|undefined,query:Record<string,string>){
 if(!n){
  const recent=rows.filter(r=>r.kind==='note').sort((a,b)=>b.stamp.localeCompare(a.stamp)).slice(0,8);
  return `<div class="kb-welcome"><span>我的空间　/　仅自己可见</span><h1>${rows.length?'我的知识库':'创建第一个知识库'}</h1>
  <p>按项目整理文档和资产。同一份资产可以放进多个知识库。</p>
  ${create(csrf,'','book',rows.length?'新知识库名称':'知识库名称')}</div>
  ${rows.length?`<h2>全部知识库</h2>${rows.filter(r=>!r.parent).map(r=>item(r.title,r.kind,'/knowledge/'+r.id)).join('')}`:''}
  ${recent.length?`<h2>最近编辑</h2>${recent.map(r=>item(r.title,r.kind,'/knowledge/'+r.id,e(location(rows,r).slice(0,-r.title.length-3))+' · '+r.stamp)).join('')}`:''}`;
 }
 if(query.edit==='1'&&note)return editor(csrf,n.parent!,n,note);
 if(query.new==='note'&&!note)return editor(csrf,n.id);
 const trail=lineage(rows,n.parent);
 const meta={id:n.id,version:String(n.version)};
 const top=`<div class="kb-crumb"><a href="/knowledge">知识库</a>${trail.map(r=>` / <a href="/knowledge/${r.id}">${e(r.title)}</a>`).join('')} / ${type(n.kind)}</div>
 <div class="kb-heading"><h1>${e(n.title)}</h1><a class="kb-primary" href="?${note?'edit=1':'new=note'}">${note?'编辑文档':'＋ 写文档'}</a></div>`;
 const options=`<details class="kb-manage"><summary>管理${type(n.kind)}</summary>
 ${!note?form(csrf,'save',meta,titleField('修改名称',n.title)+submit('重命名'),'kb-line'):''}
 ${n.parent?form(csrf,'move',meta,folders(rows,n.id)+submit('移动'),'kb-line'):''}
 ${form(csrf,'remove',meta,'<label><input type="checkbox" required> 确认删除此'+type(n.kind)+'</label>'+submit('删除','kb-danger'),'kb-line')}</details>`;
 if(note&&net){
  const refs=net.nodes.filter(h=>net.edges.some(l=>l.kind==='inline'&&l.src==='n:'+n.id&&l.dst===h.key));
  const content=renderBody({body:note.body,bodyHtml:note.html}).replace(/<a\b[^>]*>[\s\S]*?<\/a>|<[^>]+>|[^<]+/gi,part=>part.startsWith('<')?part:part.replace(refPattern,(raw,name)=>{
   const dest=refs.find(h=>e(h.title)===name);
   return dest?`<a href="${url(dest.key)}">${e(dest.title)}</a>`:raw;
  }));
  return top+`<div class="kb-meta">仅自己可见　·　更新于 ${n.stamp}　·　版本 ${n.version}</div><article class="document-prose kb-prose">${content||'暂无正文'}</article>`
   +relations(net,'n:'+n.id,csrf)+connect(csrf,'n:'+n.id)+options;
 }
 const inside=rows.filter(r=>r.parent===n.id),assets=refs.filter(p=>p.parent===n.id);
 return top+`<div class="kb-actions"><details class="kb-add"><summary>＋ 新建目录</summary>${create(csrf,n.id,'folder','目录名称')}</details>
 <details class="kb-add"><summary>＋ 引用资产</summary>${form(csrf,'pin',{parent:n.id},choose(true)+'<button disabled class="kb-primary">加入目录</button>','kb-line')}</details></div>
 <h2>目录内容 <small>${inside.length+assets.length}</small></h2>
 ${inside.map(r=>item(r.title,r.kind,'/knowledge/'+r.id)).join('')}
 ${assets.map(p=>item(p.title,p.kind,'/knowledge/asset/'+p.id,'',form(csrf,'unpin',{id:p.id,parent:n.id},submit('移除引用')))).join('')}
 ${!inside.length&&!assets.length?'<p class="kb-muted">这里还是空的。写一篇文档，或引用已有资产。</p>':''}`+options;
}
const indexStatus:Record<string,string>={ready:'已加入全文检索。',pending:'Office 正在转换。请稍后再次点击解析。',changed:'版本已变化，请重新选择附件。',busy:'解析繁忙，请稍后重试。',failed:'未能提取文字。请检查文件后重试，扫描件暂不支持识别。',unsupported:'此类文件不支持文字检索。'};
export function assetPage(rows:Entry[],h:Hit,csrf:string,net:Network,files:Attachment[],indexed:{file_id:string;truncated:boolean}[],status=''){
 const id=h.key.slice(2);
 const available=files.filter(f=>/\.(pdf|docx?|pptx?|xlsx?|txt|md|json)$/i.test(f.name));
 return `<div class="kb-crumb"><a href="/knowledge">知识库</a> / ${type(h.kind)}</div>
 <div class="kb-heading"><h1>${e(h.title)}</h1><a class="kb-primary" href="${h.mine?'/workspace/'+id+'?read=1':'/assets/'+id}">阅读资产 ↗</a></div>
 ${rows.length?form(csrf,'pin',{id},folders(rows)+submit('加入目录'),'kb-line'):'<a href="/knowledge">新建知识库后可将资产加入目录</a>'}
 ${relations(net,h.key,csrf)}${h.mine?connect(csrf,h.key,h.published):''}
 ${available.length?`<h2>附件全文检索</h2><p class="kb-muted">文件 ≤ 5 MB，按需提取前 60 页、最多 60,000 字符。检索权限跟随当前附件。</p>
 ${Object.hasOwn(indexStatus,status)?`<p role="status">${indexStatus[status]}</p>`:''}
 ${available.map(f=>{
  const ready=indexed.find(i=>i.file_id===f.id);
  return `<div class="kb-row"><span>${e(f.name)}<small>${f.access==='private'?'仅自己':'跟随资产'} · ${ready?ready.truncated?'已部分索引':'可检索':'未解析'}</small></span>${form(csrf,'index',{id,file:f.id},submit(ready?'重新解析':'解析附件'))}</div>`;
 }).join('')}`:''}`;
}
export function results(hits:Hit[],q:string,offset:number){
 const next=(n:number)=>'/knowledge?q='+encodeURIComponent(q)+'&amp;offset='+n;
 return `<div class="kb-crumb"><a href="/knowledge">知识库</a> / 全文搜索</div><h1>${e(q)}</h1>
 <p class="kb-muted">我的文档、可见资产与已解析附件</p>
 ${hits.length?hits.slice(0,30).map(h=>item(h.title,h.kind,url(h.key),e((h.filename?'附件 · '+h.filename+'　':'')+(h.fragment||'')))).join(''):'<p>未找到匹配内容。试试更短的关键词。</p>'}
 <div class="kb-line">${offset?`<a href="${next(Math.max(0,offset-30))}">上一页</a>`:''}${hits.length>30?`<a href="${next(offset+30)}">下一页</a>`:''}</div>`;
}
export function graph(net:Network,mine:boolean){
 const nodes=net.nodes.map(n=>({...n,href:mine?url(n.key):'/assets/'+n.key.slice(2),label:type(n.kind)}));
 const payload=JSON.stringify({nodes,edges:net.edges,labels}).replace(/</g,'\\u003c');
 return `<section class="kb-chart"><header><nav><a href="/discover?view=graph">主题星云</a><a href="/knowledge/graph"${mine?'':' aria-current="page"'}>知识图谱</a><a href="/knowledge/graph?mine=1"${mine?' aria-current="page"':''}>个人宇宙</a></nav>
 <span>${nodes.length} 个节点 · ${net.edges.length} 条关系${net.truncated?` · 局部图谱`:``}</span></header>
 <div class="kb-map"><svg data-network role="group" aria-label="知识关系图"></svg><aside><a href="${mine?'/knowledge':'/discover?view=list'}">${mine?'← 我的知识库':'← 资产列表'}</a><div data-node></div></aside></div>
 <script type="application/json" id="kb-network">${payload}</script></section>`;
}
