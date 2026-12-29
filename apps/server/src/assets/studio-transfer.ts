import {createHash} from 'node:crypto';
import {Invalid,record} from './extract-review.js';
import {MiB} from './file-limits.js';
import {StudioError} from './studio-protocol.js';
import {denied,idOf,stale,type Conversation} from './studio-state.js';

export const turnLimit=28*MiB;
export const transferKeys=['seq','requestId','remote','revision','transfer','bytes','sha256'];
const piece=128*1024;
const idle=120_000,lifetime=600_000;
type Body=Record<string,unknown>;
type Batch={
 id:string;seq:number;remote:boolean;revision?:string;bytes:number;sha256:string;
 next:number;until:number;deadline:number;pending:boolean;buffer?:Buffer;
};
const invalid=()=>new Invalid('传输数据或版本不符，请重新选择材料。');
const occupied=()=>new StudioError(429,'材料正在传输，请稍后再试。');
const mismatch=()=>new StudioError(409,'材料分片不匹配，请核对本轮传输。');

function checkPart(b:Body,bytes:number){
 const index=b.index,data=b.data;
 if(typeof index!=='number'||!Number.isSafeInteger(index)||index<0||index*piece>=bytes)throw invalid();
 const size=Math.min(piece,bytes-index*piece);
 if(typeof data!=='string'||data.length!==4*Math.ceil(size/3))throw invalid();
 const part=Buffer.from(data,'base64');
 if(part.length!==size||part.toString('base64')!==data)throw invalid();
 return {index,part};
}

// The buffer contains one ordinary turn, never a second set of optional
// turn arguments to merge into the control request. Bound structural fanout
// before parsing: a legal turn has at most five inputs and a single target.
function decode(buffer:Buffer,b:Body,allowed:string[]){
 if(createHash('sha256').update(buffer).digest('hex')!==b.sha256)throw mismatch();
 let quoted=false,tokens=0;
 for(let i=0;i<buffer.length;i++){
  const byte=buffer[i];
  if(quoted&&byte===92){i++;continue;}
  if(byte===34)quoted=!quoted;
  if(!quoted&&(byte===91||byte===123||byte===44)&&++tokens>128)throw invalid();
 }
 let body:Body;
 try{
  const text=new TextDecoder('utf-8',{fatal:true}).decode(buffer);
  body=record(JSON.parse(text,(key,value)=>{
   if(key==='__proto__'||key==='constructor')throw invalid();
   return value;
  }));
 }catch{throw invalid();}
 const common=['csrf','account','protocol','chatId','seq','requestId','remote','revision'];
 if(common.some(k=>body[k]!==b[k]))throw mismatch();
 if(Object.keys(body).some(k=>!common.includes(k)&&!allowed.includes(k)))throw invalid();
 return body;
}

// The conversation object is itself bound to a login digest and owner.
// Reserve once per declared batch; only a checked first piece allocates.
// No socket, file, DB lock or conversation busy flag is held between pieces.
export class StudioTransfers {
 private readonly batches=new Map<Conversation,Batch>();
 private reserved=0;
 constructor(private readonly now=Date.now){}

 drop(c:Conversation,retire=true){
  const batch=this.batches.get(c);
  if(!batch)return;
  this.batches.delete(c);
  this.reserved-=batch.bytes;
  batch.buffer=undefined;
  if(retire)c.turnIds.add(batch.id);
 }
 clear(){for(const c of this.batches.keys())this.drop(c);}
 logout(session:string){
  for(const c of this.batches.keys())if(c.session===session)this.drop(c);
 }
 revoke(owner:string){
  for(const c of this.batches.keys())if(c.owner===owner)this.drop(c);
 }
 expire(){
  const now=this.now();
  for(const [c,t] of this.batches){
   if(t.until<=now||t.deadline<=now||c.expires<=now||c.seq!==t.seq||c.local&&t.remote)this.drop(c);
  }
 }
 current(c:Conversation){return this.batches.get(c);}

 // Each operation takes a short lease across its permission check. A late
 // check cannot revive a stopped/expired batch or consume a newer one.
 async receive(c:Conversation,b:Body,complete:boolean,allowed:string[],verify:(initial:boolean)=>Promise<void>){
  const id=idOf(b.requestId),{remote,revision,bytes,sha256}=b;
  if(b.transfer!==1||typeof remote!=='boolean'||(revision!==undefined&&(typeof revision!=='string'||revision.length>64))||
    typeof sha256!=='string'||!/^[0-9a-f]{64}$/.test(sha256)||typeof bytes!=='number'||!Number.isSafeInteger(bytes)||bytes<1)throw invalid();
  if(bytes>turnLimit)throw new StudioError(413,'请求过大，请分批发送。');
  if(b.seq!==c.seq||c.turnIds.has(id))throw stale();
  if(remote&&(!revision||c.local))throw denied();
  const packet=complete?undefined:checkPart(b,bytes);
  let batch=this.batches.get(c);
  const initial=!batch;
  if(!batch){
   if(!packet||packet.index!==0)throw mismatch();
   if(this.batches.size>=8||this.reserved+bytes>64*MiB||[...this.batches.keys()].some(other=>other.owner===c.owner))throw occupied();
   const now=this.now();
   batch={id,seq:c.seq,remote,revision,bytes,sha256,next:0,until:now+idle,deadline:now+lifetime,pending:false};
   this.batches.set(c,batch);this.reserved+=bytes;
  }
  if(batch.id!==id||batch.bytes!==bytes||batch.sha256!==sha256||batch.remote!==remote||batch.revision!==revision)throw mismatch();
  if(batch.pending)throw occupied();
  if(packet?packet.index>batch.next:batch.next!==Math.ceil(bytes/piece))throw mismatch();
  batch.pending=true;
  try{
   try{await verify(initial);}
   catch(error){
    if(this.current(c)===batch&&(initial||error instanceof StudioError&&[403,404,409].includes(error.status)))this.drop(c);
    throw error;
   }
   this.expire();
   if(this.current(c)!==batch||c.turnIds.has(id)||c.busy||c.run||c.projectionLimited)throw stale();
   if(packet){
    const {index,part}=packet,offset=index*piece;
    const buffer=batch.buffer??=Buffer.alloc(bytes);
    if(index<batch.next){
     if(!buffer.subarray(offset,offset+part.length).equals(part))throw mismatch();
    }else{
     part.copy(buffer,offset);batch.next++;batch.until=this.now()+idle;
    }
    return {ack:{requestId:id,next:batch.next}};
   }
   try{return {body:decode(batch.buffer!,b,allowed),batch};}
   catch(error){this.drop(c);throw error;}
  }finally{batch.pending=false;}
 }
}
