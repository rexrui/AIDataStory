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
    if(!form.hasAttribute('data-deleted')){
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
 let busy=0,queue=Promise.resolve(),failed=false,queuedSubmit=false;
 const enqueue=(items,inline=false)=>{
  if(!items.length)return;
  const access=el.attachmentAccess.value;
  failed=false;
  for(const f of items){
   busy++;
   queue=queue.then(async()=>{
    if(list.length>=10||f.size>5242880||!f.size)throw Error('最多 10 个文件，每个不超过 5 MiB，不能上传空文件。');
    const data=new FormData();
    for(const key of ['csrf','docId','type','version','topic'])data.append(key,el[key]?.value||'');
    data.append('attachment',f,f.name);
    status.textContent='正在上传 '+f.name+'…';
    const res=await fetch('/workspace/upload',{method:'POST',body:data});
    if(!res.ok)throw Error(res.status===429?'当前上传次数较多，请稍后再试。':'上传失败，请检查格式、大小和登录状态。');
    const meta=await res.json();meta.access=access;
    list.push(meta);draw();changed();
    if(!failed)status.textContent='已上传 '+list.length+' / 10 · 保存后附加到资产';
    if(inline)insert(meta);
   }).catch(e=>{failed=true;state.textContent='有附件未上传';status.textContent=e.message||'上传失败，请重试';}).finally(()=>{busy--;});
  }
 };
 section.replaceChildren(controls,status);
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
  if(submitting||conflict||form.hasAttribute('data-deleted')||form.hasAttribute('data-pending'))return;
  if(busy||writing){timer=setTimeout(snapshot,500);return;}
  const current=epoch;
  const data=new FormData(form);data.delete('attachment');
  tell('正在保存恢复稿…');
  writing=fetch('/workspace/snapshot',{method:'POST',body:JSON.stringify(Object.fromEntries(data)),headers:{'content-type':'application/json'},signal:AbortSignal.timeout(12000)})
   .then(async res=>{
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
    if(!failed)form.requestSubmit(e.submitter);
   });
   return;
  }
  if(failed){
   e.preventDefault();window.__documentSubmitting=false;
   if(confirm('部分文件上传失败。忽略失败的文件并继续？')){failed=false;form.requestSubmit(e.submitter);}
   return;
  }
  submitting=true;
 });
 window.addEventListener('pageshow',()=>{submitting=false;});
 return pruneImages;
}
