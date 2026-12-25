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
