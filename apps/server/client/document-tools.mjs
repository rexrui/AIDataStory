import {Node} from '@tiptap/core';
import {mountMaterials,updateCount,iconButton} from './materials.mjs';

const imageName=/\.(?:png|jpe?g|webp)$/i;
const media=(form,id)=>'/workspace/media/'+form.elements.docId.value+'/'+id;
export const documentImage=form=>Node.create({
 name:'documentImage',group:'block',atom:true,draggable:true,
 addAttributes(){return {'data-file':{default:''},'data-size':{default:'100'}};},
 parseHTML(){return [{tag:'img[data-file]',getAttrs:node=>/^[\da-f-]{36}$/.test(node.dataset.file)?{}:false}];},
 renderHTML({HTMLAttributes:attrs}){
  return ['img',{...attrs,alt:'正文插图',src:media(form,attrs['data-file'])}];
 }
});

export function mountTools({editor,toolbar,form,button,state,isPlain,setClean}){
 const el=form.elements,docId=el.docId.value;
 const hidden=(name,value)=>{
  const input=document.createElement('input');input.type='hidden';input.name=name;input.value=value;form.append(input);return input;
 };
 const list=JSON.parse(form.dataset.files);
 const refs=hidden('fileRefs','[]');
 const section=form.querySelector('[data-file-list]');
 const saved=new Set(JSON.parse(form.dataset.saved));
 const indexed=new Map(JSON.parse(section.dataset.indexed).map(item=>[item.file_id,item.truncated?'已部分解析':'已可检索']));
 section.addEventListener('file-indexed',e=>indexed.set(e.target.dataset.file,e.detail));
 mountMaterials(form,button);
 const controls=document.createElement('div');
 controls.className='doc-file-list';
 const status=document.createElement('p');status.setAttribute('role','status');
 const insert=file=>{
  if(isPlain()){
   status.textContent='图片已在附件中，请切换到富文本后插入。';
   return;
  }
  document.querySelector('[data-tab="body"]').click();
  editor.chain().focus().insertContent({type:'documentImage',attrs:{'data-file':file.id,'data-size':'100'}}).run();
 };
 const fileRefs=()=>JSON.stringify(list.map(({id,access})=>({id,access:access||'inherit'})));
 const changed=()=>{refs.value=fileRefs();refs.dispatchEvent(new Event('input',{bubbles:true}));};
 const pruneImages=()=>{
  if(isPlain())return;
  const tr=editor.state.tr;
  editor.state.doc.descendants((n,pos)=>{
   if(n.type.name==='documentImage'&&!list.some(file=>file.id===n.attrs['data-file'])){
    const at=tr.mapping.map(pos);tr.delete(at,at+n.nodeSize);
   }
  });
  if(tr.docChanged)editor.view.dispatch(tr);
 };
 const draw=()=>{
  refs.value=fileRefs();
  controls.replaceChildren();
  list.forEach((file,i)=>{
   const row=document.createElement('div');row.className='kb-item doc-file-row';row.dataset.file=file.id;
   const kind=document.createElement('small');kind.textContent=file.name.split('.').pop().toUpperCase();
   const name=document.createElement('span');name.textContent=file.name;
   const meta=document.createElement('small');
   meta.textContent=file.size<1024?file.size+' B':file.size<1048576?(file.size/1024).toFixed(1)+' KiB':(file.size/1048576).toFixed(2)+' MiB';
   name.append(meta);
   const access=document.createElement('select');access.setAttribute('aria-label',file.name+' 可见性');
   access.append(new Option('跟随资产','inherit'),new Option('仅自己','private'));
   access.value=file.access||'inherit';access.onchange=()=>{file.access=access.value;changed();};
   row.append(kind,name,access);
   if(imageName.test(file.name))row.append(button('插入正文','插入正文',()=>insert(file)));
   if(saved.has(file.id)){
    const preview=document.createElement('a');preview.href='/workspace/'+docId+'/files/'+file.id+'/view';preview.target='_blank';preview.rel='noopener';preview.textContent='预览';row.append(preview);
    const download=document.createElement('a');download.href='/workspace/'+docId+'/files/'+file.id;download.textContent='下载';row.append(download);
    if(file.size>5*1024*1024){
     const hint=document.createElement('small');hint.textContent='超过 5 MiB，不解析全文';row.append(hint);
    }else if(!form.hasAttribute('data-deleted')){
     const parsed=indexed.get(file.id);
     const info=document.createElement('small');info.dataset.indexStatus='';info.setAttribute('role','status');
     info.textContent=parsed||'未解析';
     const index=document.createElement('button');index.type='button';index.dataset.index=file.id;
     index.textContent=parsed?'重新解析':'解析附件';row.append(info,index);
    }
   }
   row.append(iconButton(button,'移除',file.name,()=>{
    if(!confirm('从当前文档移除此文件和正文引用？历史版本仍保留。'))return;
    list.splice(i,1);pruneImages();draw();changed();
   }));
   controls.append(row);
  });
  updateCount();
 };
 let busy=0,queue=Promise.resolve(),queuedSubmit=false;
 const failures=document.createElement('div'),meter=document.createElement('progress');
 meter.max=100;meter.hidden=true;meter.setAttribute('aria-label','上传进度');
 window.addEventListener('beforeunload',e=>{if(busy){e.preventDefault();e.returnValue='';}});
 async function waitForCloud(ticket,name){
  let misses=0;
  for(;;){
   status.textContent='正在保存到云端 · '+name+' · '+meter.value+'% · 请勿关闭页面';
   await new Promise(resolve=>setTimeout(resolve,misses?4000:2000));
   let res;
   try{res=await fetch('/workspace/upload/'+encodeURIComponent(ticket),{cache:'no-store',signal:AbortSignal.timeout(15000)});}
   catch{if(++misses<=5)continue;throw Error('云端连接中断，请检查网络后重试。');}
   if(!res.ok)throw Error('云端保存失败或会话已过期，请重试。');
   const data=await res.json();misses=0;
   if(res.status===200&&data.id)return data;
   if(res.status!==202)throw Error('上传状态异常，请重试。');
   meter.value=data.percent;
  }
 }
 async function upload(data,file){
  if(file.size<=5*1024*1024){
   data.set('attachment',file,file.name);
   return sendPart(data,file,0,file.size);
  }
  const step=4*1024*1024;
  data.set('sliceTotal',String(file.size));
  for(let i=0;i<file.size;i+=step){
   const chunk=file.slice(i,i+step);
   data.set('attachment',chunk,file.name);
   data.set('sliceOffset',String(i));
   const result=await sendPart(data,file,i,chunk.size);
   if(result.id&&i+chunk.size===file.size)return result;
   if(!result.part||result.next!==i+chunk.size)throw Error('分片确认失败，请重试。');
   data.set('sliceTicket',result.part);
  }
  throw Error('未收到文件保存确认，请重试。');
 }
 function sendPart(data,file,offset,length){
  const name=file.name;
  return new Promise((resolve,reject)=>{
   const xhr=new XMLHttpRequest();
   xhr.open('POST','/workspace/upload');
   xhr.setRequestHeader('Prefer','respond-async');
   xhr.responseType='json';xhr.timeout=600000;
   xhr.upload.onprogress=e=>{
    if(!e.lengthComputable)return;
    meter.value=Math.floor((offset+length*e.loaded/e.total)/file.size*100);
    status.textContent=meter.value===100?'正在保存 '+name:'正在上传 '+name+' · '+meter.value+'%';
   };
   xhr.onerror=xhr.ontimeout=xhr.onabort=()=>reject(Error('网络中断或超时，请重试。'));
   xhr.onload=()=>{
    if(xhr.status===202&&xhr.response?.ticket){meter.value=0;return resolve(waitForCloud(xhr.response.ticket,name));}
    if(xhr.status===200&&(xhr.response?.id||xhr.response?.part))return resolve(xhr.response);
    reject(Error(({413:'单个文件不能超过 100 MiB。',429:'当前上传繁忙，请稍后重试。',403:'请确认登录状态后重试。'})[xhr.status]||'上传失败，请检查文件格式后重试。'));
   };
   xhr.send(data);
  });
 }
 const enqueue=(items,inline=false,access=el.attachmentAccess.value)=>{
  for(const f of items){
   busy++;
   queue=queue.then(async()=>{
    if(list.length>=10||f.size>100*1024*1024||!f.size)throw Error('最多 10 个文件，每个不超过 100 MiB，不能上传空文件。');
    const data=new FormData();
    for(const key of ['csrf','docId','type','version','topic'])data.append(key,el[key]?.value||'');
    meter.hidden=false;meter.value=0;
    status.textContent='正在上传 '+f.name+'…';
    const meta=await upload(data,f);meta.access=access;
    list.push(meta);draw();changed();
    status.textContent='已上传 '+list.length+' / 10 · 保存后附加到资产';
    if(inline)insert(meta);
   }).catch(e=>{
    state.textContent='有附件未上传';status.textContent='';
    const row=document.createElement('div');row.className='upload-error';row.setAttribute('role','alert');
    const msg=document.createElement('span');msg.textContent=f.name+' · '+e.message;row.append(msg);
    if(f.size&&f.size<=100*1024*1024)row.append(button('重试上传 '+f.name,'重试',()=>{row.remove();enqueue([f],inline,access);}));
    row.append(button('忽略 '+f.name,'忽略',()=>{row.remove();if(!failures.childElementCount)state.textContent='已忽略失败的附件';}));
    failures.append(row);
   }).finally(()=>{busy--;meter.hidden=true;});
  }
 };
 section.replaceChildren(controls,status,meter,failures);
 if(el.attachment){
  const picker=el.attachment;picker.hidden=true;
  picker.onchange=()=>{enqueue(Array.from(picker.files));picker.value='';};
  const addImage=button('插入图片','图片',()=>{
   const input=document.createElement('input');input.type='file';input.accept='image/png,image/webp,image/jpeg';input.multiple=true;
   input.onchange=()=>enqueue(Array.from(input.files),true);input.click();
  });
  toolbar.insertBefore(addImage,toolbar.children[2]);
  const resize=button('缩放图片','宽度 100%',()=>{
   const width=Number(editor.getAttributes('documentImage')['data-size']);
   editor.chain().focus().updateAttributes('documentImage',{'data-size':String(width>25?width-25:100)}).run();
   updateSize();
  });
  const updateSize=()=>{
   resize.hidden=!editor.isActive('documentImage');
   resize.textContent='宽度 '+editor.getAttributes('documentImage')['data-size']+'%';
  };
  addImage.after(resize);updateSize();editor.on('selectionUpdate',updateSize);
  for(const event of ['paste','drop'])editor.view.dom.addEventListener(event,e=>{
   const images=Array.from((e.clipboardData||e.dataTransfer)?.files||[]).filter(f=>/^image\/(png|jpeg|webp)$/.test(f.type));
   if(images.length){e.preventDefault();e.stopImmediatePropagation();enqueue(images,true);}
  },true);
 }
 draw();

 let timer,writing,epoch=0,conflict=false,submitting=false;
 const tell=message=>{state.textContent=message;state.dataset.dirty='true';};
 async function snapshot(){
  if(form.hasAttribute('data-handoff')||submitting||conflict||form.hasAttribute('data-deleted')||form.hasAttribute('data-pending'))return;
  if(writing){timer=setTimeout(snapshot,500);return;}
  const current=epoch;
  const data=new FormData(form);data.delete('attachment');
  tell('正在保存恢复稿…');
  writing=fetch('/workspace/snapshot',{method:'POST',body:JSON.stringify(Object.fromEntries(data)),headers:{'content-type':'application/json'},signal:AbortSignal.timeout(12000)})
   .then(async res=>{
    if(res.status===422&&(await res.json()).error==='DRAFT_LIMIT')throw Error('已满 50 份新建恢复稿。本次未自动保存，请直接保存资产，或在「我的资产」清理恢复稿。');
    if(res.status===409){conflict=true;throw Error('版本已变更，请复制修改后刷新');}
    if(!res.ok)throw Error(res.status===403?'登录已失效，请先备份正文':'恢复稿未保存，请检查长度或网络');
    el.seq.value=(await res.json()).seq;
    if(current===epoch&&!busy){tell('恢复稿已保存 · 未提交');epoch=0;setClean();}
   }).catch(e=>{tell(e instanceof TypeError?'网络中断 · 恢复稿未保存':e.message);})
   .finally(()=>{writing=undefined;});
  await writing;
 }
 const changedField=e=>{
  if(!e.target.name||e.target===el.attachment)return;
  clearTimeout(timer);epoch++;
  if(!conflict&&!submitting)timer=setTimeout(snapshot,3000);
 };
 form.addEventListener('input',changedField);form.addEventListener('change',changedField);
 if(form.hasAttribute('data-unsaved'))timer=setTimeout(snapshot,3000);
 window.addEventListener('online',()=>{if(epoch&&!submitting&&!writing)void snapshot();});
 const discard=document.querySelector('[data-discard]');
 if(discard)discard.onclick=async()=>{
  if(!confirm('丢弃云端恢复稿及当前未提交修改？已保存版本不受影响。'))return;
  clearTimeout(timer);await writing;
  try{
   const res=await fetch('/workspace/discard',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({docId,seq:discard.dataset.discard||el.seq.value,csrf:el.csrf.value})});
   if(!res.ok)throw Error();
   setClean();location.assign(form.getAttribute('action'));
  }catch{tell('丢弃失败，请刷新查看最新版本');}
 };
 form.addEventListener('submit',e=>{
  if(e.defaultPrevented)return;
  clearTimeout(timer);
  if(conflict||form.hasAttribute('data-pending')){
   e.preventDefault();window.__documentSubmitting=false;tell(conflict?'版本已变更，请先备份修改':'请先继续或丢弃恢复稿');return;
  }
  if(writing||busy){
   e.preventDefault();window.__documentSubmitting=false;
   if(queuedSubmit)return;
   queuedSubmit=true;
   Promise.all([writing,queue]).then(()=>{
    queuedSubmit=false;
    if(!failures.childElementCount)form.requestSubmit(e.submitter);
   });
   return;
  }
  if(failures.childElementCount){
   e.preventDefault();window.__documentSubmitting=false;
   if(confirm('部分文件上传失败。忽略失败的文件并继续？')){failures.replaceChildren();form.requestSubmit(e.submitter);}
   return;
  }
  submitting=true;
 });
 window.addEventListener('pageshow',()=>{submitting=false;});
 return pruneImages;
}
