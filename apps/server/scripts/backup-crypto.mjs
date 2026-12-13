import { createCipheriv,createDecipheriv,randomBytes } from 'node:crypto';
import { createReadStream,createWriteStream } from 'node:fs';
import { link,mkdtemp,open,rm,stat } from 'node:fs/promises';
import { dirname,join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const magic=Buffer.from('ADSBAK1\n'),headerLength=magic.length+12,tagLength=16;
function validated(key){if(!Buffer.isBuffer(key)||key.length!==32)throw Error('Expected a 32-byte backup key.');return key;}
export async function encryptBackup(readable,out,key){
 const temp=await mkdtemp(join(dirname(out),'.ads-backup-')),file=join(temp,'archive');
 try{
  const iv=randomBytes(12),header=Buffer.concat([magic,iv]),cipher=createCipheriv('aes-256-gcm',validated(key),iv);
  cipher.setAAD(header);
  await pipeline(readable,async function*(source){
   yield header;
   for await(const chunk of source)yield cipher.update(chunk);
   yield cipher.final();
   yield cipher.getAuthTag();
  },createWriteStream(file,{flags:'wx',mode:0o600}));
  await link(file,out);
 }finally{await rm(temp,{recursive:true,force:true});}
}
export async function decryptBackup(input,out,key){
 const length=(await stat(input)).size;
 if(length<=headerLength+tagLength)throw Error('Invalid archive length.');
 const descriptor=await open(input,'r');
 const header=Buffer.alloc(headerLength),tag=Buffer.alloc(tagLength);
 try{await descriptor.read(header,0,headerLength,0);await descriptor.read(tag,0,tagLength,length-tagLength);}finally{await descriptor.close();}
 if(!header.subarray(0,magic.length).equals(magic))throw Error('Invalid archive header.');
 const cipher=createDecipheriv('aes-256-gcm',validated(key),header.subarray(magic.length));cipher.setAAD(header);cipher.setAuthTag(tag);
 const temp=await mkdtemp(join(dirname(out),'.ads-restore-')),file=join(temp,'archive');
 try{await pipeline(createReadStream(input,{start:headerLength,end:length-tagLength-1}),cipher,createWriteStream(file,{flags:'wx',mode:0o600}));await link(file,out);}
 finally{await rm(temp,{recursive:true,force:true});}
}
