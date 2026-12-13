import {buildCatalog} from './data.mjs';
import {searchAssets} from './search.mjs';
import {initialState,transition,reconcile} from './state.mjs';
import {encodeState,decodeState} from './url-state.mjs';
import {mountGraph} from './graph.mjs?v=continuous-nebula-6';
import {enhanceSelect} from './compact-select.mjs';
import {reveal} from './motion.mjs';
import {listHTML,inspectorHTML,detailHTML,escapeHTML as e} from './views.mjs';
import {mountWorkbench} from './workbench.mjs';
import {workbenchRoute} from './workbench-model.mjs';
import {mountAccount} from './account.mjs';
import {accountRoute} from './account-model.mjs';
import {initialSocial,readSocial,writeSocial,socialAssets,changeSocial,discussionHTML,reportHTML} from './social.mjs';
import {TOPIC_SETTINGS_KEY,canManageTopics,writeTopics,mountRoleMenu} from './identity.mjs';
import {MAX_TOPICS,atlasTopics,atlasBounds} from './atlas.mjs';
const $=s=>document.querySelector(s),mobile=matchMedia('(max-width:767px)').matches;
let catalog=buildCatalog();
try{catalog=buildCatalog(JSON.parse(localStorage.getItem(TOPIC_SETTINGS_KEY)||'[]'));}catch{}
let {assets,themes}=catalog;
const typeControl=enhanceSelect($('#asset-type')),sortControl=enhanceSelect($('#list-sort'));
let preference;try{preference=localStorage.getItem('aidatastory-view');}catch{}
let state=initialState(preference==='list'||(!preference&&mobile)?'list':'graph'),results=[],graph=null,limit=24,logged=false,feed='recommended',noticeAction=null,toastTimer,fromDiscovery=false,rendering=false;
const initialDetail=location.hash.startsWith('#/asset/');
let social=initialSocial();
try{social=readSocial(localStorage);}catch{}
function go(hash,replace=false){history[replace?'replaceState':'pushState']({discovery:state},'',hash);route();}
const workbench=mountWorkbench($('#workbench'),{themes:()=>themes,toast,authorName:()=>account.profile.name,savedAssets:()=>socialAssets(social,publicRecords(),'saved'),onIdentity:value=>{logged=value;if(!value)feed='recommended';showIdentity();},go});
logged=workbench.logged;
const publicRecords=()=>[...workbench.publicRecords(),...assets];
const account=mountAccount($('#account'),{isLogged:()=>logged,publicRecords,toast,themes:()=>themes,isFollowing:id=>social.following.includes(id),signOut:()=>{workbench.setLogged(false);go('#/discover',true);toast('已退出模拟身份；本地记录保留。');}});
const findPublic=id=>publicRecords().find(a=>a.id===id&&a.visibility==='public');
function queryResults(){const all=publicRecords();return searchAssets(feed==='following'?socialAssets(social,all,'following'):all,state.query);}
function save(replace=true){if(location.hash.startsWith('#/asset/')||workbenchRoute(location.hash)||accountRoute(location.hash))return;const url=`#/discover?${encodeState(state)}`;history[replace?'replaceState':'pushState']({discovery:state},'',url);}
function showIdentity(){
 const admin=canManageTopics(workbench.role);
 $('#identity').textContent=admin?'管理员 · 身份切换':logged?'普通用户 · 身份切换':'访客 · 身份切换';
 $('#manage-topics').hidden=!admin;
 if(!admin&&$('#topic-manager').open)$('#topic-manager').close();
}
function toast(text){clearTimeout(toastTimer);$('#toast').textContent=text;$('#toast').hidden=false;toastTimer=setTimeout(()=>$('#toast').hidden=true,3500);}
function notice(title,text,action=null){
 $('#notice-title').textContent=title;$('#notice-text').textContent=text;noticeAction=action;
 $('#demo-login').hidden=logged;$('#notice').showModal();
}
function captureList(){if(state.view==='list')state=transition(state,{type:'SET_LIST_POSITION',list:{scrollTop:window.scrollY}});}
function dispatch(action,{push=false,fit=false}={}){
 captureList();state=transition(state,action);results=queryResults();state=reconcile(state,results);
 if(fit&&!graph)state=transition(state,{type:'SET_CAMERA',camera:{...state.camera,fitted:false}});
 if(action.type==='SET_VIEW'){try{localStorage.setItem('aidatastory-view',state.view);}catch{}}
 save(!push);render();if(fit&&graph)requestAnimationFrame(()=>graph?.fit());
}
function render(){
 if(rendering)return;rendering=true;
 results=queryResults();state=reconcile(state,results);const q=state.query;
 const browse=feed==='recommended'&&!q.text&&!q.type;
 const clouds=atlasTopics(themes,results,{browse,topic:q.topic});
 const graphVisible=state.view==='graph'&&(results.length>0||clouds.length>0);
 const topicFilter=$('#topic-filter'),topicOptions='<option value="">全部主题</option>'+themes.map(t=>`<option value="${e(t.name)}">${e(t.name)}</option>`).join('');
 if(topicFilter.dataset.options!==topicOptions){topicFilter.innerHTML=topicOptions;topicFilter.dataset.options=topicOptions;}
 topicFilter.value=q.topic;
 $('#search-input').value=state.draftText??q.text;$('#asset-type').value=q.subtype?`Tool:${q.subtype}`:q.type;
 typeControl.sync();
 $('#graph-view').setAttribute('aria-pressed',String(state.view==='graph'));$('#list-view').setAttribute('aria-pressed',String(state.view==='list'));
 $('#context').innerHTML=`<span class="chip">全部公开资产</span>${q.type?`<span class="chip">${e(q.subtype||q.type)}</span>`:''}${q.text?`<span class="chip">“${e(q.text)}”</span>`:''}${q.topic?`<span class="chip">${e(q.topic)}<button data-remove-topic aria-label="清除主题">×</button></span>`:''}`;
 const noFollows=feed==='following'&&!social.following.length;
 $('#status').textContent=`${results.length} 条示例资产${noFollows?' · 尚未关注创作者':q.topic&&!results.length?' · 暂无匹配资产':''}`;
 $('#graph-panel').hidden=!graphVisible;
 $('#discovery').classList.toggle('graph-mode',graphVisible);
 $('#list-panel').hidden=state.view!=='list'||!results.length;
 $('#empty-state').hidden=results.length>0||graphVisible;
 $('#empty-state h2').textContent=noFollows?'从关注一位创作者开始':'还没有找到匹配的资产';
 $('#empty-state p').textContent=noFollows?'从公开资产详情进入作者主页，点击「关注作者」。':'试试更简短的关键词，或清除类型与主题筛选。';
 $('[data-clear]').textContent=feed==='following'?'查看公开推荐':'清除筛选';
 const selected=results.find(a=>a.id===state.selectedId),inspector=$('#inspector'),shown=state.view==='graph'?selected:null;
 inspector.hidden=!shown;
 if(inspector.dataset.asset!==(shown?.id||'')){inspector.dataset.asset=shown?.id||'';inspector.innerHTML=shown?inspectorHTML(shown):'';reveal(inspector,'inspector');}
 if(state.view==='list'){
  const sorted=[...results];if(state.list.sort==='updated')sorted.sort((a,b)=>b.updated.localeCompare(a.updated));if(state.list.sort==='title')sorted.sort((a,b)=>a.title.localeCompare(b.title,'zh'));
  const ix=sorted.findIndex(a=>a.id===state.selectedId);if(ix>=limit)limit=Math.ceil((ix+1)/24)*24;
  $('#asset-list').innerHTML=listHTML(sorted.slice(0,limit),state.selectedId);$('#more-results').hidden=limit>=results.length;$('#list-sort').value=state.list.sort;
  sortControl.sync();
  if(graph){graph.destroy();graph=null;}
 }else if(graphVisible){
  try{
   if(new URLSearchParams(location.search).get('graph')==='off')throw new Error('示例降级模式');
   const frame={assets:results,themes:clouds,state,bounds:atlasBounds(themes),overview:browse&&!q.topic};
   if(!graph)graph=mountGraph($('#universe'),{...frame,onSelect:id=>dispatch({type:'SELECT_ASSET',id}),onTopic:topic=>dispatch({type:'SET_TOPIC',topic},{push:true,fit:true}),onCameraChange:camera=>{state=transition(state,{type:'SET_CAMERA',camera});save();}});
   else graph.update(frame);
  }catch(err){if(graph){graph.destroy();graph=null;}state=transition(state,{type:'SET_VIEW',view:'list'});save();rendering=false;render();toast('星图暂不可用，已保留搜索条件并切换列表。');return;}
 }else if(graph){graph.destroy();graph=null;}
 let tabs=$('.feed-tabs');if(logged&&!tabs){tabs=document.createElement('div');tabs.className='feed-tabs';$('.searchbar').append(tabs);}if(tabs){tabs.hidden=!logged;tabs.innerHTML=`<button data-feed="recommended" aria-pressed="${feed==='recommended'}">公开推荐</button><button data-feed="following" aria-pressed="${feed==='following'}">关注动态</button>`;}
 showIdentity();
 rendering=false;
}
function setView(view,id=null){
 if(view===state.view&&!id)return;
 captureList();if(id)state=transition(state,{type:'SELECT_ASSET',id});
 state=transition(state,{type:'SET_VIEW',view});try{localStorage.setItem('aidatastory-view',view);}catch{}
 save(false);render();if(state.view!==view)return;
 reveal($(view==='graph'?'#graph-panel':'#list-panel'),'view');
 requestAnimationFrame(()=>{if(state.view!==view||$('#discovery').hidden)return;if(view==='graph'){window.scrollTo(0,0);if(id)graph?.focus(id);}else if(state.selectedId)document.getElementById(`row-${state.selectedId}`)?.scrollIntoView({block:'center',behavior:'instant'});else window.scrollTo(0,state.list.scrollTop);});
}
function openDetail(id){const a=publicRecords().find(a=>a.id===id&&a.visibility==='public');if(!a)return;captureList();state=transition(state,{type:'SELECT_ASSET',id});save();fromDiscovery=true;history.pushState({discovery:state},'',`#/asset/${id}`);route();}
function route(){
 const hash=location.hash||'#/discover',detail=hash.match(/^#\/asset\/([\w-]+)/);
 const workspace=workbenchRoute(hash),accountPage=accountRoute(hash),panel=$('#workbench'),wasWorkspace=!panel.hidden,accountPanel=$('#account');
 const registering=accountPage?.page==='register';
 if(registering&&logged){go('#/discover',true);return;}
 const gated=(accountPage?.page==='settings'||registering)&&!logged;
 const current=workspace?(hash==='#/workspace/new'?'#/workspace/new':'#/workspace'):accountPage?'':'#/discover';
 document.querySelectorAll('.header nav a').forEach(a=>{
  const active=a.getAttribute('href')===current;
  a.classList.toggle('nav-active',active);if(active)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
 });
 $('.skip').href=workspace||gated?'#workbench':accountPage?'#account':'#results';
 document.title=(workspace?'资产工作台':registering?'演示注册':accountPage?.page==='author'?'作者主页':accountPage?'个人设置':detail?'资产详情':'发现')+' · AIDataStory 交互原型';
 if(!accountPanel.hidden&&(!accountPage||gated)){accountPanel.hidden=true;account.leave();}
 if(workspace||gated){
  if(!wasWorkspace){captureList();if(graph){graph.destroy();graph=null;}window.scrollTo(0,0);}
  $('#discovery').hidden=true;$('#detail-view').hidden=true;panel.hidden=false;
  workbench.render(hash,{authOnly:gated,register:registering});showIdentity();return;
 }
 if(wasWorkspace){fromDiscovery=false;panel.hidden=true;workbench.leave();}
 if(accountPage){
  if(!$('#discovery').hidden)captureList();
  if(graph){graph.destroy();graph=null;}
  fromDiscovery=false;$('#discovery').hidden=true;$('#detail-view').hidden=true;accountPanel.hidden=false;
  account.render(accountPage,hash);showIdentity();return;
 }
 if(detail){
  const page=$('#detail-view');if(!page.hidden&&page.dataset.asset===detail[1])return;
  captureList();if(graph){graph.destroy();graph=null;}$('#discovery').hidden=true;page.hidden=false;page.dataset.asset=detail[1];
  const asset=findPublic(detail[1]);
  page.innerHTML=detailHTML(asset)+(asset?'<div id="discussion"></div>':'');refreshDiscussion(asset);window.scrollTo(0,0);showIdentity();
  reveal($('#detail-view'),'detail');const heading=page.querySelector('h1');heading.tabIndex=-1;heading.focus({preventScroll:true});return;
 }
 const returning=!$('#detail-view').hidden;
 $('#discovery').hidden=false;$('#detail-view').hidden=true;
 if(history.state?.discovery)state=history.state.discovery;else if(hash.includes('?'))state=decodeState(hash.split('?')[1]);
 results=queryResults();state=reconcile(state,results);render();save();if(state.view==='list')requestAnimationFrame(()=>window.scrollTo(0,state.list.scrollTop));
 if(returning){reveal($(state.view==='graph'?'#graph-panel':'#list-panel'),'view');$('#results').focus({preventScroll:true});}
}
$('#search-form').addEventListener('submit',ev=>{ev.preventDefault();limit=24;dispatch({type:'SUBMIT_QUERY',query:{...state.query,text:$('#search-input').value}},{push:true,fit:true});});
$('#search-input').addEventListener('input',()=>{state=transition(state,{type:'SET_DRAFT',text:$('#search-input').value});});
$('#asset-type').addEventListener('change',()=>{const [type,subtype='']=$('#asset-type').value.split(':');limit=24;dispatch({type:'SUBMIT_QUERY',query:{...state.query,type,subtype},keepDraft:true},{push:true,fit:true});});
$('#graph-view').onclick=()=>setView('graph');$('#list-view').onclick=()=>setView('list');
$('#reset-query').onclick=()=>{limit=24;dispatch({type:'RESET_QUERY'},{push:true,fit:true});};
$('#list-sort').onchange=()=>{state=transition(state,{type:'SET_LIST_POSITION',list:{sort:$('#list-sort').value,scrollTop:0}});save();render();};
$('#more-results').onclick=()=>{limit+=24;render();};
$('#zoom-in').onclick=()=>graph?.zoom(1.25);$('#zoom-out').onclick=()=>graph?.zoom(.8);$('#fit-view').onclick=()=>graph?.fit();
$('#topic-filter').onchange=event=>dispatch({type:'SET_TOPIC',topic:event.target.value},{push:true,fit:true});
function updateTopicCapacity(){
 const count=$('#topic-fields').children.length;
 $('#add-topic').disabled=count>=MAX_TOPICS;
 $('#topic-capacity').textContent=count+' / '+MAX_TOPICS+' 个主题';
}
function addTopicField(id,name=''){
 const label=document.createElement('label'),input=document.createElement('input');
 label.append(`主题 ${$('#topic-fields').children.length+1}`,input);
 input.value=name;input.required=true;input.maxLength=20;input.dataset.topicId=id;
 $('#topic-fields').append(label);return input;
}
function openTopicManager(){
 if(!canManageTopics(workbench.role))return;
 $('#topic-fields').replaceChildren();$('#topic-error').hidden=true;
 themes.forEach(t=>addTopicField(t.id,t.name));updateTopicCapacity();$('#topic-manager').showModal();
}
$('#manage-topics').onclick=openTopicManager;
$('#close-topics').onclick=()=>$('#topic-manager').close();
$('#add-topic').onclick=()=>{
 if(!canManageTopics(workbench.role)||$('#topic-fields').children.length>=MAX_TOPICS)return;
 addTopicField('custom-'+crypto.randomUUID()).focus();updateTopicCapacity();
};
$('#topic-form').onsubmit=ev=>{
 ev.preventDefault();
 if(!canManageTopics(workbench.role))return;
 const settings=Array.from($('#topic-fields').querySelectorAll('input'),i=>({id:i.dataset.topicId,name:i.value.trim()}));
 try{
  const active=themes.find(t=>t.name===state.query.topic);
  const next=writeTopics(workbench.role,localStorage,settings);
  ({assets,themes}=next);
  if(active)state=transition(state,{type:'SET_TOPIC',topic:themes.find(t=>t.id===active.id)?.name||''});
  if(!graph)state=transition(state,{type:'SET_CAMERA',camera:{...state.camera,fitted:false}});
  $('#topic-manager').close();save();render();graph?.fit();toast('主题已保存，星云已更新。');
 }catch(error){const message=$('#topic-error');message.textContent=error.message;message.hidden=false;}
};
mountRoleMenu($('#identity'),$('#role-menu'),{
 getRole:()=>workbench.role,
 changeRole:role=>{
  workbench.setRole(role);
  if(role==='guest'&&(workbenchRoute(location.hash)||accountRoute(location.hash)?.page==='settings'))go('#/discover',true);
  else route();
  refreshDiscussion();
  toast(role==='admin'?'已切换为系统管理员。再次打开身份菜单可管理主题。':role==='member'?'已切换为普通用户。':'已退出演示身份。');
 },
 openSettings:()=>{if(location.hash!=='#/settings/profile')go('#/settings/profile');},
 openTopics:()=>{
  if(!canManageTopics(workbench.role))return;
  if($('#discovery').hidden)go('#/discover');
  openTopicManager();
 },
});
function refreshDiscussion(asset=findPublic($('#detail-view').dataset.asset)){
 const target=$('#discussion');
 if(target&&asset&&!$('#detail-view').hidden)target.innerHTML=discussionHTML(asset,social,logged);
}
function applySocial(action){
 const next=changeSocial(social,action,publicRecords());
 try{writeSocial(localStorage,next);}catch{throw new Error('浏览器存储不可用，未保存此操作。');}
 social=next;
}
function withDemo(action){
 if(logged)action();
 else notice('使用模拟身份继续','关注、收藏和反馈仅保存到当前浏览器，不需要真实账号。',action);
}
function follow(id){
 applySocial({kind:'follow',id});
 const button=$('[data-follow]'),active=social.following.includes(id);
 if(button?.dataset.follow===id){button.textContent=active?'取消关注':'关注作者';button.setAttribute('aria-pressed',String(active));}
 toast(active?'已关注；可在发现页查看关注动态。':'已取消关注。');
}
function favorite(id){
 applySocial({kind:'favorite',id});
 const active=social.saved.includes(id);
 if(location.hash==='#/workspace/saved'){workbench.leave();route();}
 else{
  const button=$('#discussion [data-favorite]');
  if(button?.dataset.favorite===id){button.textContent=active?'取消收藏':'收藏资产';button.setAttribute('aria-pressed',String(active));button.focus();}
 }
 toast(active?'已收藏，可在「我的资产 → 我的收藏」找回。':'已取消收藏。');
}
function openReport(id){
 const a=findPublic(id);if(!a)throw new Error('该资产已不再公开。');
 const dialog=$('#social-report');dialog.innerHTML=reportHTML(a);dialog.showModal();
}
function socialAction(action){try{action();}catch(err){toast(err.message);}}
$('#demo-login').onclick=()=>{
 const action=noticeAction;noticeAction=null;
 workbench.setLogged(true);$('#notice').close();workbench.leave();route();refreshDiscussion();toast('当前为模拟身份，不是真实登录。');action?.();
};
document.addEventListener('submit',event=>{
 const form=event.target;
 if(!['demo-comment','demo-report'].includes(form.id))return;
 event.preventDefault();if(!logged)return;
 const fields=new FormData(form),id=form.dataset.asset;
 if(form.id==='demo-comment')socialAction(()=>{
  applySocial({kind:'comment',id,recordId:crypto.randomUUID(),text:fields.get('text')});
  refreshDiscussion();$('#demo-comment-text')?.focus();toast('演示评论已保存。');
 });
 else try{
  applySocial({kind:'report',id,reason:fields.get('reason'),text:fields.get('text')});
  $('#social-report').close();toast('演示举报仅保存到本地，未发送。');
 }catch(err){const message=form.querySelector('.wb-error');message.textContent=err.message;message.hidden=false;}
});
document.addEventListener('click',async ev=>{
 const b=ev.target.closest('button,a');if(!b)return;
 if(b.classList.contains('skip')&&(!$('#workbench').hidden||!$('#account').hidden)){ev.preventDefault();document.querySelector('#workbench:not([hidden]) h1,#account:not([hidden]) h1')?.focus();}
 else if(b.dataset.detail){ev.preventDefault();openDetail(b.dataset.detail);}
 else if(b.dataset.locate){setView('graph',b.dataset.locate);}
 else if(b.dataset.showList){setView('list',b.dataset.showList);}
 else if(b.hasAttribute('data-close-inspector')){dispatch({type:'SELECT_ASSET',id:null});$('#list-view').focus();}
 else if(b.hasAttribute('data-remove-topic'))dispatch({type:'SET_TOPIC',topic:''},{push:true,fit:true});
 else if(b.hasAttribute('data-clear')){feed='recommended';dispatch({type:'RESET_QUERY'},{push:true,fit:true});}
 else if(b.dataset.feed){feed=b.dataset.feed;limit=24;state={...state,selectedId:null};render();save();}
 else if(b.hasAttribute('data-back')){if(fromDiscovery&&!initialDetail)history.back();else{history.pushState({discovery:state},'',`#/discover?${encodeState(state)}`);route();}}
 else if(b.dataset.follow){withDemo(()=>socialAction(()=>follow(b.dataset.follow)));}
 else if(b.dataset.favorite){withDemo(()=>socialAction(()=>favorite(b.dataset.favorite)));}
 else if(b.dataset.commentLogin){withDemo(()=>$('#demo-comment-text')?.focus());}
 else if(b.dataset.report){withDemo(()=>socialAction(()=>openReport(b.dataset.report)));}
 else if(b.hasAttribute('data-close-report'))$('#social-report').close();
 else if(b.dataset.removeComment&&logged){socialAction(()=>{
  applySocial({kind:'removeComment',id:b.dataset.asset,recordId:b.dataset.removeComment});
  refreshDiscussion();$('#demo-comment-text')?.focus();toast('已删除本地演示评论。');
 });}
 else if(b.dataset.copy){const a=publicRecords().find(a=>a.id===b.dataset.copy);try{await navigator.clipboard.writeText(a.copyText||a.body);toast('已复制示例内容，请按实际任务调整。');}catch{toast('浏览器未允许复制，请在正文中手动选择内容。');}}
});
window.addEventListener('popstate',route);window.addEventListener('hashchange',route);
if(!location.hash)history.replaceState({discovery:state},'','#/discover');route();
