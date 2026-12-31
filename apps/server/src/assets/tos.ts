import {personalTos} from './direct-objects.js';
import {maxFileBytes} from './file-limits.js';
import { Readable } from 'node:stream';
import { attachmentResponse, type AttachmentStorage } from './files.js';

export async function configuredTos(env:NodeJS.ProcessEnv):Promise<AttachmentStorage|undefined>{
 const {ADS_TOS_BUCKET:bucket,ADS_TOS_REGION:region,ADS_TOS_ENDPOINT:endpoint,ADS_TOS_ACCESS_KEY:accessKeyId,ADS_TOS_SECRET_KEY:accessKeySecret,ADS_TOS_SESSION_TOKEN:stsToken}=env;
 if(![bucket,region,endpoint,accessKeyId,accessKeySecret,stsToken].some(Boolean))return;
 if(!bucket||!region||!endpoint||!accessKeyId||!accessKeySecret)throw Error('TOS attachment storage is incompletely configured.');
 if(!/^[a-z0-9][a-z0-9.-]+\.volces\.com$/.test(endpoint))throw Error('Use a Volcengine TOS endpoint hostname.');
 const {TosClient,ACLType}=await import('@volcengine/tos-sdk');
 const client=new TosClient({region,endpoint,accessKeyId,accessKeySecret,stsToken,secure:true,requestTimeout:1800000,maxRetryCount:0,connectionTimeout:3000});
 const key=(file:Parameters<AttachmentStorage['write']>[0])=>{
  if(!file.objectKey)return 'attachments/'+file.id;
  if(!/^assets\/[\w-]+\/(prompt|skill|tool|agent|ai_app)\/[\da-f-]{36}\/[\da-f-]{36}\/file\.[a-z0-9]+$/.test(file.objectKey))throw Error('Invalid attachment object key');
  return file.objectKey;
 };
 const stream:NonNullable<AttachmentStorage['stream']>=async file=>{
   const {data:{content}}=await client.getObjectV2({bucket,key:key(file),dataType:'stream'});
   if(!(content instanceof Readable))throw Error('Expected attachment stream');
   return content;
 };
 return {
  direct:env.ICE_DIRECT_MAIN_POOL==='1' && env.ICE_DIRECT_OWNER_ID
    ? personalTos(client,bucket,env.ICE_DIRECT_OWNER_ID) : undefined,
  stream,
  async read(file){
   if(!Number.isSafeInteger(file.size)||file.size<1||file.size>maxFileBytes)throw Error('Invalid attachment size');
   const content=await stream(file),bytes=Buffer.allocUnsafe(file.size);
   let size=0;
   for await(const chunk of content){
    if(size+chunk.length>file.size)throw Error('Attachment exceeds metadata size');
    bytes.set(chunk,size);size+=chunk.length;
   }
   if(size!==file.size)throw Error('Incomplete attachment');
   return bytes;
  },
  async write(file,upload,progress){
   const {bytes}=upload;
   function* chunks(){
    for(let i=0;i<bytes.length;i+=65536){
     yield bytes.subarray(i,i+65536);
     progress?.(Math.min(1,(i+65536)/bytes.length));
    }
   }
   await client.putObject({bucket,key:key(file),body:progress?Readable.from(chunks(),{objectMode:false}):bytes,
    contentLength:bytes.length,acl:ACLType.ACLPrivate,contentType:'application/octet-stream'});
  },
  async remove(file){try{await client.deleteObject({bucket,key:key(file)});}catch{process.stderr.write('An uncommitted attachment could not be cleaned up.\n');}},
  async download(reply,file,onMissing=()=>reply.code(404).send()){
   try{
    const {data:{content}}=await client.getObjectV2({bucket,key:key(file),dataType:'stream'});
    if(!(content instanceof Readable))throw Error('Expected a streaming attachment response');
    return attachmentResponse(reply,file).send(content);
   }catch(error){if((error as {statusCode?:number}).statusCode===404)return onMissing();throw error;}
  }
 };
}
