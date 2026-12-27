// Compatibility for an already open page. Leave all entered values in place.
const root=document.getElementById('material-skill');
if(root){
 root.addEventListener('submit',event=>event.preventDefault(),true);
 for(const button of root.querySelectorAll('button'))button.disabled=true;
 const notice=document.createElement('p');
 notice.className='assistant-upgrade';
 notice.setAttribute('role','status');
 notice.textContent='此入口已更新。请先复制未保存的内容，再在新标签页打开我的资产，使用 AI 助手。';
 root.prepend(notice);
}
