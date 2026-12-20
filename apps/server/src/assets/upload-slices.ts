import {randomUUID} from 'node:crypto';
import {maxFileBytes,MiB,reserveTransfer,smallFileBytes} from './file-limits.js';

const partSize=4*MiB;
type Pending={
 key:string; ticket:string; bytes:Buffer; next:number;
 timeout:NodeJS.Timeout; release:()=>void;
};
function reject(statusCode:number):never{
 throw Object.assign(new Error('Invalid upload slice'),{statusCode});
}

// One bounded assembly per instance. Hand the reservation to the cloud writer
// only after the last byte, and never expose an incomplete file to the DB.
export function uploadSlices(){
 let active:Pending|undefined;
 function clear(){
  if(active){clearTimeout(active.timeout);active.release();active=undefined;}
 }
 function append(key:string,ticket:string,total:number,offset:number,bytes:Buffer){
  if(total>maxFileBytes)reject(413);
  if(!Number.isSafeInteger(total)||total<=smallFileBytes||!Number.isSafeInteger(offset)||
   offset<0||offset>=total||offset%partSize||bytes.length!==Math.min(total-offset,partSize))reject(400);
  if(offset===0){
   if(ticket)reject(400);
   if(active?.key===key)clear();
   const release=reserveTransfer(total);
   active={key,ticket:randomUUID(),bytes:Buffer.allocUnsafe(total),next:0,release,
    timeout:setTimeout(clear,120000).unref()};
  }else if(!active||active.key!==key||active.ticket!==ticket||active.bytes.length!==total||active.next!==offset)reject(409);
  const job=active;
  bytes.copy(job.bytes,offset);job.next+=bytes.length;
  if(job.next<total){
   job.timeout.refresh();
   return {part:job.ticket,next:job.next};
  }
  clearTimeout(job.timeout);active=undefined;
  return {bytes:job.bytes,release:job.release};
 }
 return {append,clear};
}
