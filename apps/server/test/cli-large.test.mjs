import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdtemp,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';

test('CLI pull and export: 100 MiB inclusive, no oversized or partial output',async()=>{
 const id=randomUUID(),rev=randomUUID(),file=randomUUID(),chunk=Buffer.alloc(1024*1024,65);
 let size=100*chunk.length,actual=size;
 const server=createServer((req,res)=>{
  if(req.url.endsWith('/files/'+file)){
   for(let i=0;i<actual;i+=chunk.length)res.write(chunk.subarray(0,Math.min(actual-i,chunk.length)));
   res.end();return;
  }
  res.end(JSON.stringify({asset_id:id,revision_id:rev,files:[{id:file,name:'ok.txt',size}],payload:{body:'test'}}));
 });
 const dir=await mkdtemp(join(tmpdir(),'cli-limit-'));
 try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const env={AIDATASTORY_URL:'http://127.0.0.1:'+server.address().port,ADS_NO_KEYCHAIN:'1'};
  async function run(cmd,sub,code){
   const out=join(dir,sub);
   const child=spawn(process.execPath,[fileURLToPath(new URL('../../cli/aidatastory.mjs',import.meta.url)),cmd,id,'--revision',rev,'--out',out],{env,stdio:'ignore'});
   assert.equal((await once(child,'close'))[0],code);
   if(code)await assert.rejects(stat(out),{code:'ENOENT'});
   else assert.equal((await stat(join(out,'files',file+'-ok.txt'))).size,size);
  }
  await run('pull','exact',0);
  size++;await run('export','over',5);
  size=actual=6*chunk.length;await run('export','six',0);
  actual++;await run('pull','mismatch',5);
 }finally{server.close();await rm(dir,{recursive:true,force:true});}
});
