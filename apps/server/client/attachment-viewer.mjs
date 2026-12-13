import {getDocument,GlobalWorkerOptions} from 'pdfjs-dist/build/pdf.mjs';
GlobalWorkerOptions.workerSrc='/document-worker.mjs';
const root=document.querySelector('[data-file-api]');
if(root){
 const status=root.querySelector('[role=status]'),pages=root.querySelector('.attachment-pages'),tools=root.querySelector('.attachment-viewer-tools'),count=root.querySelector('[data-page-count]'),prev=root.querySelector('[data-page-prev]'),next=root.querySelector('[data-page-next]'),zoom=tools.querySelector('select');
 let pdf,pageNumber=1,renderTask,ticket=0;
 const render=async()=>{
  if(!pdf)return;const current=++ticket;renderTask?.cancel();
  try{
   const page=await pdf.getPage(pageNumber);if(current!==ticket)return;
   const natural=page.getViewport({scale:1}),ratio=Math.min(window.devicePixelRatio||1,2);
   let scale=zoom.value==='fit'?Math.max(.1,Math.min((pages.clientWidth||700)/natural.width,1.6)):Number(zoom.value);
   scale=Math.min(scale,4096/natural.width/ratio,8192/natural.height/ratio);
   const viewport=page.getViewport({scale:scale*ratio}),canvas=document.createElement('canvas');canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);canvas.style.width=Math.round(viewport.width/ratio)+'px';canvas.setAttribute('aria-label',`文档第 ${pageNumber} 页`);canvas.setAttribute('role','img');
   count.textContent=pageNumber+' / '+pdf.numPages;prev.disabled=pageNumber===1;next.disabled=pageNumber===pdf.numPages;status.hidden=true;pages.replaceChildren(canvas);
   renderTask=page.render({canvas,canvasContext:canvas.getContext('2d'),viewport,background:'#fff'});await renderTask.promise;
  }catch(e){if(e.name==='RenderingCancelledException')return;status.hidden=false;status.textContent='这一页未能显示，请下载原件查看。';}
 };
 prev.onclick=()=>{if(pageNumber>1){pageNumber--;render();}};next.onclick=()=>{if(pdf&&pageNumber<pdf.numPages){pageNumber++;render();}};zoom.onchange=render;
 let timer;window.addEventListener('resize',()=>{clearTimeout(timer);timer=setTimeout(()=>{if(zoom.value==='fit')render();},140);});
 async function load(){
  const controller=new AbortController();let response;
  const timeout=setTimeout(()=>controller.abort(),150000);
  try{
   for(let attempt=0;attempt<70;attempt++){
    response=await fetch(root.dataset.fileApi,{signal:controller.signal,credentials:'same-origin',cache:'no-store'});
    if(response.status===202){const data=await response.json();status.textContent=data.message||'正在生成预览…';await new Promise(resolve=>setTimeout(resolve,2000));continue;}
    if(response.status===429&&attempt<10){status.textContent='正在等待预览服务…';await new Promise(resolve=>setTimeout(resolve,3000));continue;}
    break;
   }
   if(!response?.ok||response.status===202){let text='预览暂不可用，请下载原件查看。';try{text=(await response.json()).error||text;}catch{}throw Error(text);}
   const type=response.headers.get('content-type')||'';
   if(type.includes('application/pdf')){const data=new Uint8Array(await response.arrayBuffer());pdf=await getDocument({data,isEvalSupported:false,useSystemFonts:true}).promise;tools.hidden=false;await render();}
   else if(type.startsWith('image/')){const img=document.createElement('img'),url=URL.createObjectURL(await response.blob());img.alt='附件图片预览';img.src=url;img.onload=()=>URL.revokeObjectURL(url);pages.replaceChildren(img);status.hidden=true;}
   else{const pre=document.createElement('pre');pre.textContent=await response.text();pages.replaceChildren(pre);status.hidden=true;}
  }catch(e){status.hidden=false;status.textContent=e.name==='AbortError'?'预览等待超时，请稍后重试或下载原件。':e.message||'预览暂不可用，请下载原件。';}
  finally{clearTimeout(timeout);}
 }
 load();
}
