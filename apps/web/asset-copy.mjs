document.querySelector('[data-copy-source]')?.addEventListener('click',async e=>{
 if(!navigator.clipboard)return;
 e.preventDefault();
 const url=e.currentTarget.dataset.copySource,status=document.querySelector('[data-copy-status]');
 try{const r=await fetch(url);if(!r.ok)throw Error();await navigator.clipboard.writeText(await r.text());status.textContent='已复制正文。';void fetch(url+'ied',{method:'POST'}).catch(()=>{});}
 catch{status.textContent='未能复制：资产可能已下架，或浏览器没有授予剪贴板权限。';}
});
