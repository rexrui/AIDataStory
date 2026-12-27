export const aiNotice='使用 AI 功能时，系统会按需将当前问题、同一会话最近 6 轮普通聊天、你选择的材料内容或资产节选与公开候选摘要发送至火山方舟，可能产生模型费用。助手的 @ 引用仅在站内处理。识别图片需勾选本次上传的图片，可见文字不会自动遮挡，请先裁剪或遮挡敏感信息。请确保有权分享，避免提交敏感信息。授权在本账号各设备持续生效，可随时在个人设置中关闭。';
const accountId=()=>document.querySelector('[data-assistant-toggle]')?.dataset.account;
const settings=globalThis.document?.getElementById('assistant-settings');
async function consent(account,change){
 const csrf=document.querySelector('form[action="/logout"] [name=csrf]')?.value;
 if(!csrf||!account||account!==accountId())throw Error('请刷新页面，核对登录账号。');
 const response=await fetch('/workspace/chats/consent',change?{
  method:'POST',headers:{'content-type':'application/json'},
  body:JSON.stringify({protocol:2,csrf,account,scope:'account-ai',...change})
 }:{cache:'no-store'});
 if(!response.ok)throw Error('授权可能已变化，请在个人设置中核对。');
 const data=await response.json();
 if(data.account!==account||!['allowed','denied','unset'].includes(data.state)||!data.revision)throw Error('请刷新页面，核对登录账号。');
 return data;
}
function promptAI(){
 const dialog=document.createElement('dialog');
 dialog.className='ai-first-use';
 dialog.setAttribute('aria-labelledby','ai-first-title');
 dialog.innerHTML='<form method="dialog"><strong id="ai-first-title">允许使用远程 AI？</strong><p></p><div class="actions"><button class="secondary" value="no" autofocus>仅使用站内功能</button><button class="primary" value="yes">允许使用</button></div></form>';
 dialog.querySelector('p').textContent=aiNotice;
 document.body.append(dialog);
 return new Promise(resolve=>{
  dialog.onclose=()=>{dialog.remove();resolve(dialog.returnValue);};
  dialog.showModal();
 });
}

export async function ensureAI(account=accountId()){
 let policy=await consent(account);
 if(policy.state==='unset'){
  const answer=await promptAI();
  if(!answer)return null;
  policy=await consent(account,{revision:policy.revision,enabled:answer==='yes'});
 }
 return policy.state==='allowed'?policy:null;
}

if(settings){
 const status=settings.querySelector('[role=status]'),button=settings.querySelector('button');
 settings.querySelector('[data-ai-notice]').textContent=aiNotice;
 let policy,sequence=0;
 async function update(change){
  const id=++sequence;
  button.disabled=true;
  try{
   const next=await consent(accountId(),change);
   if(id!==sequence)return;
   policy=next;
   status.textContent={allowed:'已允许',denied:'已关闭',unset:'尚未选择'}[policy.state];
   button.textContent=policy.state==='allowed'?'关闭远程 AI':'允许使用远程 AI';
  }catch{
   if(id!==sequence)return;
   policy=undefined;
   status.textContent='未能确认授权状态。';
   button.textContent='重新读取';
  }finally{
   if(id===sequence)button.disabled=button.hidden=false;
  }
 }
 button.onclick=()=>update(policy&&{revision:policy.revision,enabled:policy.state!=='allowed'});
 document.addEventListener('ai-consent-changed',()=>update());
 window.addEventListener('pageshow',e=>{if(e.persisted)update();});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden&&!button.disabled)update();});
 update();
}
