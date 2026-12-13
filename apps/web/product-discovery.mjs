import { mountGraph } from '/asset-topology.mjs';
import { buildCatalog } from '/prototype/src/data.mjs';
import { atlasBounds, atlasTopics, customTopicSlot } from '/prototype/src/atlas.mjs';
import { initialState } from '/prototype/src/state.mjs';
import { enhanceSelect } from '/prototype/src/compact-select.mjs';
import {connectSky} from '/index-rail.mjs';
import {escapeHTML as escape, inspectorHTML} from '/prototype/src/views.mjs';
import { reveal } from '/prototype/src/motion.mjs';

const $=id=>document.getElementById(id);
const {themes:defaultThemes}=buildCatalog();
const initial=JSON.parse($('discover-context').textContent);
const buildThemes=topics=>topics.map(t=>({...defaultThemes.find(d=>d.id===t.id)??(t.id==='__unassigned'?{x:495,y:Math.max(635,...topics.filter(other=>other.slot>=5&&other.slot<20).map(other=>customTopicSlot(other.slot-5).y+140)),rx:116,ry:60,color:'#65758c',custom:true}:customTopicSlot(t.slot-5)),...t}));
let themes=buildThemes(initial.topics),mixed=initial.mixed;
let onlyDeleted=initial.onlyDeleted;
const types={prompt:'Prompt',skill:'Skill',tool:'Tool',agent:'Agent',ai_app:'AI App'};
const subtypes={mcp_server:'MCP Server',api:'API',cli:'CLI',plugin:'插件',other:'其他'};
function points(raw){
 const count=new Map();
 return raw.map(a=>{
 const theme=themes.find(t=>t.id===a.topic)??themes[0], i=count.get(theme.id)??0;
 count.set(theme.id,i+1);
 const angle=i*2.399963,r=Math.sqrt((i+1)/(i+38)),x=theme.x+Math.cos(angle)*r*(theme.rx??150),y=theme.y+Math.sin(angle)*r*(theme.ry??67);
 return {x,y,color:theme.color,visibility:a.visibility??'public',mine:a.mine,id:a.id,type:types[a.type],subtype:subtypes[a.subtype]??'',title:a.title||'未命名资产',description:a.summary,author:a.author??'',updated:a.updated?.slice(0,10)??'',tags:[theme.name,...a.tags.split(/[,，、]/).map(t=>t.trim()).filter(Boolean)],topic:theme.name,featured:i===0};
 });
}
let raw=JSON.parse($('discover-data').textContent), assets=points(raw), total=initial.total,next=initial.next, request;
let preference;try{preference=localStorage.getItem('aidatastory-live-view');}catch{}
let state=initialState(preference==='list'||(!preference&&matchMedia('(max-width:767px)').matches)?'list':'graph'), graph, limit=24,listScroll=0;
const incoming=new URLSearchParams(location.search);
if(['graph','list'].includes(incoming.get('view')))state.view=incoming.get('view');
state.query={text:(incoming.get('q')??'').slice(0,200),tag:(incoming.get('tag')??'').slice(0,80),type:'',subtype:'',topic:themes.some(t=>t.name===incoming.get('topic'))?incoming.get('topic'):''};
const [type,subtype='']=(incoming.get('type')??'').split(':');
if(Object.values(types).includes(type)){state.query.type=type;state.query.subtype=type==='Tool'&&Object.values(subtypes).includes(subtype)?subtype:'';}
const typeSelect=$('asset-type'), sort=$('list-sort'), topic=$('topic-filter'), search=$('search-input'), tag=$('tag-filter');
const resultsPanel=$('results'), live=$('status'), context=$('context');
search.value=state.query.text;tag.value=state.query.tag;
resultsPanel.setAttribute('aria-busy','false');
const feedback=document.createElement('div');
feedback.className='discovery-feedback';feedback.hidden=true;
const warning=document.createElement('span');
warning.textContent='暂时无法更新资产，当前仍显示上次成功加载的结果。';
const retry=document.createElement('button');
retry.type='button';retry.className='secondary';retry.textContent='重试加载';
feedback.append(warning,retry);resultsPanel.before(feedback);
let loading=false,failed=false,retryAppend=false,pendingQuery;
retry.onclick=()=>{search.focus({preventScroll:true});void load(retryAppend);};
if(['updated','title'].includes(incoming.get('sort')))sort.value=incoming.get('sort');
for(const t of themes)topic.add(new Option(t.name,t.name));
const typeControl=enhanceSelect(typeSelect),sortControl=enhanceSelect(sort),topicControl=enhanceSelect(topic);
const empty=$('empty-state');
const clear=empty.querySelector('[data-clear]');
const defaultHint=empty.querySelector('p').textContent;
const defaultTitle=empty.querySelector('h2').textContent;
const emptyIcon=document.querySelector('.input-field .ix-icon').cloneNode(true);
empty.querySelector('span').replaceChildren(emptyIcon);
function showEmpty(q){
 const unfiltered=!q.type&&!q.topic&&!q.text&&!q.tag;
 const following=unfiltered&&incoming.get('feed')==='following';
 const deleted=unfiltered&&onlyDeleted;
 empty.querySelector('h2').textContent=following?'暂无关注动态':deleted?'没有已删除的资产':unfiltered?'这里还没有资产':defaultTitle;
 empty.querySelector('p').textContent=following?'关注作者后，他们公开的资产会出现在这里。':deleted?'清除筛选，返回可见资产列表。':unfiltered?'有新资产时会显示在这里。':defaultHint;
 emptyIcon.querySelector('use').setAttribute('href',following?'#ix-star':deleted?'#ix-deleted':'#ix-search');
 clear.hidden=unfiltered&&!following&&!deleted;
 clear.textContent=following?'浏览全部资产':'清除筛选';
 clear.onclick=following?()=>location.assign('/discover?view='+state.view):reset;
}
const heading=$('ix-discover'), discovery=$('discovery');
const toolbar=discovery.querySelector('.searchbar');
const actions=discovery.querySelector('.context-actions');
const sortWrap=discovery.querySelector('.list-sort-wrap');
const tabs=discovery.querySelector('.feed-tabs');
const viewSwitch=toolbar.querySelector('.view-switch');
const filters=[topic.closest('label'),tag.closest('label')];
connectSky($('asset-list'));

// Reuse the actual form and menu triggers so both views share filter state.
function layoutList(list){
 if(list===discovery.classList.contains('ix-list'))return;
 discovery.classList.toggle('ix-list',list);
 heading.hidden=!list;
 if(list){
   viewSwitch.before(...filters,sortWrap);
   if(tabs){
     context.before(tabs);
     for(const a of tabs.querySelectorAll('a')){
       const url=new URL(a.href);url.searchParams.set('view','list');a.href=url;
     }
   }
 }else{
   actions.prepend(...filters);
   $('list-panel').prepend(sortWrap);
   if(tabs){
     toolbar.after(tabs);
     for(const a of tabs.querySelectorAll('a')){
       const url=new URL(a.href);url.searchParams.delete('view');a.href=url;
     }
   }
 }
}
function listRow(a,index){
 const id=escape(a.id),kind=Object.keys(types).find(key=>types[key]===a.type);
 const statusLabel=({deleted:'已删除',draft:'草稿',private:'私有',public:'公开',hidden:'已隐藏'})[a.visibility]??'';
 const tags=a.tags.slice(1,4).map(t=>`<span>${escape(t)}</span>`).join('');
 const label=escape(a.title);
 return `<article class="asset-row ix-line ${a.visibility==='deleted'?'is-deleted':''} ${a.id===state.selectedId?'selected':''}" id="row-${id}" data-point="${index}">
   <span class="ix-glyph"><svg class="ix-icon" aria-hidden="true"><use href="#ix-${kind}"/></svg></span>
   <div class="asset-row-content ix-description">
     <h2><a id="row-title-${id}" href="${escape(detail(a.id))}" title="${label}">${label}</a><small>${escape(a.type)}${a.subtype?'<span> · '+escape(a.subtype)+'</span>':''}</small></h2>
     <p>${escape(a.description)}</p>
   </div>
   <div class="ix-topic"><span>${escape(a.topic)}</span><div>${tags}</div></div>
   <div class="ix-author"><span>${escape(a.author)}</span><time>${escape(a.updated)}</time></div>
   <span class="ix-state" data-state="${escape(a.visibility)}">${statusLabel}${a.mine&&a.visibility!=='deleted'?' · 我的':''}</span>
   <button type="button" class="ix-action" data-locate="${id}" title="在星图定位" aria-label="在星图定位" aria-describedby="row-title-${id}"><svg class="ix-icon" aria-hidden="true"><use href="#ix-locate"/></svg></button>
 </article>`;
}
function save(){
 const q=state.query,url=new URL(location.href);
 for(const [key,value] of Object.entries({q:q.text,tag:q.tag,type:q.type+(q.subtype?':'+q.subtype:''),topic:q.topic,view:state.view,sort:sort.value==='relevance'?'':sort.value})){if(value)url.searchParams.set(key,value);else url.searchParams.delete(key);}
 history.replaceState(null,'',url);
}
function detail(id){
 const record=assets.find(a=>a.id===id);
 const from=encodeURIComponent(location.pathname+location.search);
 if(record?.visibility==='deleted'||(record?.mine&&record.visibility!=='public'))return '/workspace/'+encodeURIComponent(id)+'?read=1&from='+from;
 return '/assets/'+encodeURIComponent(id)+'?from='+from;
}
function clean(markup){return markup.replace(/href="#\/asset\/([a-f0-9-]+)"/g,(_,id)=>`href="${detail(id)}"`).replaceAll('<span>示例</span>','').replace('<p class="inspector-note">示例记录，不代表平台真实库存或可运行服务。</p>','').replace(/ style="--theme:(#[0-9a-f]{6})"/gi,' data-theme="$1"');}
function showStatus(){
 live.textContent=loading?'正在更新资产…':failed?'资产暂未更新':`${total} 条${onlyDeleted?'已删除':mixed?'可见':'公开'}资产${next?' · 当前载入 '+assets.length+' 条':''}`;
 resultsPanel.setAttribute('aria-busy',String(loading));
 feedback.hidden=!failed;
 const summary=$('list-summary');
 if(summary)summary.textContent=loading?'正在查找…':`${total} 条资产${next?'，已载入 '+assets.length+' 条':''}`;
 $('more-points').disabled=loading||failed;$('more-results').disabled=loading||failed;
}
function showFilters(){
 const {type,subtype,topic,text,tag}=state.query;
 const all=document.createElement('span');all.className='chip';all.textContent=onlyDeleted?'已删除 · 仅管理员':mixed?'公开 + 我的资产':incoming.get('feed')==='following'?'关注作者的公开资产':'全部公开资产';
 const controls=[['类型',subtype||type,{type:'',subtype:''}],['主题',topic,{topic:''}],['关键词',text,{text:''}],['标签',tag,{tag:''}]];
 context.replaceChildren(all,...controls.filter(([,value])=>value).map(([label,value,patch])=>{
  const button=document.createElement('button');
  button.type='button';button.className='chip filter-chip';button.textContent=value+' ×';
  button.setAttribute('aria-label','移除'+label+'筛选：'+value);
  button.onclick=()=>{search.focus({preventScroll:true});change(patch);};
  return button;
 }));
}
function render({fit=false}={}){
 const q=state.query, results=assets;
 const visibleThemes=themes.filter(t=>t.id!=='__unassigned'||results.some(a=>a.topic===t.name)||q.topic===t.name);
 const themesInView=atlasTopics(visibleThemes,results,{browse:!onlyDeleted&&!q.text&&!q.type&&!q.tag,topic:q.topic});
 const map=state.view==='graph'&&(results.length>0||themesInView.length>0);
 layoutList(state.view==='list');
 $('discovery').classList.toggle('graph-mode',map);
 $('graph-panel').hidden=!map;
 $('list-panel').hidden=state.view!=='list'||!results.length;
 empty.hidden=map||results.length>0;
 if(!empty.hidden)showEmpty(q);
 $('graph-view').setAttribute('aria-pressed',String(state.view==='graph'));
 $('list-view').setAttribute('aria-pressed',String(state.view==='list'));
 $('more-points').hidden=!next;
 document.querySelector('.map-caption').textContent='实线：主题归属 · 虚线：共同标签 · 微粒为装饰，不计入资产';
 showStatus();showFilters();
 topic.value=q.topic;typeSelect.value=q.type+(q.subtype?':'+q.subtype:'');typeControl.sync();sortControl.sync();topicControl.sync();
 const selected=results.find(a=>a.id===state.selectedId);
 const inspector=$('inspector'),previousSelection=inspector.dataset.asset;
 inspector.hidden=!map||!selected;
 if(selected&&map&&previousSelection!==selected.id){
  inspector.innerHTML=clean(inspectorHTML(selected));inspector.dataset.asset=selected.id;
  reveal(inspector,'inspector');
 }else if(!selected){inspector.replaceChildren();delete inspector.dataset.asset;}
 if(!map){graph?.destroy();graph=null;}
 if(map){
  const frame={assets:results,themes:themesInView,state,bounds:atlasBounds(visibleThemes),overview:!q.text&&!q.type&&!q.topic&&!q.tag};
  try{
   if(!graph)graph=mountGraph($('universe'),{...frame,onSelect:id=>{state.selectedId=id;render();},onTopic:value=>change({topic:value}),onType:value=>change({type:value,subtype:''}),onCameraChange:camera=>{state.camera=camera;}});
   else graph.update(frame);
   if(fit)requestAnimationFrame(()=>graph?.fit());
  }catch{graph?.destroy();graph=null;setView('list');return;}
 }
 if(state.view==='list'){
  if(selected)limit=Math.max(limit,results.indexOf(selected)+1);
  const visible=results.slice(0,limit);
  $('asset-list').innerHTML=visible.map(listRow).join('');
  $('more-results').hidden=limit>=results.length&&!next;
 }
}
async function load(append=false){
 const query=new URLSearchParams(location.search);
 if(append&&next)query.set('cursor',next);
 // A tag field can emit change and implicit form submission on the same Enter.
 if(loading&&pendingQuery===query.toString())return;
 pendingQuery=query.toString();
 request?.abort();const active=new AbortController();request=active;
 retryAppend=append;loading=true;failed=false;showStatus();
 try{
  const response=await fetch('/discovery-data?'+query,{signal:active.signal});
  if(!response.ok)throw Error();
  const data=await response.json();if(active.signal.aborted)return;
  if(!append)raw=[];
  raw=[...new Map([...raw,...data.items].map(a=>[a.id,a])).values()];
  mixed=data.mixed;themes=buildThemes(data.topics);
  if([...topic.options].slice(1).map(t=>t.value).join('\0')!==themes.map(t=>t.name).join('\0'))topic.replaceChildren(new Option('全部主题',''),...themes.map(t=>new Option(t.name,t.name)));
  assets=points(raw);total=data.total;next=data.next_cursor;loading=false;render({fit:!append});
 }catch{if(!active.signal.aborted){loading=false;failed=true;showStatus();}}
}
function change(patch){
 if(Object.hasOwn(patch,'text'))search.value=patch.text;
 if(Object.hasOwn(patch,'tag'))tag.value=patch.tag;
 state.query={...state.query,...patch};state.selectedId=null;limit=24;save();void load();
}
function setView(view,id=null){
 if(state.view==='list')listScroll=window.scrollY;
 state.view=view;if(id)state.selectedId=id;
 try{localStorage.setItem('aidatastory-live-view',view);}catch{}
 save();render();reveal($(view==='list'?'list-panel':'graph-panel'),'view');
 if(id)requestAnimationFrame(()=>view==='graph'?graph?.focus(id):$('row-'+id)?.scrollIntoView({block:'center'}));
 else if(view==='list')requestAnimationFrame(()=>window.scrollTo({top:listScroll,behavior:'instant'}));
}
const reset=()=>{
 if(onlyDeleted){
  onlyDeleted=false;
  const u=new URL(location.href);u.searchParams.delete('deleted');history.replaceState(null,'',u);
  $('deleted-filter')?.setAttribute('aria-pressed','false');
 }
 sort.value='relevance';change({text:'',tag:'',type:'',subtype:'',topic:''});
};
const deletedFilter=$('deleted-filter');
if(deletedFilter)deletedFilter.onclick=()=>{
 onlyDeleted=!onlyDeleted;
 deletedFilter.setAttribute('aria-pressed',String(onlyDeleted));
 const url=new URL(location.href);if(onlyDeleted)url.searchParams.set('deleted','1');else url.searchParams.delete('deleted');
 url.searchParams.delete('restored');history.replaceState(null,'',url);
 change({});
};
$('search-form').onsubmit=e=>{e.preventDefault();change({text:search.value.trim(),tag:tag.value.trim()});};
tag.onchange=()=>{const value=tag.value.trim();if(value!==state.query.tag)change({text:search.value.trim(),tag:value});};
typeSelect.onchange=()=>{const [type,subtype='']=typeSelect.value.split(':');change({type,subtype,text:search.value.trim()});};
topic.onchange=()=>change({topic:topic.value,text:search.value.trim()});
sort.onchange=()=>{limit=24;save();void load();};
$('reset-query').onclick=reset;
$('graph-view').onclick=()=>setView('graph');$('list-view').onclick=()=>setView('list');
$('more-results').onclick=()=>{limit+=24;if(limit>assets.length&&next)void load(true);else render();};
$('more-points').onclick=()=>{if(next)void load(true);};
$('zoom-in').onclick=()=>graph?.zoom(1.25);$('zoom-out').onclick=()=>graph?.zoom(.8);$('fit-view').onclick=()=>graph?.fit();
$('results').addEventListener('click',e=>{
 const button=e.target.closest('button');if(!button)return;
 if(button.dataset.detail)location.assign(detail(button.dataset.detail));
 else if(button.dataset.locate)setView('graph',button.dataset.locate);
 else if(button.dataset.showList)setView('list',button.dataset.showList);
 else if(button.hasAttribute('data-close-inspector')){state.selectedId=null;render();}
});
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&!$('inspector').hidden&&!document.querySelector(':popover-open')){
  state.selectedId=null;render();$('graph-view').focus({preventScroll:true});
 }
});
window.addEventListener('pageshow',e=>{if(e.persisted)void load();});
let hidden=false;document.addEventListener('visibilitychange',()=>{if(document.hidden)hidden=true;else if(hidden){hidden=false;void load();}});
save();render();
$('discovery').dataset.ready='true';
