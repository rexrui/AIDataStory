import { Readable } from 'node:stream';
import { attachmentResponse, type AttachmentStorage } from './files.js';

export async function configuredTos(env:NodeJS.ProcessEnv):Promise<AttachmentStorage|undefined>{
 const {ADS_TOS_BUCKET:bucket,ADS_TOS_REGION:region,ADS_TOS_ENDPOINT:endpoint,ADS_TOS_ACCESS_KEY:accessKeyId,ADS_TOS_SECRET_KEY:accessKeySecret,ADS_TOS_SESSION_TOKEN:stsToken}=env;
 if(![bucket,region,endpoint,accessKeyId,accessKeySecret,stsToken].some(Boolean))return;
 if(!bucket||!region||!endpoint||!accessKeyId||!accessKeySecret)throw Error('TOS attachment storage is incompletely configured.');
 if(!/^[a-z0-9][a-z0-9.-]+\.volces\.com$/.test(endpoint))throw Error('Use a Volcengine TOS endpoint hostname.');
 const {TosClient,ACLType}=await import('@volcengine/tos-sdk');
 const client=new TosClient({region,endpoint,accessKeyId,accessKeySecret,stsToken,secure:true,requestTimeout:10000,connectionTimeout:3000});
 const key=(file:Parameters<AttachmentStorage['write']>[0])=>{
  if(!file.objectKey)return 'attachments/'+file.id;
  if(!/^assets\/[\w-]+\/(prompt|skill|tool|agent|ai_app)\/[\da-f-]{36}\/[\da-f-]{36}\/file\.[a-z0-9]+$/.test(file.objectKey))throw Error('Invalid attachment object key');
  return file.objectKey;
 };
 return {
  async read(file){const {data:{content}}=await client.getObjectV2({bucket,key:key(file),dataType:'stream'});if(!(content instanceof Readable))throw Error('Expected attachment stream');const chunks:Buffer[]=[];let size=0;try{for await(const chunk of content){size+=chunk.length;if(size>5*1024*1024)throw Error('Attachment exceeds preview limit');chunks.push(Buffer.from(chunk));}return Buffer.concat(chunks);}finally{content.destroy();}},
  async write(file,upload){await client.putObject({bucket,key:key(file),body:upload.bytes,acl:ACLType.ACLPrivate,contentType:'application/octet-stream'});},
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
