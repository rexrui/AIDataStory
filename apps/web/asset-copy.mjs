document.querySelector('[data-copy-source]')?.addEventListener('click',async e=>{

 e.preventDefault();
 const url=e.currentTarget.dataset.copySource,status=document.querySelector('[data-copy-status]');
 if(!navigator.clipboard){status.textContent='浏览器未授权复制，可以选中文字后复制。';return;}
 try{const r=await fetch(url);if(!r.ok)throw Error();await navigator.clipboard.writeText(await r.text());status.textContent='已复制正文。';void fetch(url+'ied',{method:'POST'}).catch(()=>{});}
 catch{status.textContent='未能复制：资产可能已下架，或浏览器没有授予剪贴板权限。';}
});

const controls=document.querySelector('.usage-controls');
if(controls){
 const find=selector=>controls.querySelector(selector);
 const form=find('form'),dialog=find('dialog'),status=find(':scope > [role=status]');
 const editor=find('fieldset'),current=find('[data-current]');
 const open=find('[data-reuse]'),cancel=find('[data-cancel]');
 let pending=false;
 open.onclick=()=>{dialog.showModal();cancel.focus();};
 cancel.onclick=()=>dialog.close();
 dialog.oncancel=e=>{if(pending)e.preventDefault();};
 dialog.onclose=()=>{find('dialog span').textContent='';};
 find('[data-edit]').onclick=()=>{
  current.hidden=true;editor.hidden=false;
  find('[type=submit]').textContent='保存修改';
  find('[name=rating]:checked').focus();
 };
 find('[data-confirm]').onclick=()=>submit('reuse');
 find('[data-remove]').onclick=()=>submit('unrate');
 form.onsubmit=e=>{e.preventDefault();submit('rate');};
 async function submit(action){
  if(pending)return;
  const body=new URLSearchParams({csrf:form.elements.csrf.value,action});
  if(action==='reuse')body.set('confirm','1');
  else body.set('version',form.elements.version.value);
  if(action==='rate')body.set('rating',form.elements.rating.value);
  const feedback=dialog.open?find('dialog span'):status;
  feedback.textContent='正在提交…';
  const busy=value=>{
   pending=value;
   for(const el of controls.querySelectorAll('button,input'))el.disabled=value;
  };
  busy(true);
  try{
   const response=await fetch(form.action,{method:'POST',headers:{Accept:'application/json'},body});
   if([401,403,404].includes(response.status)||response.redirected){
    document.querySelector('#main').replaceChildren('内容不可见或登录已过期，请刷新页面。');return;
   }
   if(response.status===409){feedback.textContent='评分已更新，请刷新后重试';return;}
   if(!response.ok)throw Error();
   const {stats,reused,rating,version}=await response.json();
   document.querySelector('[data-counts]').textContent=`浏览 ${stats.views} 人 · 下载 ${stats.downloads} 人 · 复用 ${stats.reuses} 人`;
   document.querySelector('[data-average]').textContent=stats.rating_average===null?'暂无评分':`平均 ${Number(stats.rating_average.toFixed(2))} 分 · ${stats.rating_count} 人评分`;
   if(dialog.open)dialog.close();
   open.hidden=reused;find('[data-reused]').hidden=!reused;
   form.elements.version.value=version;
   for(const input of form.querySelectorAll('[name=rating]'))input.checked=Number(input.value)===rating;
   current.hidden=!rating;editor.hidden=!!rating;
   find('[data-current] b').textContent=rating?rating+' 分':'';
   find('[type=submit]').textContent='提交评分';
   status.textContent=action==='reuse'?'已确认复用，可以评分':action==='unrate'?'评分已撤销，复用记录已保留':'评分已保存';
   status.focus();
  }catch{feedback.textContent='提交失败，请重试。';}
  finally{busy(false);}
 }
}

document.querySelector('#copy-mcp')?.addEventListener('click',async()=>{
 const status=document.querySelector('#mcp-status');
 try{
  await navigator.clipboard.writeText(document.querySelector('#mcp-example').textContent);
  status.textContent='已复制配置示例';
 }catch{status.textContent='未能访问剪贴板，请手动复制上方示例。';}
});

const discussion=document.querySelector('#discussion');
if(discussion)mountDiscussion(discussion);

function mountDiscussion(section){
 const find=selector=>section.querySelector(selector);
 const group=document.querySelector('.asset-action-group');
 const title=document.querySelector('#document-top h1');
 if(title){
  const row=document.createElement('div');
  row.className='asset-title-row';
  title.before(row);
  row.append(title,group);
 }
 group.querySelector('a[href="#discussion"]').onclick=()=>find('h2').focus({preventScroll:true});
 const form=find('form'),csrf=form?.elements.csrf.value;
 const endpoint='/assets/'+section.dataset.asset+'/comments';
 const list=find('[data-comments]'),more=find('[data-more]');
 const feedback=find('[data-feedback]'),loadStatus=find('[data-load-status]');
 const headers={Accept:'application/json','X-Community-Session':csrf||'guest'};
 let expired=false,observer,loading=false,writing=false;
 async function request(url,options={}){
  const response=await fetch(url,{headers,...options});
  if([401,403,404].includes(response.status)||response.redirected){
   expired=true;
   observer?.disconnect();
   document.querySelector('#main').replaceChildren('内容不可见或登录状态已变化，请刷新页面。');
  }
  if(expired||!response.ok)throw Error();
  if(options.method!=='HEAD')return response.json();
 }
 const verify=()=>request(endpoint,{method:'HEAD'}).catch(()=>{});
 window.addEventListener('pageshow',event=>{if(event.persisted)verify();});
 document.addEventListener('visibilitychange',()=>{if(!document.hidden)verify();});
 const send=(action,data={})=>request(form.getAttribute('action'),{method:'POST',body:new URLSearchParams({csrf,action,...data})});
 for(const button of group.querySelectorAll('[data-toggle]')){
  button.onclick=async()=>{
   if(!form){group.querySelector('[data-login]').hidden=false;return;}
   const status=group.querySelector('[data-toggle-status]');
   const kind=button.dataset.toggle,isStar=kind==='star';
   const action=(button.getAttribute('aria-pressed')==='true'?'un':'')+kind;
   button.disabled=true;
   button.setAttribute('aria-busy','true');
   status.textContent='';
   try{
    const data=await send(action);
    const on=isStar?data.starred:data.favorite;
    button.setAttribute('aria-pressed',String(on));
    button.querySelector('span').textContent=isStar?(on?'已 Star':'Star'):(on?'已收藏':'收藏');
    if(isStar){
     button.setAttribute('aria-label',on?'取消 Star':'Star');
     button.querySelector('b').textContent=data.stars;
    }
    status.textContent=isStar?(on?'已 Star':'已取消 Star'):(on?'已加入我的收藏，仅自己可见':'已移出我的收藏');
   }catch{status.textContent=(isStar?'Star':'收藏')+'操作失败，请重试。';}
   finally{button.disabled=false;button.removeAttribute('aria-busy');}
  };
 }
 function updateCount(count){
  for(const node of document.querySelectorAll('[data-comment-count]'))node.textContent=count;
  find('[data-empty]').hidden=count!==0;
 }
 if(form){
  const input=form.elements.body,submit=form.querySelector('button');
  // Keep the submission ID in this page only until the server acknowledges it.
  let pendingComment;
  const sync=()=>{
   const body=input.value.trim();
   submit.disabled=writing||!body;
   submit.textContent=pendingComment?.body===body?'重试发表':'发表评论';
  };
  input.oninput=sync;
  sync();
  async function change(row){
   if(writing)return;
   writing=true;
   sync();
   input.readOnly=!row;
   feedback.textContent='正在提交…';
   const buttons=row?.querySelectorAll('button')??[];
   for(const button of buttons)button.disabled=true;
   try{
    const body=input.value.trim();
    if(!row&&pendingComment?.body!==body)pendingComment={body,request_id:crypto.randomUUID()};
    const data=row?await send('delete-comment',{comment_id:row.dataset.comment}):await send('comment',pendingComment);
    if(row){
     const target=row.nextElementSibling||row.previousElementSibling||find('h2');
     row.remove();
     target.focus();
    }else{
     list.insertAdjacentHTML('afterbegin',data.html);
     pendingComment=undefined;
     input.value='';
    }
    updateCount(data.comments);
    feedback.textContent=row?'评论已删除':'评论已发表';
   }catch{feedback.textContent=row?'删除失败，请重试。':'发表结果尚未确认，请重试。重试不会重复发表。';}
   finally{
    writing=false;
    input.readOnly=false;
    sync();
    for(const button of buttons)button.disabled=false;
   }
  }
  form.onsubmit=event=>{event.preventDefault();if(input.value.trim())change();};
  list.onclick=event=>{
   const button=event.target.closest('button');
   if(!button||writing)return;
   const row=button.closest('[data-comment]');
   if(button.hasAttribute('data-remove-comment'))return change(row);
   const show=button.hasAttribute('data-delete');
   row.querySelector('[data-confirm-delete]').hidden=!show;
   row.querySelector('[data-delete]').hidden=show;
   row.querySelector(show?'[data-cancel-delete]':'[data-delete]').focus();
  };
 }
 async function load(manual){
  if(loading||!more.dataset.more||expired)return;
  loading=true;
  observer?.unobserve(more);
  list.setAttribute('aria-busy','true');
  more.setAttribute('aria-disabled','true');
  loadStatus.textContent='正在加载评论…';
  try{
   const {html,next}=await request(endpoint+'?cursor='+encodeURIComponent(more.dataset.more));
   const previous=list.lastElementChild;
   list.insertAdjacentHTML('beforeend',html);
   more.dataset.more=next;
   more.hidden=!next;
   more.textContent='加载更多评论';
   loadStatus.textContent=next?'已加载更多评论':'已显示全部评论';
   if(manual)(previous?.nextElementSibling||list.firstElementChild||find('h2')).focus();
   if(next)observer?.observe(more);
  }catch{
   more.textContent='重试';
   loadStatus.textContent='后续内容加载失败，已显示的内容仍可查看。';
  }finally{
   list.removeAttribute('aria-busy');
   more.removeAttribute('aria-disabled');
   loading=false;
  }
 }
 more.onclick=()=>load(true);
 if('IntersectionObserver' in window&&!more.hidden){
  observer=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting))load(false);},{rootMargin:'0px 0px 160px'});
  observer.observe(more);
  find('[data-skip]').onclick=()=>{observer.disconnect();observer=undefined;};
 }
}
