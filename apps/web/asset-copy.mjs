document.querySelector('[data-copy-source]')?.addEventListener('click',async e=>{
 const button=e.currentTarget,url=button.dataset.copySource,status=document.querySelector('[data-copy-status]');
 button.disabled=true;
 status.textContent='正在读取正文…';
 try{
  const response=await fetch(url,{cache:'no-store',redirect:'error'});
  if(!response.ok)throw Error();
  const text=await response.text();
  try{
   await navigator.clipboard.writeText(text);
   status.textContent='已复制正文。';
   if(!button.hasAttribute('data-team'))void fetch(url+'ied',{method:'POST'}).catch(()=>{});
  }catch{
   const manual=document.createElement('textarea');
   manual.readOnly=true;manual.rows=4;manual.value=text;
   manual.setAttribute('aria-label','手动复制正文');
   status.replaceChildren('剪贴板不可用，请手动复制下方正文。',manual);
   manual.select();
  }
 }catch{status.textContent='暂时无法读取正文，请刷新后重试。';}
 finally{button.disabled=false;}
});

for(const action of document.querySelectorAll('[data-use-section]')){
 action.onclick=()=>document.getElementById('tab-body')?.click();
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
  if(expired||!response.ok)throw Object.assign(Error(),{status:response.status});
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
  const category=form.elements.feedback;
  const sameSubmission=body=>pendingComment?.body===body&&pendingComment.feedback===category.value;
  const sync=()=>{
   const body=input.value.trim();
   submit.disabled=writing||!body;
   submit.textContent=sameSubmission(body)?'重试发表':'发表评论';
  };
  input.oninput=category.onchange=sync;
  sync();
  async function change(row){
   if(writing)return;
   writing=true;
   sync();
   input.readOnly=category.disabled=!row;
   feedback.textContent='正在提交…';
   const buttons=row?.querySelectorAll('button')??[];
   for(const button of buttons)button.disabled=true;
   try{
    const body=input.value.trim();
    if(!row&&!sameSubmission(body))pendingComment={body,feedback:category.value,revision:form.elements.revision.value,request_id:crypto.randomUUID()};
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
   }catch(error){
    feedback.textContent=row?'删除失败，请重试。':error.status===409?'公开修订已变化，请保留输入并刷新后核对。':'发表结果尚未确认，请重试。重试不会重复发表。';
   }
   finally{
    writing=false;
    input.readOnly=category.disabled=false;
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
