import {escapeHTML as e} from './views.mjs';
const key='aidatastory-social-demo-v1';
const reasons={spam:'垃圾信息或广告',unsafe:'不安全或误导内容',rights:'侵权或隐私问题',other:'其他'};
export const initialSocial=()=>({following:[],saved:[],comments:[],reports:[]});
export function readSocial(storage){
 const result=initialSocial();
 try{
  const raw=JSON.parse(storage.getItem(key)||'null');
  for(const field of Object.keys(result))if(Array.isArray(raw?.[field]))result[field]=raw[field];
 }catch{}
 return result;
}
export function writeSocial(storage,state){storage.setItem(key,JSON.stringify(state));}
export function socialAssets(state,records,feed){
 return records.filter(a=>a.visibility==='public'&&(feed==='following'?state.following.includes(a.authorId):state.saved.includes(a.id)))
  .sort((a,b)=>b.updated.localeCompare(a.updated));
}
const toggle=(rows,id)=>rows.includes(id)?rows.filter(x=>x!==id):[id,...rows];
export function changeSocial(state,action,records){
 const {kind,id}=action;
 if(kind==='follow'){
  if(id==='me'||!records.some(a=>a.authorId===id&&a.visibility==='public'))throw new Error('该作者暂无可关注的公开内容。');
  return {...state,following:toggle(state.following,id)};
 }
 if(!records.some(a=>a.id===id&&a.visibility==='public'))throw new Error('该资产已不再公开。');
 if(kind==='favorite')return {...state,saved:toggle(state.saved,id)};
 if(kind==='removeComment')return {...state,comments:state.comments.filter(x=>x.assetId!==id||x.id!==action.recordId)};
 const value=String(action.text??'').trim();
 if(kind==='comment'){
  if(!value||value.length>500)throw new Error('评论须为 1–500 个字符。');
  return {...state,comments:[...state.comments,{assetId:id,id:action.recordId,text:value}]};
 }
 if(kind==='report'){
  if(!Object.hasOwn(reasons,action.reason))throw new Error('请选择举报原因。');
  if(value.length>500)throw new Error('附加说明最多 500 个字符。');
  return {...state,reports:[...state.reports,{assetId:id,reason:action.reason,text:value}]};
 }
 throw new Error('不支持的演示操作。');
}
export function discussionHTML(asset,state,logged){
 const id=e(asset.id),saved=state.saved.includes(asset.id),comments=state.comments.filter(x=>x.assetId===asset.id);
 return '<section class="social-panel" aria-labelledby="discussion-title"><div class="wb-actions"><button class="secondary" data-favorite="'+id+'" aria-pressed="'+String(logged&&saved)+'">'+(logged&&saved?'取消收藏':'收藏资产')+'</button>'
  +'<button class="secondary" data-report="'+id+'">举报（演示）</button></div><h2 id="discussion-title">评论 <small>'+comments.length+'</small></h2>'
  +'<p class="wb-note">仅显示本浏览器的演示评论。不要输入敏感信息。</p>'
  +(comments.length?comments.map(c=>'<article class="social-comment"><strong>演示用户</strong><p>'+e(c.text)+'</p>'+(logged?'<button type="button" class="secondary" data-remove-comment="'+e(c.id)+'" data-asset="'+id+'">删除我的评论</button>':'')+'</article>').join(''):'<p>还没有评论。</p>')
  +(logged?'<form id="demo-comment" data-asset="'+id+'"><div class="wb-field"><label for="demo-comment-text">评论内容</label><textarea id="demo-comment-text" name="text" rows="3" maxlength="500" required></textarea></div><button class="primary">发表评论（演示）</button></form>':'<button class="secondary" data-comment-login="'+id+'">登录后评论</button>')+'</section>';
}
export function reportHTML(asset){
 return '<form id="demo-report" data-asset="'+e(asset.id)+'"><h2 id="report-title">举报资产（本地演示）</h2><p>'+e(asset.title)+'。记录只保存在当前浏览器，不会发送给平台或作者。</p>'
  +'<div class="wb-field"><label for="report-reason">举报原因</label><select id="report-reason" name="reason" required><option value="">请选择</option>'
  +Object.entries(reasons).map(([id,title])=>'<option value="'+id+'">'+title+'</option>').join('')+'</select></div>'
  +'<div class="wb-field"><label for="report-text">附加说明（可选）</label><textarea id="report-text" name="text" rows="3" maxlength="500"></textarea></div>'
  +'<p class="wb-error" role="alert" hidden></p><div class="wb-actions"><button type="button" class="secondary" data-close-report>取消</button><button class="primary">记录演示举报</button></div></form>';
}
