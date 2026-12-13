import {TYPES,SUBTYPES} from './search.mjs';
import {assetFields,validateAsset,saveAsset,saveEditorAsset,publishAsset,withdrawAsset,deleteAsset,publicAsset,workbenchRoute,editorStatus,DEFAULT_STATUS_FILTER} from './workbench-model.mjs';
import {detailHTML,escapeHTML as e} from './views.mjs';
import {writeInterests} from './account-model.mjs';
import {readRole} from './identity.mjs';

const key='aidatastory-workbench-v1', identityKey='aidatastory-demo-identity-v1';
const home='#/workspace', create=home+'/new', edit=id=>home+'/edit/'+id;
const labels={draft:'草稿',private:'私有',public:'公开'};
const button=(text,action,cls='secondary')=>'<button type="button" class="'+cls+'" data-wb="'+action+'">'+text+'</button>';
const options=(items,value)=>items.map(([id,name])=>'<option value="'+e(id)+'"'+(id===value?' selected':'')+'>'+e(name)+'</option>').join('');
const notice='<p class="wb-note">本地演示 · 仅存于当前浏览器，不是真实账号或发布服务。请勿输入敏感内容。</p>';

export function mountWorkbench(root,{go,themes,onIdentity,toast,authorName,savedAssets=()=>[]}){
 let records=[],logged=false,registered=false,role='guest';
 try{const data=JSON.parse(localStorage.getItem(key)||'[]');if(Array.isArray(data))records=data.filter(r=>r?.id?.startsWith('local-')&&r.fields);}catch{}
 try{role=readRole(sessionStorage.getItem(identityKey));logged=role!=='guest';registered=localStorage.getItem(identityKey)==='registered';}catch{}
 let auth='login',target=home,lastHash='',editing=null;
 const find=id=>records.find(r=>r.id===id);
 const now=()=>new Date().toISOString();
 function setRole(value){
  role=readRole(value);logged=role!=='guest';
  try{if(logged)sessionStorage.setItem(identityKey,role);else sessionStorage.removeItem(identityKey);}catch{}
  if(!logged){editing=null;lastHash='';}
  onIdentity(logged,role);
 }
 function setLogged(value){setRole(value?'member':'guest');}
 function persist(record){
  const next=[record,...records.filter(r=>r.id!==record.id)];
  writeRecords(next);
 }
 function writeRecords(next){localStorage.setItem(key,JSON.stringify(next));records=next;}
 function heading(kicker,title,description){
  return '<span class="eyebrow">'+kicker+'</span><h1 tabindex="-1">'+title+'</h1><p class="wb-lead">'+description+'</p>';
 }
 function focusHeading(){root.querySelector('h1')?.focus({preventScroll:true});}
 function renderAuth(){
  const interests=auth==='interests',register=auth==='register',recovery=auth==='recover';
  const title=interests?'选择你的兴趣':register?'开始演示注册':recovery?'演示账户恢复':'使用模拟身份';
  const copy=interests?'多选你感兴趣的主题，或者跳过。':recovery?'正式版会验证账户归属；原型不发送邮件或验证码。':'体验工作台不需要邮箱、密码或真实账号。';
  root.innerHTML='<section class="wb-auth wb-paper">'+heading('WORKSPACE / DEMO',title,copy)
   +(interests?'<fieldset class="wb-interests"><legend class="sr-only">兴趣主题</legend>'+themes().map(t=>'<label><input type="checkbox" value="'+e(t.id)+'">'+e(t.name)+'</label>').join('')+'</fieldset>':'')
   +'<div class="wb-actions">'+(interests?button('继续','finish-interests','primary')+button('稍后再选','skip-interests'):register?button('使用演示身份注册','register-done','primary')+button('返回登录','login'):recovery?button('返回登录','login','primary'):button('使用演示身份登录','login-done','primary')+button('模拟注册','register')+button('账户恢复','recover'))
   +'</div><a class="wb-back" href="#/discover">← 返回发现</a>'+notice+'</section>';
  focusHeading();
 }
 function renderList(){
  editing=null;
  root.innerHTML='<div class="wb-top"><div>'+heading('PERSONAL LIBRARY','我的资产','在这里整理草稿、私有记录与已公开的 AI 资产。')+'</div><a class="primary wb-link" href="'+create+'">＋ 创建资产</a></div>'
   +notice+'<p><a class="asset-author" href="#/workspace/saved">查看我的收藏 →</a></p><section class="wb-paper wb-list"><div class="wb-filters">'
   +'<label><span class="sr-only">筛选资产状态</span><select id="wb-status-filter">'+options([['','全部状态'],...Object.entries(labels)],DEFAULT_STATUS_FILTER)+'</select></label>'
   +'<label><span class="sr-only">筛选资产类型</span><select id="wb-type-filter">'+options([['','全部类型'],...TYPES.map(t=>[t,t])],'')+'</select></label>'
   +'<label><span class="sr-only">搜索我的资产</span><input id="wb-search" type="search" placeholder="搜索我的资产"></label></div>'
   +'<p class="wb-count" role="status"></p><div id="wb-rows"></div></section>';
  updateRows();focusHeading();
 }
 function renderSaved(){
  const assets=savedAssets();
  root.innerHTML='<a class="wb-back" href="'+home+'">← 我的资产</a>'+heading('PERSONAL LIBRARY','我的收藏','只显示仍然公开的收藏资产。')
   +'<section class="wb-paper wb-list">'+(assets.length?assets.map(a=>'<article class="wb-row"><div><span class="wb-pill">'+e(a.type)+'</span><h2><a href="#/asset/'+e(a.id)+'">'+e(a.title)+'</a></h2><p>'+e(a.author)+'</p></div><button type="button" class="secondary" data-favorite="'+e(a.id)+'">取消收藏</button></article>').join('')
   :'<div class="wb-empty"><h2>还没有可访问的收藏</h2><p>收藏公开资产后，就能在这里找回。</p><a href="#/discover">前往发现</a></div>')+'</section>';
  focusHeading();
 }
 function updateRows(){
  const status=root.querySelector('#wb-status-filter').value;
  const type=root.querySelector('#wb-type-filter').value,q=root.querySelector('#wb-search').value.trim().toLowerCase();
  const matches=records.filter(r=>(!status||(r.published?'public':r.status)===status)&&(!type||r.fields.type===type)&&[r.fields.title,r.fields.description].join(' ').toLowerCase().includes(q));
  root.querySelector('.wb-count').textContent=matches.length+' 条资产';
  root.querySelector('#wb-rows').innerHTML=matches.length?matches.map(r=>{
   const status=r.published?'public':r.status;
   return '<article class="wb-row"><div><span class="wb-pill">'+e(r.fields.type)+'</span> <span class="wb-pill '+status+'">'+labels[status]+'</span>'
    +(r.published&&r.status!=='public'?' <span class="wb-pending">有未公开修订</span>':'')
    +'<h2><a href="'+edit(r.id)+'">'+e(r.fields.title||'未命名资产')+'</a></h2><p>'+e(r.fields.description||'尚未填写用途')+'</p></div>'
    +'<div class="wb-row-meta"><time datetime="'+e(r.updated)+'">'+e(r.updated.slice(0,10))+'</time><div class="wb-actions"><a href="'+edit(r.id)+'">编辑</a>'
    +(r.published?' <a href="#/asset/'+e(r.id)+'">公开详情</a> <button type="button" class="wb-text-button" data-wb="withdraw" data-id="'+e(r.id)+'">撤回</button>':'')
    +'<button type="button" class="wb-text-button" data-wb="delete" data-id="'+e(r.id)+'">删除</button></div></div></article>';
  }).join(''):'<div class="wb-empty"><h2>'+(records.length?'没有符合条件的资产':'从第一条资产开始')+'</h2><p>'+(records.length?'试试更短的关键词，或切换筛选。':'先保存一条草稿，确认内容后再决定是否公开。')+'</p><a href="'+create+'">＋ 创建资产</a></div>';
 }
 function controls(field,value){
  const {key,label,kind,required}=field,id='wb-'+key;
  let control;
  if(kind==='topic'||kind==='subtype')control='<select name="'+key+'" id="'+id+'">'+(kind==='topic'
   ?options([['','请选择'],...themes().map(t=>[t.id,t.name])],value)
   :options(SUBTYPES.map(t=>[t,t]),SUBTYPES.includes(value)?value:'其他'))+'</select>';
  else if(kind==='long'||kind==='short')control='<textarea name="'+key+'" id="'+id+'" rows="'+(kind==='long'?7:3)+'" maxlength="12000">'+e(value)+'</textarea>';
  else control='<input name="'+key+'" id="'+id+'" type="'+(kind==='url'?'url':'text')+'" maxlength="'+(kind==='url'?2048:200)+'" value="'+e(value)+'">';
  return '<div class="wb-field"><label for="'+id+'">'+label+(required?' <span class="wb-required">必填</span>':'')+'</label>'+control+'<small id="'+id+'-error" class="wb-field-error" hidden></small></div>';
 }
 function editorFields(){
  const fields=assetFields(editing.type),values=editing.banks[editing.type];
  const render=rows=>rows.map(f=>controls(f,values[f.key])).join('');
  root.querySelector('#wb-fields').innerHTML=render(fields.filter(f=>!f.extra))
   +'<details class="wb-extra"><summary>更多选填信息</summary>'+render(fields.filter(f=>f.extra))+'</details>';
 }
 function hasChanges(fields){
  const initial=editing.initial;
  const value=(field,key)=>key==='subtype'&&!field?.[key]?'其他':String(field?.[key]??'');
  const different=(a,b,keys)=>keys.some(key=>value(a,key)!==value(b,key));
  return editing.status!==initial.status||editing.type!==initial.fields.type
   ||different(fields,initial.fields,[...assetFields(editing.type).map(f=>f.key),'updateNote'])
   ||Object.keys(editing.banks).some(type=>type!==editing.type&&different(editing.banks[type],initial.banks[type],
    assetFields(type).map(f=>f.key).filter(key=>!['title','description','topicId'].includes(key))));
 }
 function syncStatus(fields=readFields()){
  const published=!!find(editing.id)?.published,status=editing.status;
  const dirty=hasChanges(fields),submit=root.querySelector('#wb-editor-submit');
  submit.textContent=dirty?'保存修改':editing.id?'已保存':'保存资产';
  submit.disabled=!!editing.id&&!dirty;
  root.querySelector('#wb-save-state').textContent=dirty?'有未保存的修改':'';
  root.querySelector('#wb-status-help').textContent=status==='public'?'确认保存后，内容将在本地发现页显示。'
   :published?'改为'+labels[status]+'并确认后，当前公开版会下架。'
   :status==='private'?'保存后只有你能在工作台看到。'
   :'不会出现在发现中，未填完整也可以保存。';
 }
 function renderEditor(id){
  const record=id?find(id):null;
  if(id&&!record){renderMissing();return;}
  const values=record?.fields??{type:'Prompt',topicId:themes()[0]?.id||''},status=editorStatus(record);
  const banks={...record?.banks,[values.type]:{...values}};
  editing={id,type:values.type,status,initial:{fields:{...values},status,banks:{...banks}},banks};
  root.innerHTML='<a class="wb-back" href="'+home+'">← 我的资产</a>'+heading('WORKSPACE / EDITOR',record?'编辑资产':'创建资产','先记录可复用的内容，再决定谁能看到它。')
   +notice+'<div class="wb-editor-grid"><form id="wb-editor" class="wb-paper wb-editor" novalidate><div class="wb-field"><label for="wb-editor-type">资产类型</label><select id="wb-editor-type">'+options(TYPES.map(t=>[t,t]),editing.type)+'</select></div>'
   +'<div id="wb-fields"></div>'+(record?.published?'<div class="wb-field"><label for="wb-update-note">公开更新说明（可选）</label><textarea name="updateNote" id="wb-update-note" rows="3" maxlength="500">'+e(editing.banks[editing.type].updateNote)+'</textarea><small>确认公开新版后才会显示。</small></div>':'')
   +'<div class="wb-field wb-status-field"><label for="wb-editor-status">保存状态</label><select id="wb-editor-status" aria-describedby="wb-status-help">'+options(Object.entries(labels),editing.status)+'</select><small id="wb-status-help"></small></div>'
   +'<p class="wb-error" role="alert" hidden></p><div class="wb-actions wb-editor-actions">'+button('预览','preview')+'<button id="wb-editor-submit" class="primary" type="submit">保存资产</button><span id="wb-save-state" role="status"></span></div></form>'
   +'<aside class="wb-paper wb-guide"><span class="eyebrow">VISIBILITY</span><h2>谁可以看到？</h2><dl><dt>草稿</dt><dd>未填完整也能保存，不进入发现。</dd><dt>私有</dt><dd>仅在演示身份的工作台查看。</dd><dt>公开</dt><dd>确认保存后进入本浏览器的发现星图与列表。</dd></dl>'
   +(record?.published?'<p class="wb-note">当前有一个公开版本。</p>':'')+'</aside></div>';
  editorFields();syncStatus(values);focusHeading();
 }
 function renderMissing(){
  root.innerHTML=heading('WORKSPACE','暂时无法打开这个页面','这条本地记录不存在，或预览已失效。')+'<a href="'+home+'">返回我的资产</a>';
  focusHeading();
 }
 function showPreview(){
  const fields=readFields(),old=find(editing.id),updated=now(),status=labels[editing.status];
  const display={...fields,title:fields.title?.trim()||'未命名资产',description:fields.description?.trim()||'尚未填写用途'};
  const asset=publicAsset({id:editing.id||'local-preview',published:{fields:display,updated,updateNote:old?.published?fields.updateNote:''}},themes(),authorName());
  openEditorDialog('资产预览','<p class="wb-note">预览当前表单内容，不会保存或改变可见性。</p>'
   +'<div class="wb-preview">'+detailHTML(asset,{preview:true,status})+'</div>',
   '<button class="secondary" value="close" autofocus>关闭预览</button>',null,'wb-preview-dialog');
 }
 function readFields(){
  const form=root.querySelector('#wb-editor');
  return {...Object.fromEntries(new FormData(form)),type:editing.type};
 }
 function showError(error){
  const alert=root.querySelector('.wb-error');if(!alert)return;
  alert.textContent=error.message;alert.hidden=false;
  if(!error.fields)return;
  for(const [key,text] of Object.entries(error.fields)){
   const input=root.querySelector('#wb-'+key),message=root.querySelector('#wb-'+key+'-error');
   if(input&&message){message.textContent=text;message.hidden=false;input.setAttribute('aria-invalid','true');input.setAttribute('aria-describedby',message.id);}
  }
  const first=root.querySelector('[aria-invalid=true]');
  const details=first?.closest('details');if(details)details.open=true;
  first?.focus();
 }
 function completeAuth(){
  setLogged(true);lastHash='';go(target,true);toast('已启用演示身份。');
 }
 function confirmChange(id,kind){
  const record=find(id),remove=kind==='delete';if(!record||(!remove&&!record.published))return;
  const verb=remove?'删除':'撤回';
  const modal=document.createElement('dialog');
  modal.className='wb-confirm';
  modal.setAttribute('aria-labelledby','wb-withdraw-title');
  const title=(remove?record.fields.title:record.published.fields.title)||'未命名资产';
  modal.innerHTML='<form method="dialog"><h2 id="wb-withdraw-title">'+verb+(remove?'资产':'公开')+'？</h2><p>「'+e(title)+'」'+(remove?'会从本地工作台移除，其公开版本也会下架。此演示没有回收站。':'将从发现和公开详情下架，编辑稿仍保留。')+'</p><div class="wb-actions"><button class="secondary" value="cancel" autofocus>取消</button><button class="primary" value="confirm">确认'+verb+'</button></div><p class="wb-error" role="alert" hidden></p></form>';
  root.append(modal);
  modal.querySelector('form').addEventListener('submit',ev=>{
   if(ev.submitter?.value!=='confirm')return;
   try{if(remove)writeRecords(deleteAsset(records,id));else persist(withdrawAsset(record,now()));}
   catch{ev.preventDefault();const error=modal.querySelector('.wb-error');error.hidden=false;error.textContent='浏览器存储不可用，未'+verb+'。';}
  });
  modal.addEventListener('close',()=>{const changed=modal.returnValue==='confirm';modal.remove();if(changed){updateRows();root.querySelector('h1')?.focus();toast(remove?'已删除本地演示资产。':'已撤回公开，编辑稿仍保留。');}},{once:true});
  modal.showModal();
 }
 function openEditorDialog(title,body,actions,onConfirm,cls=''){
  const modal=document.createElement('dialog');modal.className='wb-confirm '+cls;modal.setAttribute('aria-labelledby','wb-editor-dialog-title');
  modal.innerHTML='<h2 id="wb-editor-dialog-title">'+title+'</h2>'+body+'<form method="dialog" class="wb-actions">'+actions+'</form>';
  modal.addEventListener('close',()=>{const confirmed=modal.returnValue==='confirm';modal.remove();if(confirmed)onConfirm?.();},{once:true});
  root.append(modal);modal.showModal();
 }
 function submitEditor(){
  if(!logged||!editing)return;
  root.querySelector('.wb-error').hidden=true;
  root.querySelectorAll('[aria-invalid=true]').forEach(el=>{el.removeAttribute('aria-invalid');el.removeAttribute('aria-describedby');});
  root.querySelectorAll('.wb-field-error').forEach(el=>el.hidden=true);
  const fields=readFields(),old=find(editing.id),id=old?.id||'local-'+crypto.randomUUID(),status=editing.status;
  if(old&&!hasChanges(fields))return;
  editing.banks[editing.type]=fields;
  try{
   if(status!=='draft'){
    const errors=validateAsset(fields);
    if(!themes().some(t=>t.id===fields.topicId))errors.topicId='请选择有效的主题。';
    if(Object.keys(errors).length)throw Object.assign(new Error('请检查下方标出的字段。'),{fields:errors});
   }
   const banks={...editing.banks};
   const save=(confirmWithdrawal=false)=>{
    try{
     const record=status==='public'?publishAsset(saveAsset(old,fields,'draft',id,now()),fields,now())
      :saveEditorAsset(old,fields,status,id,now(),{confirmWithdrawal});
     persist({...record,banks});lastHash='';go(edit(id),true);
     toast('已保存为'+labels[status]+'。');
    }catch(error){showError(error.fields?error:new Error('浏览器存储不可用，内容仍保留在表单里。'));}
   };
   if(status==='public'||old?.published)openEditorDialog('确认保存？',
    '<p>'+(status==='public'?'保存后，这个版本会出现在本地发现和作者主页。':'保存为'+labels[status]+'后，原公开版本会下架。')+'</p>',
    '<button class="secondary" value="cancel" autofocus>取消</button><button class="primary" value="confirm">确认保存</button>',()=>save(true));
   else save();
  }catch(error){showError(error.fields?error:new Error('无法继续，内容仍保留在表单里。'));}
 }
 root.addEventListener('submit',ev=>{if(ev.target.id==='wb-editor'){ev.preventDefault();submitEditor();}});
 root.addEventListener('input',ev=>{if(ev.target.id==='wb-search')updateRows();else if(editing&&ev.target.closest('#wb-editor'))syncStatus();});
 root.addEventListener('change',ev=>{
  if(['wb-type-filter','wb-status-filter'].includes(ev.target.id))updateRows();
  if(ev.target.id==='wb-editor-status'){editing.status=ev.target.value;syncStatus();}
  if(ev.target.id==='wb-editor-type'){
   const old=readFields(),type=ev.target.value;
   editing.banks[editing.type]=old;
   editing.banks[type]={...editing.banks[type],title:old.title,description:old.description,topicId:old.topicId};
   editing.type=type;editorFields();syncStatus(editing.banks[type]);root.querySelector('.wb-error').hidden=true;
  }
 });
 root.addEventListener('click',ev=>{
  const b=ev.target.closest('[data-wb]');if(!b)return;
  const action=b.dataset.wb;
  if(['login','register','recover'].includes(action)){auth=action;renderAuth();return;}
  if(action==='login-done'){completeAuth();return;}
  if(action==='register-done'){
   if(registered){completeAuth();return;}
   auth='interests';renderAuth();return;
  }
  if(action==='finish-interests'||action==='skip-interests'){
   try{writeInterests(localStorage,action==='skip-interests'?[]:[...root.querySelectorAll('.wb-interests input:checked')].map(i=>i.value),themes());localStorage.setItem(identityKey,'registered');}catch{}
   registered=true;completeAuth();return;
  }
  if(!logged)return;
  if(action==='withdraw'||action==='delete'){confirmChange(b.dataset.id,action);return;}
  if(action==='preview'&&editing)showPreview();
 });
 return {
  get logged(){return logged;},get role(){return role;},setLogged,setRole,
  publicRecords:()=>records.map(r=>publicAsset(r,themes(),authorName())).filter(Boolean),
  leave(){lastHash='';},
  render(hash,{authOnly=false,register=false}={}){
   const route=workbenchRoute(hash);if(!route&&(!authOnly||logged))return false;
   if(lastHash===hash)return true;
   const prior=lastHash;lastHash=hash;window.scrollTo(0,0);
   if(!logged){if(prior!==hash)auth=register?'register':'login';target=register?'#/discover':hash;renderAuth();}
   else if(route.page==='list')renderList();
   else if(route.page==='saved')renderSaved();
   else if(route.page==='edit'||route.page==='preview')renderEditor(route.id);
   return true;
  },
 };
}
