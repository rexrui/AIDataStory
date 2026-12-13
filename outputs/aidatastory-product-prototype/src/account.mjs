import {sampleAuthors} from './data.mjs';
import {authorAssets,createGrant,defaultProfile,revokeGrant,sections,validateProfile,readInterests,writeInterests} from './account-model.mjs';
import {escapeHTML as e} from './views.mjs';

const settings='#/settings/', myPage='#/author/me', storageKey='aidatastory-account-demo-v1';
const date=value=>new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium'}).format(new Date(value));
const btn=(label,action,kind='secondary')=>'<button type="button" class="'+kind+'" data-account="'+action+'">'+label+'</button>';
const heading=(label,title,description)=>'<span class="eyebrow">'+label+'</span><h1 tabindex="-1">'+e(title)+'</h1><p class="wb-lead">'+e(description)+'</p>';
const note='<p class="wb-note">本地交互演示 · 请勿输入真实密码、密钥或敏感资料。</p>';
const error='<p class="wb-error" role="alert" hidden></p>';
const profileCard=profile=>'<span class="account-monogram" aria-hidden="true">'+e(Array.from(profile.name)[0])+'</span><div><h2>'+e(profile.name)+'</h2><p>'+e(profile.bio||'这位作者尚未填写简介。')+'</p></div>';
const assetCard=a=>'<article><span class="wb-pill">'+e(a.type)+'</span><h3><a href="#/asset/'+e(a.id)+'">'+e(a.title)+'</a></h3><p>'+e(a.description)+'</p><small>'+e(a.topic)+' · '+e(a.updated)+'</small></article>';

export function authorHTML(profile,assets,{owner=false,following=null}={}){
 if(!profile)return '<a class="wb-back" href="#/discover">← 发现</a>'+heading('AUTHOR','这位作者暂不可访问','该演示作者不存在。');
 const featured=assets.find(a=>a.featured)||assets[0];
 return '<a class="wb-back" href="#/discover">← 发现</a><div class="account-hero wb-paper">'
  +'<span class="account-monogram" aria-hidden="true">'+e(Array.from(profile.name)[0])+'</span><div>'+heading('PUBLIC AUTHOR',profile.name,profile.bio||'这位作者尚未填写简介。')
  +'<p class="account-meta">'+assets.length+' 条公开资产 · 演示主页</p></div></div>'
  +(owner?'<div class="wb-actions account-owner"><a href="'+settings+'profile" class="secondary">编辑资料</a><a href="#/workspace">我的资产</a><a href="'+myPage+'?visitor=1">以访客视角查看</a></div>':'')
  +(following!==null&&assets.length?'<div class="account-owner"><button class="secondary" type="button" data-follow="'+e(profile.id)+'" aria-pressed="'+following+'">'+(following?'取消关注':'关注作者')+'</button></div>':'')
  +(featured?'<section class="account-assets"><h2>代表公开资产</h2><div class="wb-paper account-feature">'+assetCard(featured)+'</div></section>'
    +'<section class="account-assets"><h2>最近公开更新</h2><div class="account-grid">'+assets.slice(0,12).map(assetCard).join('')+'</div>'
    +(assets.length>12?'<details class="account-more"><summary>其余 '+(assets.length-12)+' 条公开资产</summary><div class="account-grid">'+assets.slice(12).map(assetCard).join('')+'</div></details>':'')+'</section>'
   :'<section class="account-assets wb-paper wb-empty"><h2>还没有公开资产</h2><p>作者确认公开后，资产才会在这里显示。</p></section>');
}

export function cliHTML(grants,created=false){
 return '<h2>CLI 只读授权</h2><p>这里只演示授权管理，不会生成真实凭证，也不会连接任何工具。</p>'
  +'<dl class="account-rules"><dt>默认：公开资产</dt><dd>未授权只能读取公开资产。</dd><dt>可选：本人私有资产</dt><dd>只有明确授权后，才可读取自己的私有资产。草稿、他人的私有内容与未公开关联不在范围内。</dd><dt>始终只读</dt><dd>不能创建、编辑、发布或执行 Agent / AI App，也不能执行评论、关注等操作。</dd></dl>'
  +'<form id="account-cli-form" class="account-form"><div class="wb-field"><label for="grant-name">授权名称</label><input id="grant-name" name="name" maxlength="40" required placeholder="例如：桌面 CLI（演示）"></div>'
  +'<label class="account-check"><input type="checkbox" name="privateRead">演示授权读取我自己的私有资产</label>'+error+'<button class="primary">创建演示授权</button></form>'
  +(created?'<p class="wb-note account-created" role="status">演示授权已创建。正式版只展示完整凭证一次；本原型没有生成、显示或保存任何密钥。</p>':'')
  +'<section class="account-assets"><h3>授权记录</h3>'+(grants.length?grants.map(g=>'<article class="account-grant"><div><strong>'+e(g.name)+'</strong> <span class="wb-pill '+(g.revoked?'':'public')+'">'+(g.revoked?'已撤销':'有效 · 演示')+'</span>'
   +'<p>'+(g.scope==='public'?'仅公开资产':'公开及本人私有资产')+' · 创建于 '+e(date(g.created))+' · 最近使用：未使用</p>'
   +(g.revoked?'<small>已撤销；正式使用时需重新授权。</small>':'')+'</div>'
   +(g.revoked?'':'<button type="button" class="secondary" data-revoke="'+e(g.id)+'">撤销</button>')+'</article>').join('')
   :'<p class="wb-note">还没有演示授权。你可以先创建一个公开资产只读记录。</p>')+'</section>';
}

function profileHTML(profile,candidate){
 if(candidate)return '<h2>预览公开资料</h2><p>访客将看到以下昵称和简介；此时还没有保存。</p>'
  +'<div class="account-profile-card">'+profileCard(candidate)+'</div>'+error+'<div class="wb-actions">'+btn('返回修改','profile-edit')+btn('保存资料','profile-save','primary')+'</div>';
 return '<h2>个人资料</h2><p>昵称和简介会显示在公开作者主页。保存资料不会改变资产的可见性。</p><form id="account-profile-form" class="account-form">'
  +'<div class="wb-field"><label for="account-name">昵称</label><input id="account-name" name="name" required maxlength="32" value="'+e(profile.name)+'"></div>'
  +'<div class="wb-field"><label for="account-bio">简介</label><textarea id="account-bio" name="bio" rows="4" maxlength="180">'+e(profile.bio)+'</textarea></div>'
  +error+'<button class="primary">预览公开资料</button></form>';
}
const privacy='<h2>隐私与可见性</h2><dl class="account-rules"><dt>草稿</dt><dd>未完成的编辑记录，不会出现在发现或公开主页。</dd><dt>私有</dt><dd>只有本人能在工作台查看；正式版仅在明确授权后允许只读 CLI 访问。</dd><dt>公开</dt><dd>只有确认公开的版本才会出现在发现和作者主页。保存修订不会覆盖公开版本；撤回公开后，访客无法再看到它。</dd></dl><a href="#/workspace" class="secondary">到我的资产管理可见性</a>';
const security='<h2>账号安全</h2><p>当前为演示身份，不连接真实账号，不采集密码或验证码。退出后本地演示记录仍保留。</p>'+btn('退出演示身份','signout');

export function mountAccount(root,{isLogged,signOut,publicRecords,toast,isFollowing=()=>false,themes=()=>[]}){
 let profile={...defaultProfile},grants=[];
 try{
  const saved=JSON.parse(localStorage.getItem(storageKey)||'null');
  if(saved?.profile)profile=validateProfile(saved.profile);
  if(Array.isArray(saved?.grants))grants=saved.grants.filter(g=>g&&typeof g.name==='string'&&Number.isFinite(Date.parse(g.created)));
 }catch{}
 let section='',routeKey='',candidate=null,editing=null;
 const focus=selector=>root.querySelector(selector)?.focus({preventScroll:true});
 function store(nextProfile,nextGrants){
  localStorage.setItem(storageKey,JSON.stringify({profile:nextProfile,grants:nextGrants}));
  profile=nextProfile;grants=nextGrants;
 }
 function fail(message){
  const node=root.querySelector('.wb-error');if(node){node.textContent=message;node.hidden=false;}
 }
 function interestsHTML(){
  const options=themes(),selected=readInterests(localStorage,options);
  return '<h2>兴趣设置</h2><p>与注册时使用同一组主题。可多选，也可以全部清空。</p><form id="account-interests-form">'
   +'<fieldset class="wb-interests"><legend class="sr-only">兴趣主题</legend>'+options.map(t=>'<label><input name="topic" type="checkbox" value="'+e(t.id)+'"'+(selected.includes(t.id)?' checked':'')+'>'+e(t.name)+'</label>').join('')+'</fieldset>'
   +error+'<button class="primary">保存兴趣</button></form>';
 }
 function renderSettings(created=false,moveFocus=true){
  const content=section==='profile'?profileHTML(editing||profile,candidate):section==='interests'?interestsHTML():section==='cli'?cliHTML(grants,created):section==='privacy'?privacy:security;
  root.innerHTML='<a class="wb-back" href="'+myPage+'">← 我的作者主页</a>'+heading('PERSONAL SETTINGS','个人设置','管理公开资料和本地演示授权。')+note
   +'<div class="account-settings"><nav class="wb-paper account-sections" aria-label="设置分区">'+Object.entries(sections).map(([key,title])=>'<a href="'+settings+key+'"'+(key===section?' aria-current="page"':'')+'>'+title+'</a>').join('')
   +'</nav><section class="wb-paper account-content" aria-label="'+sections[section]+'">'+content+'</section></div>';
  if(moveFocus)focus('h1');
 }
 function askRevoke(id){
  const grant=grants.find(g=>g.id===id&&!g.revoked);if(!grant)return;
  const dialog=document.createElement('dialog');
  dialog.className='account-dialog';dialog.setAttribute('aria-labelledby','revoke-title');
  dialog.innerHTML='<h2 id="revoke-title">撤销演示授权？</h2><p>「'+e(grant.name)+'」将标记为已撤销。正式版中，相关工具将无法继续读取，需要重新授权。</p>'+error
   +'<form method="dialog" class="wb-actions"><button value="cancel" class="secondary" autofocus>取消</button><button value="revoke" class="primary">确认撤销</button></form>';
  root.append(dialog);
  dialog.querySelector('form').addEventListener('submit',event=>{
   if(event.submitter?.value!=='revoke')return;
   event.preventDefault();
   if(!isLogged())return;
   try{store(profile,revokeGrant(grants,id,new Date().toISOString()));}
   catch{const msg=dialog.querySelector('.wb-error');msg.textContent='保存失败，授权没有撤销。';msg.hidden=false;return;}
   dialog.close('revoke');
  });
  dialog.addEventListener('close',()=>{
   dialog.remove();
   if(dialog.returnValue==='revoke'){renderSettings();toast('演示授权已撤销。');}
  },{once:true});
  dialog.showModal();
 }
 root.addEventListener('submit',event=>{
  const form=event.target;
  if(!['account-profile-form','account-cli-form','account-interests-form'].includes(form.id))return;
  event.preventDefault();if(!isLogged())return;
  const fields=new FormData(form);
  if(form.id==='account-interests-form'){
   try{writeInterests(localStorage,fields.getAll('topic'),themes());form.querySelector('.wb-error').hidden=true;toast('兴趣设置已保存。');}
   catch{fail('浏览器存储不可用，兴趣没有保存。');}
  }else if(form.id==='account-profile-form'){
   try{candidate=validateProfile({name:fields.get('name'),bio:fields.get('bio')});editing=candidate;renderSettings(false,false);focus('[data-account="profile-edit"]');}
   catch(err){fail(err.message);}
  }else{
   let grant;
   try{grant=createGrant({name:fields.get('name'),privateRead:fields.has('privateRead')},'grant-'+crypto.randomUUID(),new Date().toISOString());}
   catch(err){fail(err.message);return;}
   try{store(profile,[grant,...grants]);renderSettings(true);toast('仅保存了本地演示授权记录。');}
   catch{fail('浏览器存储不可用，授权没有创建。');}
  }
 });
 root.addEventListener('click',event=>{
  const control=event.target.closest('button');if(!control||!isLogged())return;
  if(control.dataset.revoke){askRevoke(control.dataset.revoke);return;}
  switch(control.dataset.account){
   case 'profile-edit':candidate=null;renderSettings(false,false);focus('#account-name');break;
   case 'profile-save':
    if(!candidate)return;
    try{store(candidate,grants);candidate=null;editing=null;renderSettings();toast('公开资料已保存。');}
    catch{fail('浏览器存储不可用，资料没有更改。');}
    break;
   case 'signout':signOut();break;
  }
 });
 return {
  get profile(){return profile;},
  leave(){routeKey='';section='';candidate=null;editing=null;root.replaceChildren();},
  render(route,hash){
   const key=hash+'|'+isLogged();if(routeKey===key)return;
   routeKey=key;candidate=null;editing=null;window.scrollTo(0,0);
   if(route.page==='author'){
    const owner=route.id==='me'&&isLogged()&&!route.visitor;
    root.innerHTML=authorHTML(route.id==='me'?profile:sampleAuthors.find(a=>a.id===route.id),authorAssets(publicRecords(),route.id),{owner,following:route.id==='me'?null:isLogged()&&isFollowing(route.id)});focus('h1');
   }else if(isLogged()){
    section=route.section;renderSettings();
   }
  },
 };
}
