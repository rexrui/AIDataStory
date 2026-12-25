import {maxFileBytes,smallFileBytes,reserveTransfer} from './file-limits.js';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Profile} from '../identity/store.js';
import type {AttachmentStorage} from './files.js';
import type {Attachment} from './model.js';
import {esc,page} from '../identity/views.js';
import {OfficePreviewCache,officeExtensions} from './office.js';

type Access={file:Attachment;actor?:Profile;csrf:string};
type Scope='assets'|'workspace';
export const documentCsp="default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self' blob:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
export function attachmentPreviews(app:FastifyInstance,files:AttachmentStorage|undefined,authorize:(req:FastifyRequest,scope:Scope)=>Promise<Access|undefined>,dir?:string){
 const cache=dir?new OfficePreviewCache(dir):undefined;
 const bytesCache=new Map<string,{bytes:Buffer;until:number}>();
 const limits=new Map<string,{count:number;until:number}>();let reads=0;
 const kind=(name:string)=>{const ext=name.split('.').pop()?.toLowerCase()||'';return officeExtensions.includes(ext as typeof officeExtensions[number])?'office':ext==='pdf'?'pdf':['png','jpg','jpeg','webp'].includes(ext)?'image':['md','txt','json'].includes(ext)?'text':'unsupported';};
 for(const scope of ['assets','workspace'] as const){
  const base=`/${scope}/:id/files/:fileId`;
  app.get(base+'/view',async(req,reply)=>{
   const access=await authorize(req,scope);if(!access)return reply.code(404).send();
   const {file,actor,csrf}=access,{id,fileId}=req.params as {id:string;fileId:string};
   const endpoint=`/${scope}/${id}/files/${fileId}`,back=scope==='workspace'?'/workspace/'+id+'?read=1':'/assets/'+id;
   reply.header('content-security-policy',documentCsp);
   return reply.type('text/html').send(page('附件预览',`<section class="attachment-viewer" data-file-api="${endpoint}/preview" data-file-kind="${kind(file.name)}"><header class="attachment-viewer-head"><div><a href="${back}">← 返回资产</a><h1>${esc(file.name)}</h1><p>只读预览 · ${(file.size/1024/1024).toFixed(2)} MiB · ${file.access==='private'?'仅自己':'跟随资产权限'}</p></div><a class="secondary" href="${endpoint}">下载原件 ↓</a></header><p class="attachment-viewer-note">预览不修改原文件。Office 文件使用分页静态预览，复杂字体、动画、宏或部分排版可能与原件不同。</p><div class="attachment-viewer-tools" role="group" aria-label="预览翻页与缩放" hidden><button type="button" data-page-prev aria-label="上一页">←</button><span data-page-count></span><button type="button" data-page-next aria-label="下一页">→</button><select aria-label="预览缩放"><option value="fit">适合宽度</option><option value="0.75">75%</option><option value="1">100%</option><option value="1.25">125%</option><option value="1.5">150%</option></select></div><p class="attachment-viewer-status" role="status">正在载入附件…</p><div class="attachment-pages"></div></section>`,actor,csrf,'<script type="module" src="/attachment-viewer.mjs"></script>'));
  });
  app.get(base+'/preview',async(req,reply)=>{
   const access=await authorize(req,scope);if(!access)return reply.code(404).send();
   if(!files?.read)return reply.code(503).send({error:'预览暂不可用，可下载原件查看。'});
   const now=Date.now();for(const [key,value]of limits)if(value.until<now)limits.delete(key);
   const limit=limits.get(req.ip)??{count:0,until:now+60000};
   if(++limit.count>90||limits.size>1024)return reply.code(429).header('retry-after','30').send({error:'请求较多，请稍后再试。'});limits.set(req.ip,limit);
   const {file}=access,type=kind(file.name);if(type==='unsupported')return reply.code(415).send({error:'此文件可下载使用，暂不支持站内预览。'});
   if(reads>=2)return reply.code(429).header('retry-after','3').send({error:'附件正在载入，请稍后重试。'});
   if(file.size>maxFileBytes)return reply.code(413).send();
   const streamLarge=file.size>smallFileBytes&&type!=='office'&&files.stream;
   const release=reserveTransfer(streamLarge?0:file.size);
   reads++;
   try{
    const ext=file.name.split('.').pop()?.toLowerCase();
    const mime=type==='pdf'?'application/pdf':type==='image'?(ext==='jpg'||ext==='jpeg'?'image/jpeg':'image/'+ext):'text/plain; charset=utf-8';
    if(streamLarge)return reply.type(mime).send(await files.stream!(file));
    for(const [id,value]of bytesCache)if(value.until<now)bytesCache.delete(id);
    let bytes=bytesCache.get(file.id)?.bytes;
    if(!bytes){bytes=await files.read(file);if(bytes.length>maxFileBytes||bytes.length!==file.size)throw Error('Attachment size changed');if(bytes.length<=smallFileBytes){if(bytesCache.size>=2)bytesCache.delete(bytesCache.keys().next().value!);bytesCache.set(file.id,{bytes,until:now+60000});}}
    if(type==='office'){
     if(!cache)return reply.code(503).send({error:'Office 预览服务暂不可用，可下载原件查看。'});
     const result=await cache.ensure(file,bytes);
     if(result.state==='pending')return reply.code(202).header('retry-after','2').send({state:'pending',message:'正在生成预览，首次打开可能需要一些时间…'});
     if(result.state!=='ready'||!result.path)return reply.code(422).send({error:result.message||'预览失败，可下载原件查看。'});
     const handle=await open(result.path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
     const info=await handle.stat();if(!info.isFile()||info.size>25*1024*1024){await handle.close();throw Error('Invalid preview output');}
     return reply.type('application/pdf').send(handle.createReadStream());
    }
    return reply.type(mime).send(bytes);
   }catch{return reply.code(502).send({error:'附件预览暂不可用，原件仍可下载。'});}finally{release();reads--;}
  });
 }
}
