import {esc} from '../identity/views.js';
import type {Attachment} from '../assets/model.js';
import {renderBody} from '../assets/rich-content.js';
import {labels,lineage,type Entry} from './store.js';
import {docURL} from './search.js';
import type {Network} from './network.js';

export const picker=`<dialog class="kb-picker" aria-label="选择引用"><header><strong>选择文档或资产</strong><button type="button" aria-label="关闭选择" data-close>×</button></header><input type="search" aria-label="查找引用" placeholder="按名称查找" maxlength="120"><div data-options></div></dialog>`;
const help=`<button type="button" data-relation-help aria-label="查看关系含义与方向" aria-expanded="false" aria-controls="relation-guide">?</button><div hidden id="relation-guide" role="tooltip"></div>`;
const options=Object.entries(labels).map(([k,v])=>`<option value="${k}">${v}</option>`).join('');
const hidden=(f:Record<string,string>)=>Object.entries(f).map(([k,v])=>`<input type="hidden" name="${k}" value="${esc(v)}">`).join('');
const endpoint=(id:string)=>'/workspace/'+id+'/knowledge';
const location=(rows:Entry[],id:string)=>lineage(rows,id).map(n=>n.title).join(' / ');
const status:Record<string,string>={ready:'已可检索',busy:'正忙，请稍后重试',failed:'解析失败',changed:'版本已变更，请重试',unsupported:'格式暂不支持',empty:'未提取到文字'};
export function panel(id:string,rows:Entry[],net:Network,csrf:string,doc='',files:Attachment[]=[],indexed:{file_id:string;truncated:boolean}[]=[],result=''){
 const key=doc?'d:'+doc:'a:'+id;
 const form=(action:string,data:Record<string,string>,body:string)=>`<form method="post" action="${endpoint(id)}" class="kb-line" data-knowledge>${hidden({csrf,action,document:doc,...data})}${body}</form>`;
 const byKey=new Map(net.nodes.map(n=>[n.key,n]));
 const line=(l:Network['edges'][number])=>{
  const out=l.src===key,other=byKey.get(out?l.dst:l.src)!;
  const label=l.kind==='inline'?'正文引用':labels[l.kind];
  const owned=csrf&&out&&l.mine&&l.kind!=='inline';
  return `<div class="kb-related"><small>${out?label+' →':'← '+label}</small><a target="_blank" rel="noopener" href="${other.href}">${esc(other.title)}</a>${owned?`<small>${l.shared?'已共享':'仅自己'}</small>`+form('unlink',{to:l.dst,kind:l.kind},'<button>解除</button>'):''}</div>`;
 };
 const lines=net.edges.map(line).join('');
 const manual=net.manual;
 const pageLink=(page:number,label:string)=>`<a data-relation-page href="${doc?docURL(id,doc)+'?':'/workspace/'+id+'?read=1&amp;'}relationPage=${page}#asset-knowledge">${label}</a>`;
 const pages=manual&&(manual.more||manual.page>1)?`<nav class="kb-line" aria-label="手动关系分页"><small>手动关系 · 第 ${manual.page} 页</small>${manual.page>1?pageLink(manual.page-1,'上一页'):''}${manual.more?pageLink(manual.page+1,'下一页'):''}</nav>`:'';
 const add=csrf?form('link',{to:''},`<select name="kind" aria-label="关系类型">${options}</select><button type="button" data-choose>选择文档或资产</button><label><input type="checkbox" name="shared" value="1"> 两端公开时共享</label><button class="kb-primary" disabled>添加关系</button>`):'';
 const docs=rows.filter(r=>r.parent===(doc||null));
 const link=doc?'?parent='+doc:'';
 const create=csrf?`<a class="kb-create" href="/workspace/${id}/docs/new${link}">新建子文档</a>`:'';
 const docsPanel=docs.length||csrf?`<section><header><h2>子文档</h2>${create}</header>
 ${docs.map(r=>`<div class="kb-related"><a href="${docURL(id,r.id)}">${esc(r.title)}</a>${csrf?`<small>${r.published?'随资产公开':r.shared?'受上级限制':'仅自己'}</small>`:''}</div>`).join('')||'<small>可添加使用手册、示例或排障说明，默认仅自己可见。</small>'}</section>`:'';
 const indexing=csrf&&files.length?`<section><header><h2>附件检索</h2><small>${esc(Object.hasOwn(status,result)?status[result]:'手动解析已保存的附件')}</small></header>
 ${files.map(f=>{
 const parsed=indexed.find(i=>i.file_id===f.id);
 return form('index',{file:f.id},`<span>${esc(f.name)}</span><small>${parsed?(parsed.truncated?'已部分解析':'已可检索'):''}</small><button>${parsed?'重新解析':'解析附件'}</button>`);}).join('')}</section>`:'';
 if(!docsPanel&&!lines&&!csrf)return '';
 return `<div class="kb kb-panel" id="asset-knowledge">${docsPanel}
 ${lines||csrf?`<section><header><h2>关系与反向链接</h2>${help}</header>${pages}${manual?.edges.map(line).join('')||''}${net.truncated?'<small>'+(manual?'正文引用及反向链接':'关系')+'仅展示前 300 条</small>':''}${lines}${add}</section>`:''}
 ${indexing}<span data-knowledge-state role="status"></span></div>`;
}
export const chart=`<section id="relations-panel" class="kb-chart" hidden><header><div><strong>关系图谱</strong> ${help}</div><small data-graph-status></small></header><div class="kb-map"><svg data-network role="group" aria-label="资产关系图"></svg><aside data-node></aside></div></section>`;

type DocumentBody={body:string;bodyHtml?:string};
export function documentPage(id:string,rows:Entry[],csrf:string,assetTitle:string,editing:boolean,n?:Entry,data?:DocumentBody,parent=''){
 const back=csrf?'/workspace/'+id+'?read=1':'/assets/'+id;
 const trail=lineage(rows,n?.parent??parent);
 const crumb=`<div class="kb-crumb"><a href="${back}">${esc(assetTitle)}</a>${trail.map(r=>` / <a href="${docURL(id,r.id)}">${esc(r.title)}</a>`).join('')} / 子文档</div>`;
 if(editing)return `<div class="kb kb-writing">${crumb}<form id="studio-edit" data-note method="post" action="${endpoint(id)}">
 ${hidden({csrf,action:n?'save':'create',document:n?.id||'',version:String(n?.version??0)})}
 <div class="kb-heading"><a href="${n?docURL(id,n.id):back}">← 返回</a><small data-note-state role="status">手动保存</small><button class="kb-primary">保存文档</button></div>
 <input name="title" required maxlength="120" aria-label="文档标题" placeholder="文档标题" value="${esc(n?.title||'')}">
 <div class="kb-line"><select name="parent" aria-label="上级文档"><option value="">直接置于资产下</option>${rows.filter(r=>!n||!lineage(rows,r.id).includes(n)).map(r=>`<option value="${r.id}"${r.id===(n?.parent??parent)?' selected':''}>${esc(location(rows,r.id))}</option>`).join('')}</select>
 <label><input type="checkbox" name="shared" value="1"${n?.shared?' checked':''}> 随资产和上级文档可见</label></div>
 <div data-rich-editor><label class="sr-only" for="kb-text">文档正文</label><textarea id="kb-text" data-rich-source name="body" maxlength="40000">${esc(data?.body||'')}</textarea><template data-rich-initial>${esc(data?.bodyHtml||'')}</template></div>
 </form></div><script type="module" src="/document-editor.mjs"></script>`;
 if(!n||!data)return '';
 return `<article class="kb kb-writing">${crumb}<div class="kb-heading"><h1>${esc(n.title)}</h1>${csrf?'<a class="kb-primary" href="?edit=1">编辑文档</a>':''}</div>
 <small>${n.published?'随资产公开':n.shared?'受上级限制':'仅自己'} · 版本 ${n.version}</small>
 <div class="document-prose kb-prose">${data.bodyHtml||renderBody(data)}</div>
 ${csrf?`<details><summary>移除文档</summary><form class="kb-line" method="post" action="${endpoint(id)}">${hidden({csrf,action:'remove',document:n.id,version:String(n.version)})}<label><input type="checkbox" required> 确认删除此文档</label><button>删除文档</button></form></details>`:''}</article>`;
}
