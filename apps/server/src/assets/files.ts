import type { FastifyRequest, FastifyReply } from 'fastify';
import { mkdir, open, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { uuid, isType, type AssetType, type Attachment, type Form } from './model.js';
import {officeUploadAllowed,officeExtensions} from './office.js';

const MiB=1024*1024;
type Upload={name:string;bytes:Buffer};
export interface AttachmentStorage{
 read(file:Attachment):Promise<Buffer>;
 write(file:Attachment,upload:Upload):Promise<void>;
 remove(file:Attachment):Promise<void>;
 download(reply:FastifyReply,file:Attachment,onMissing?:()=>FastifyReply):Promise<FastifyReply>;
}
export async function parseAssetForm(req:FastifyRequest):Promise<{form:Form;upload?:Upload}>{
  if(!req.isMultipart()) return {form:(req.body??{}) as Form};
  const form:Form=Object.create(null);
  let upload:Upload|undefined;
  for await(const part of req.parts({limits:{fileSize:5*MiB,files:1,fields:36,fieldSize:192*1024,parts:37}})){
    if(part.type==='file') {
      const bytes=await part.toBuffer();
      if(part.filename) upload={name:part.filename.replace(/^.*[\\/]/,'').replace(/[\x00-\x1f\x7f]/g,'_').slice(0,150),bytes};
    } else if(typeof part.value==='string' && !part.valueTruncated && !Object.hasOwn(form,part.fieldname)) form[part.fieldname]=part.value;
    else throw Object.assign(new Error('Invalid or duplicate form field'),{statusCode:400});
  }
  return {form,upload};
}

export function attachmentFor(type:AssetType,upload:Upload){
  const {name,bytes}=upload;
  if(!bytes.length || !name || bytes.length>5*MiB) return null;
  const meta=()=>({id:randomUUID(),name,size:bytes.length});
  if(officeUploadAllowed(name,bytes))return meta();
  if(/\.pdf$/i.test(name)&&bytes.subarray(0,5).toString()==='%PDF-')return meta();
  if(type==='skill'&&/\.zip$/i.test(name)&&bytes.length>=22&&['504b0304','504b0506'].includes(bytes.subarray(0,4).toString('hex')))return meta();
  const png=bytes.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
  const jpeg=bytes.subarray(0,3).equals(Buffer.from('ffd8ff','hex'));
  const webp=bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP';
  if(((/\.png$/i.test(name)&&png)||(/\.jpe?g$/i.test(name)&&jpeg)||(/\.webp$/i.test(name)&&webp))) return meta();
  if(/\.(md|txt|json)$/i.test(name)){
    try {const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);if(text.includes('\0')) return null;if(/\.json$/i.test(name)) JSON.parse(text);}
    catch {return null;}
    return {id:randomUUID(),name,size:bytes.length};
  }
  return null;
}

export function locateAttachment(file:Attachment,topic:string,type:AssetType,assetId:string,bytes:Buffer,privateOnly=false):Attachment{
 if(!uuid.test(assetId)||!uuid.test(file.id)||!isType(type)||!/^[_a-zA-Z0-9-]{1,64}$/.test(topic||'_unassigned'))throw Error('Invalid attachment identity');
 const ext=file.name.match(/\.([a-z0-9]+)$/i)?.[1].toLowerCase();
 if(!ext||!['md','txt','json','pdf','zip','png','jpg','jpeg','webp',...officeExtensions].includes(ext))throw Error('Invalid attachment extension');
 return {...file,objectKey:`assets/${topic||'_unassigned'}/${type}/${assetId}/${file.id}/file.${ext}`,sha256:createHash('sha256').update(bytes).digest('hex'),...(privateOnly?{access:'private' as const}:{})};
}

export async function persistFile(dir:string,file:Attachment,upload:Upload){
  await mkdir(dir,{recursive:true,mode:0o700});
  await writeFile(join(dir,file.id),upload.bytes,{flag:'wx',mode:0o600});
}
export async function removeFile(dir:string,file:Attachment){await unlink(join(dir,file.id)).catch(()=>{});}
export async function sendFile(reply:FastifyReply,dir:string,file:Attachment,onMissing=()=>reply.code(404).send()){
  try {
    const handle=await open(join(dir,file.id),'r');
    return attachmentResponse(reply,file).send(handle.createReadStream());
  } catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT') return onMissing();throw error;}
}
export function attachmentResponse(reply:FastifyReply,file:Attachment){
 const name=encodeURIComponent(Buffer.from(file.name).toString('utf8')).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
 return reply.header('content-disposition',`attachment; filename="asset-file"; filename*=UTF-8''${name}`).type('application/octet-stream');
}
export const diskAttachments=(dir:string):AttachmentStorage=>({read:async file=>{const handle=await open(join(dir,file.id),'r');try{const info=await handle.stat();if(!info.isFile()||info.size>5*MiB)throw Error('Invalid attachment');return await handle.readFile();}finally{await handle.close();}},write:(file,upload)=>persistFile(dir,file,upload),remove:file=>removeFile(dir,file),download:(reply,file,missing)=>sendFile(reply,dir,file,missing)});
