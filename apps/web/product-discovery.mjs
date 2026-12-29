import {listTail} from '/list-tail.mjs';
import {mountColumns,setupSearch,validSearch} from '/catalog-columns.mjs';
import {mountFocus} from '/asset-focus.mjs';
import { mountGraph } from '/asset-topology.mjs';
import { atlasBounds, atlasTopics, topicLayout } from '/discovery-atlas.mjs';
import { initialState } from '/discovery-state.mjs';
import { enhanceSelect } from '/discovery-compact-select.mjs';
import { semanticMatch, highlight, escapeHTML as esc } from '/discovery-views.mjs';

const catalogClock=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
function catalogRow(a){
 const id=esc(a.id),title=esc(a.title);
 const related=semanticMatch(a,state.query.text,actual);
 const hit=!related&&a.matched_fields?.includes('body')&&a.snippet;
 const description=hit?'正文 · '+hit:a.description||'暂无说明';
 const type=a.type==='AI App'?'App':a.type;
 const status=({public:'公开',team:'团队',private:'私有',draft:'草稿',hidden:'已隐藏',deleted:'已删除'})[a.visibility];
 const tags=a.tags.slice(1).filter(t=>t!==a.topic);
 return `<article class="asset-row catalog-grid catalog-entry ${a.visibility==='deleted'?'is-deleted':''} ${a.id===state.selectedId?'selected':''}" id="row-${id}">
  <div class="catalog-name asset-row-content"><div class="asset-symbol"><img src="/atlas-media/${esc(type)}.png" alt=""></div>
   <div><h2><a href="${esc(detail(a.id))}" data-detail="${id}" title="${title}">${related?title:highlight(a.title,state.query.text)}</a></h2><div class="catalog-author">${esc(a.author)}${a.revision?' · 修订 '+esc(a.revision.slice(0,8)):''}${a.teamRevision?' · 团队 '+esc(a.teamRevision.slice(0,8)):''}</div></div></div>
  <div class="catalog-description" title="${esc(description)}">${hit?'正文 · '+highlight(hit,state.query.text):(related?'<strong class="related-label">语义相关</strong> ':'')+esc(description)}</div>
  <div class="catalog-topic row-meta"><span class="asset-topic">${esc(a.topic)}</span></div>
  <div class="catalog-tags" title="${esc(tags.join('、'))}"><div class="tag-lines">${tags.map(t=>`<span>${esc(t)}</span>`).join('')||'—'}</div></div>
  <div class="catalog-type">${esc(type)}${a.subtype?`<small>${esc(a.subtype)}</small>`:''}</div>
  <div class="catalog-state" data-state="${esc(a.visibility)}">${esc(status)}${a.modified?' · 有修改':''}${a.mine?' · 我的':''}</div>
  <time>${esc(a.displayTime)}</time>
  <div class="row-actions catalog-actions"><button class="secondary" data-detail="${id}">查看资产</button><button class="locate" data-locate="${id}">在星图定位</button></div>
 </article>`;
}
import { reveal } from '/discovery-motion.mjs';

const $=id=>document.getElementById(id);
const initial=JSON.parse($('discover-context').textContent);
function buildThemes(topics){
 const bottom=Math.max(635,...topics.filter(t=>t.slot>=5&&t.slot<20).map(t=>topicLayout(t.slot).y+140));
 const unassigned={x:495,y:bottom,rx:116,ry:60,color:'#65758c',custom:true};
 return topics.map(t=>({...(t.id==='__unassigned'?unassigned:topicLayout(t.slot)),...t}));
}
function themesFor(topics,rows){
 const known=new Set(topics.map(t=>t.id));
 if(!known.has('__unassigned')&&rows.some(a=>!known.has(a.topic))){
  return buildThemes([...topics,{id:'__unassigned',name:'未分类',slot:20}]);
 }
 return buildThemes(topics);
}
let raw=JSON.parse($('discover-data').textContent);
let topicData=initial.topics;
let themes=themesFor(topicData,raw),mixed=initial.mixed;
let onlyDeleted=initial.onlyDeleted;
const types={prompt:'Prompt',skill:'Skill',tool:'Tool',agent:'Agent',ai_app:'AI App'};
const subtypes={mcp_server:'MCP Server',api:'API',cli:'CLI',plugin:'插件',other:'其他'};
function points(raw){
 const count=new Map();
 return raw.map(a=>{
 const theme=themes.find(t=>t.id===a.topic)??themes.find(t=>t.id==='__unassigned'), i=count.get(theme.id)??0;
 count.set(theme.id,i+1);
 const angle=i*2.399963,r=Math.sqrt((i+1)/(i+38)),x=theme.x+Math.cos(angle)*r*(theme.rx??150),y=theme.y+Math.sin(angle)*r*(theme.ry??67);
 return {x,y,color:theme.color,revision:a.revision_id,teamRevision:a.team_revision,visibility:a.visibility??'public',mine:a.mine,modified:a.modified,id:a.id,type:types[a.type],subtype:subtypes[a.subtype]??'',title:a.title||'未命名资产',description:a.summary,matched_fields:a.matched_fields,snippet:a.snippet,author:a.author??'',displayTime:Number.isFinite(Date.parse(a.updated))?catalogClock.format(new Date(a.updated)):'—',updated:a.updated?.slice(0,10)??'',tags:[theme.name,...a.tags.split(/[,，、]/).map(t=>t.trim()).filter(Boolean)],topic:theme.name,featured:i===0};
 });
}
let assets=points(raw), total=initial.total,next=initial.next, request;
let preference;try{preference=localStorage.getItem('aidatastory-live-view');}catch{}
let state=initialState(preference==='list'||(!preference&&matchMedia('(max-width:767px)').matches)?'list':'graph'), graph, limit=24,listScroll=0;
const incoming=new URLSearchParams(location.search);
if(['graph','list','relations'].includes(incoming.get('view')))state.view=incoming.get('view')==='list'?'list':'graph';
state.query={text:incoming.get('q')??'',tag:(incoming.get('tag')??'').slice(0,80),type:'',subtype:'',topic:themes.some(t=>t.name===incoming.get('topic'))?incoming.get('topic'):''};
const [type,subtype='']=(incoming.get('type')??'').split(':');
if(Object.values(types).includes(type)){state.query.type=type;state.query.subtype=type==='Tool'&&Object.values(subtypes).includes(subtype)?subtype:'';}
const typeSelect=$('asset-type'), sort=$('list-sort'), topic=$('topic-filter'), search=$('search-input'), tag=$('tag-filter');
let loadedPages=1,pinnedFulltext=false;
let mode=incoming.get('mode')||'',actual=initial.search?.effective_mode||mode;
const resultsPanel=$('results'), live=$('status'), context=$('context');
const lookup=id=>assets.find(a=>a.id===id);
const inspector=$('inspector');
const focus=mountFocus(inspector,{types,lookup,onHighlight:(...args)=>graph?.highlight(...args),onRevoked:()=>void load(),onUpdate:current=>{
 state.selectedId=current?.center.id??null;
 resultsPanel.classList.toggle('focused',!!current);
 // Deleted assets have an inspector, but stay selected on the panorama.
 const projection=current?.center.visibility==='deleted'?null:current;
 document.querySelector('.map-caption').textContent=projection
  ?(projection.groups.length?'箭头表示直接关联 · 选择相邻星点继续探索':'按 Esc 或选择「全景」返回星图')
  :'实线：主题归属 · 虚线：共同标签 · 微粒为装饰，不计入资产';
 graph?.focus(projection);
}});
search.value=state.query.text;tag.value=state.query.tag;
resultsPanel.setAttribute('aria-busy','false');
const feedback=document.createElement('div');
feedback.className='discovery-feedback';feedback.hidden=true;
const warning=document.createElement('span');
warning.textContent='暂时无法更新资产，当前仍显示上次成功加载的结果。';
const retry=document.createElement('button');
retry.type='button';retry.className='secondary';retry.textContent='重试加载';
feedback.append(warning,retry);resultsPanel.before(feedback);
let loading=false,failed=false,retryAppend=false;
retry.onclick=()=>{search.focus({preventScroll:true});void load(retryAppend);};
for(const [id,label] of [['old','最早更新'],['title_desc','名称倒序'],['topic','主题正序'],['topic_desc','主题倒序'],['type','类型正序'],['type_desc','类型倒序'],['status','状态正序'],['status_desc','状态倒序']])sort.add(new Option(label,id));
if([...sort.options].some(o=>o.value===incoming.get('sort')))sort.value=incoming.get('sort');
const bar=document.querySelector('.contextbar');
function filterSelect(key,label,values){
 const input=document.createElement('select');
 input.className='catalog-filter';input.setAttribute('aria-label',label);
 for(const [id,text] of values)input.add(new Option(text,id));
 input.value=incoming.get(key)||'';
 input.onchange=()=>change({});
 live.before(input);return input;
}
const statusFilter=filterSelect('status','资产状态',[['','全部状态'],['public','公开'],...(mixed?[['private','私有'],['draft','草稿'],['hidden','已隐藏']]:[])]);
statusFilter.disabled=onlyDeleted;
const saved=filterSelect('saved','收藏与 Star',[['','全部'],['favorite','我的收藏'],['star','我的 Star']]);
saved.hidden=bar.dataset.account==='guest';
saved.title='全部 / 我的收藏 / 我的 Star';
const days=filterSelect('days','更新时间',[['','全部时间'],['7','近 7 天'],['30','近 30 天'],['90','近 90 天']]);
setupSearch(search);
const cluster=document.createElement('button');
cluster.type='button';cluster.textContent='聚合密集主题';cluster.setAttribute('aria-pressed','false');
cluster.onclick=()=>{
 state.aggregate=!state.aggregate;
 cluster.setAttribute('aria-pressed',String(state.aggregate));cluster.textContent=state.aggregate?'展开星点':'聚合密集主题';
 render();
};
$('more-points').before(cluster);
for(const t of themes)topic.add(new Option(t.name,t.name));
const typeControl=enhanceSelect(typeSelect),sortControl=enhanceSelect(sort),topicControl=enhanceSelect(topic);
function save(){
 const q=state.query,url=new URL(location.href);
 url.searchParams.delete('cursor');
 for(const [key,value] of Object.entries({mode,q:q.text,tag:q.tag,status:statusFilter.value,saved:saved.value,days:days.value,type:q.type+(q.subtype?':'+q.subtype:''),topic:q.topic,view:state.view,sort:sort.value==='relevance'?'':sort.value})){if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);}
 history.replaceState(history.state,'',url);
 for(const a of document.querySelectorAll('.feed-tabs a')){
  const tab=new URL(a.href);
  for(const field of ['mode','limit','q','type','topic','tag','sort','view','days','status','saved']){
   if(field==='status'&&tab.searchParams.has('feed')){tab.searchParams.delete(field);continue;}
   if(url.searchParams.has(field))tab.searchParams.set(field,url.searchParams.get(field));else tab.searchParams.delete(field);
  }
  a.href=tab.href;
 }
}
function detail(id){
 const record=focus.center?.id===id?focus.center:lookup(id);
 if(record?.href){
  const url=new URL(record.href,location.origin);
  if(url.origin===location.origin){
   url.searchParams.set('from',location.pathname+location.search);
   return url.pathname+url.search;
  }
 }
 const from=encodeURIComponent(location.pathname+location.search);
 if(record?.visibility==='deleted'||(record?.mine&&(record.modified||record.visibility!=='public'||!lookup(id))))return '/workspace/'+encodeURIComponent(id)+'?read=1&from='+from;
 return '/assets/'+encodeURIComponent(id)+'?from='+from;
}
function showStatus(){
 $('discovery').dataset.effectiveMode=actual;
 live.textContent=loading?'正在更新资产…':failed?'资产暂未更新':`${total} 条${onlyDeleted?'已删除':mixed?'可见':'公开'}资产${next?' · 当前载入 '+assets.length+' 条':''}`;
 resultsPanel.setAttribute('aria-busy',String(loading));
 feedback.hidden=!failed;
 const summary=$('list-summary');
 if(summary)summary.textContent=loading?'正在查找…':`找到 ${total} 条资产${state.query.topic?' · '+state.query.topic:''} · 选择一条开始探索`;
 $('more-points').disabled=loading||failed;
}
function showFilters(){
 const {type,subtype,topic,text,tag}=state.query;
 const all=document.createElement('span');all.className='chip';all.textContent=onlyDeleted?'已删除 · 仅管理员':incoming.get('scope')==='mine'?'我的资产':mixed?'全部可见资产':'全部公开资产';
 const controls=[['类型',subtype||type,{type:'',subtype:''}],['主题',topic,{topic:''}],['关键词',text,{text:''}],['标签',tag,{tag:''}]];
 context.replaceChildren(all,...controls.filter(([,value])=>value).map(([label,value,patch])=>{
  const button=document.createElement('button');
  button.type='button';button.className='chip filter-chip';button.textContent=value+' ×';
  button.setAttribute('aria-label','移除'+label+'筛选：'+value);
  button.onclick=()=>{search.focus({preventScroll:true});change(patch);};
  return button;
 }));
}
let appendRows,shown=0,restoring=true;
const cursors=new Set();
function extend(){
 const fragment=document.createElement('template');
 const rows=assets.slice(shown,limit);
 fragment.innerHTML=rows.map(catalogRow).join('');
 const appended=appendRows(fragment.content);
 shown+=appended.length;
 return {count:shown,next:shown<assets.length||next,total,added:appended.length,first:appended[0]?.querySelector('a')};
}
const tail=listTail($('more-results'),{start:$('asset-list'),step:async signal=>{
 if(loading||failed||state.view!=='list')return;
 if(shown>=assets.length&&next){
  const cursor=next;
  if(!await load(true,false,false,signal)||signal.aborted)return;
  cursors.add(cursor);
  if(cursors.has(next))next=null;
 }
 limit=shown+24;
 return extend();
}});
function render({fit=false}={}){
 tail.stop();
 const q=state.query, results=assets;
 const visibleThemes=themes.filter(t=>t.id!=='__unassigned'||results.some(a=>a.topic===t.name)||q.topic===t.name);
 const themesInView=atlasTopics(visibleThemes,results,{browse:!onlyDeleted&&!q.text&&!q.type&&!q.tag,topic:q.topic});
 const map=state.view==='graph'&&(results.length>0||(!q.text&&themesInView.length>0));
 $('discovery').classList.toggle('graph-mode',map);
 $('graph-panel').hidden=!map;
 $('list-panel').hidden=state.view!=='list'||!results.length;
 $('empty-state').hidden=map||results.length>0;
 $('graph-view').setAttribute('aria-pressed',String(state.view==='graph'));
 $('list-view').setAttribute('aria-pressed',String(state.view==='list'));
 $('more-points').hidden=!next;
 cluster.hidden=!!q.topic||!themes.some(t=>results.filter(a=>a.topic===t.name).length>8);
 document.querySelector('.map-caption').textContent='实线：主题归属 · 虚线：共同标签 · 微粒为装饰，不计入资产';
 showStatus();showFilters();
 topic.value=q.topic;typeSelect.value=q.type+(q.subtype?':'+q.subtype:'');typeControl.sync();sortControl.sync();topicControl.sync();
 const selected=results.find(a=>a.id===state.selectedId);
 if(!map){graph?.destroy();graph=null;}
 if(map){
  const frame={assets:results,themes:themesInView,state,bounds:atlasBounds(visibleThemes),overview:!q.text&&!q.type&&!q.topic&&!q.tag};
  try{
   if(!graph)graph=mountGraph($('universe'),{...frame,onSelect:item=>focus.select(item),onHighlight:id=>focus.highlight(id),onTopic:value=>change({topic:value}),onType:value=>change({type:value,subtype:''}),onCameraChange:camera=>{state.camera=camera;}});
   else graph.update(frame);
   if(fit)requestAnimationFrame(()=>graph?.fit());
  }catch{graph?.destroy();graph=null;setView('list');return;}
 }
 if(state.view==='list'){
  if(selected)limit=Math.max(limit,results.indexOf(selected)+1);
  const visible=results.slice(0,limit);
  $('asset-list').innerHTML='<div class="catalog-grid catalog-heading"><span>资产名称</span><span>资产说明</span><span>主题类型</span><span>标签</span><span>资产类型</span><span>资产状态</span><span>更新时间</span><span>操作</span></div>'+visible.map(catalogRow).join('');
  appendRows=mountColumns($('asset-list'),'discovery');
  shown=visible.length;
  tail.update(shown,shown<results.length||next,total);
  if(!restoring&&!loading&&!failed)tail.resume();
 }
}
async function load(append=false,refresh=false,restoreFallback=false,signal){
 if(!append){tail.stop();cursors.clear();}
 if(!append&&!refresh&&!restoring&&state.view==='list')window.scrollTo({top:0,behavior:'instant'});
 if(!refresh&&focus.center)focus.clear();
 request?.abort();const active=new AbortController();request=active;
 signal?.addEventListener('abort',()=>{active.abort();if(request===active){loading=false;showStatus();}},{once:true});
 const query=new URLSearchParams(location.search);
 if(append&&next)query.set('cursor',next);
 // When restoring a fallback, replay the full-text pages with their own cursors.
 const pinned=mode==='semantic'&&(restoreFallback||(refresh||append&&pinnedFulltext)&&actual==='fulltext');
 if(pinned)query.set('mode','fulltext');
 retry.hidden=false;
 warning.textContent='暂时无法更新资产，当前仍显示上次成功加载的结果。';
 retryAppend=append;loading=true;failed=false;showStatus();
 try{
  const pages=refresh?loadedPages:1;
  let data,count=append?loadedPages:0;
  const rows=append?[...raw]:[];
  for(let i=0;i<pages;i++){
   const response=await fetch('/discovery-data?'+query,{cache:'no-store',signal:active.signal});
   if(active.signal.aborted)return;
   const owner=response.headers.get('x-catalog-account');
   if([401,403].includes(response.status)||owner&&owner!==bar.dataset.account){resultsPanel.replaceChildren();location.replace('/discover');return;}
   if(response.status===400){retry.hidden=true;warning.textContent='筛选条件无效，请修改或重置筛选。';}
   if(!response.ok)throw Error();
   data=await response.json();if(active.signal.aborted)return;

   if(data.pagination_reset){rows.length=0;count=0;}
   rows.push(...data.items);count++;
   if(data.pagination_reset)break;
   if(!data.next_cursor)break;
   query.set('cursor',data.next_cursor);
  }
  if(data.pagination_reset){limit=24;state.selectedId=null;focus.clear();}
  const previous=actual;
  actual=data.effective_mode||mode;
  pinnedFulltext=pinned;
  loadedPages=count;
  const fresh=[...new Map(rows.map(a=>[a.id,a])).values()];
  if(refresh&&previous===actual&&JSON.stringify(fresh)===JSON.stringify(raw)&&JSON.stringify(data.topics)===JSON.stringify(topicData)&&data.total===total){
   next=data.next_cursor;loading=false;showStatus();focus.refresh();if(state.view==='list'&&!restoring)tail.resume();return;
  }
  raw=fresh;
  mixed=data.mixed;topicData=data.topics;themes=themesFor(topicData,raw);
  if([...topic.options].slice(1).map(t=>t.value).join('\0')!==themes.map(t=>t.name).join('\0'))topic.replaceChildren(new Option('全部主题',''),...themes.map(t=>new Option(t.name,t.name)));
  assets=points(raw);total=data.total;next=data.next_cursor;loading=false;
  if(refresh&&focus.center)focus.refresh();
  if(!lookup(state.selectedId)&&!focus.center)state.selectedId=null;
  if((signal||restoring&&append)&&!data.pagination_reset){showStatus();return true;}
  if(data.pagination_reset)cursors.clear();
  render({fit:!append&&!refresh});
  return true;
 }catch{if(!active.signal.aborted){loading=false;failed=!signal;showStatus();}}
}
function change(patch){
 if(Object.hasOwn(patch,'text')&&patch.text&&!validSearch(search))return;
 if(Object.hasOwn(patch,'text')){mode='';search.value=patch.text;search.setCustomValidity('');}
 if(Object.hasOwn(patch,'tag'))tag.value=patch.tag;
 state.query={...state.query,...patch};state.selectedId=null;limit=24;save();void load();
}
function setView(view,id=null){
 const selected=id||focus.center?.id||state.selectedId;
 if(focus.center)focus.clear();
 if(state.view==='list')listScroll=window.scrollY;
 state.view=view;state.selectedId=selected;
 try{localStorage.setItem('aidatastory-live-view',view);}catch{}
 save();
 render();reveal($(view+'-panel'),'view');
 if(selected&&view==='graph'&&graph)focus.select(lookup(selected));
 else if(selected)requestAnimationFrame(()=>$('row-'+selected)?.scrollIntoView({block:'center'}));
 else if(view==='list')requestAnimationFrame(()=>window.scrollTo({top:listScroll,behavior:'instant'}));
}
const reset=()=>{
 if(onlyDeleted){
  onlyDeleted=false;
  const u=new URL(location.href);u.searchParams.delete('deleted');history.replaceState(history.state,'',u);
  $('deleted-filter')?.setAttribute('aria-pressed','false');
 }
 statusFilter.disabled=false;statusFilter.value='';days.value='';saved.value='';
 mode='';sort.value='relevance';change({text:'',tag:'',type:'',subtype:'',topic:''});
};
const deletedFilter=$('deleted-filter');
if(deletedFilter)deletedFilter.onclick=()=>{
 onlyDeleted=!onlyDeleted;statusFilter.value='';statusFilter.disabled=onlyDeleted;
 deletedFilter.setAttribute('aria-pressed',String(onlyDeleted));
 const url=new URL(location.href);if(onlyDeleted)url.searchParams.set('deleted','1');else url.searchParams.delete('deleted');
 url.searchParams.delete('restored');history.replaceState(history.state,'',url);
 change({});
};
$('search-form').onsubmit=e=>{e.preventDefault();change({text:search.value.trim(),tag:tag.value.trim()});};
tag.onchange=()=>{const value=tag.value.trim();if(value!==state.query.tag)change({text:search.value.trim(),tag:value});};
typeSelect.onchange=()=>{const [type,subtype='']=typeSelect.value.split(':');change({type,subtype,text:search.value.trim()});};
topic.onchange=()=>change({topic:topic.value,text:search.value.trim()});
sort.onchange=()=>{limit=24;save();void load();};
$('reset-query').onclick=reset;
document.querySelector('[data-clear]').onclick=reset;
$('graph-view').onclick=()=>setView('graph');$('list-view').onclick=()=>setView('list');

$('more-points').onclick=()=>{if(next)void load(true);};
function leaveFocus(){
 const id=focus.center?.id;
 focus.clear();
 (document.querySelector('[data-star="'+id+'"]')??$('graph-view')).focus({preventScroll:true});
}
$('zoom-in').onclick=()=>graph?.zoom(1.25);$('zoom-out').onclick=()=>graph?.zoom(.8);$('fit-view').onclick=()=>focus.center?leaveFocus():graph?.fit();
$('results').addEventListener('click',e=>{
 const button=e.target.closest('button');if(!button)return;
 if(button.dataset.detail)location.assign(detail(button.dataset.detail));
 else if(button.dataset.locate)setView('graph',button.dataset.locate);
 else if(button.dataset.showList)setView('list',button.dataset.showList);
 else if(button.hasAttribute('data-close-inspector'))leaveFocus();
});
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&!e.defaultPrevented&&focus.center&&!document.querySelector(':popover-open'))leaveFocus();
});
window.addEventListener('pageshow',e=>{if(e.persisted)void load(false,true);});
let hidden=false;document.addEventListener('visibilitychange',()=>{if(document.hidden)hidden=true;else if(hidden){hidden=false;void load(false,true);}});
const returnKey='catalog:discover:'+bar.dataset.account;
// The assistant sits outside the catalog. Restore loaded pages without
// moving selection to a result that may not belong to the current filter.
document.addEventListener('click',e=>{
 const link=e.target.closest('#capture-chat .chat-result a[href^="/assets/"]');
 if(!link||link.target||e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return;
 const from=new URL(link.href).searchParams.get('from');
 if(!from||!from.startsWith('/discover?'))return;
 try{sessionStorage.setItem(returnKey,JSON.stringify({
  url:from.slice('/discover'.length),assistant:true,limit,actual,pages:loadedPages,top:window.scrollY
 }));}catch{}
});
resultsPanel.addEventListener('click',e=>{
 const el=e.target.closest('[data-detail],a[href]');
 if(!el)return;
 const id=focus.center?.id||el.dataset.detail||el.pathname?.match(/^\/(?:workspace|assets)\/([a-f0-9-]{36})$/)?.[1];
 if(!id)return;
 try{sessionStorage.setItem(returnKey,JSON.stringify({
  index:assets.findIndex(item=>item.id===id),top:$('row-'+id)?.getBoundingClientRect().top,left:$('asset-list').querySelector('.catalog-track')?.scrollLeft,
  control:el.tagName,url:location.search,id,limit,actual,pages:loadedPages,aggregate:state.aggregate,
  camera:graph?.snapshot()??state.camera,focus:focus.snapshot()
 }));}catch{}
},true);
async function restore(){
 let last;
 try{
  last=JSON.parse(sessionStorage.getItem(returnKey));sessionStorage.removeItem(returnKey);
 }catch{}
 if(last?.url!==location.search||(!last.assistant&&typeof last.id!=='string'))return;
 const query=location.search;
 if(mode==='semantic'&&last.actual==='fulltext'&&actual!=='fulltext'){
  await load(false,false,true);
  if(failed||location.search!==query)return;
 }
 for(let page=1;page<last.pages&&next;page++){
  const loaded=await load(true);
  if(!loaded||location.search!==query)return;
  if(last.actual!==actual){render();return;}
 }
 if(last.assistant){
  limit=Math.max(limit,Math.min(Number(last.limit)||24,assets.length));
  render();
  if(Number.isFinite(last.top))window.scrollTo({top:last.top,behavior:'instant'});
  return;
 }
 if(state.view==='graph'){
  if(last.camera&&['rx','ry','roll','zoom'].every(k=>Number.isFinite(last.camera[k]))){
   graph?.destroy();graph=null;state.camera=last.camera;
  }
  state.aggregate=!!last.aggregate;
  cluster.setAttribute('aria-pressed',String(state.aggregate));
  cluster.textContent=state.aggregate?'展开星点':'聚合密集主题';
 }else if(!lookup(last.id)){
  const neighbor=assets[Math.min(assets.length-1,last.index)];
  if(!neighbor){render();return;}
  last.id=neighbor.id;
  live.textContent='原记录已不可见，已定位到邻近记录';
 }
 limit=Math.max(limit,Math.min(Number(last.limit)||24,assets.length));
 state.selectedId=last.id;
 render();
 if(state.view==='graph'){
  if(graph&&!focus.restore(last.focus))focus.select(lookup(last.id));
 }
 else {
  const row=$('row-'+last.id);
  if(!row)return;
  row.querySelector(last.control==='BUTTON'?'button':'a')?.focus({preventScroll:true});
  $('asset-list').querySelector('.catalog-track').scrollLeft=last.left||0;
  if(Number.isFinite(last.top))window.scrollBy({top:row.getBoundingClientRect().top-last.top,behavior:'instant'});
  else row.scrollIntoView({block:'center'});
 }
}
save();render();void restore().finally(()=>{
 restoring=false;
 if(state.view==='list'&&!loading&&!failed)tail.resume();
});
$('discovery').dataset.ready='true';
