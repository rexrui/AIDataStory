import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

for(const phase of ['normal','initial','periodic','rollback-error','index-error','listen-error']){
 test('server drains before database close: '+phase,()=>{
  const program=`
   import {registerHooks} from 'node:module';
   const phase=process.argv[1];
   const modules={
    'app.js':"export async function createRollbackApp(){if(process.argv[1]==='rollback-error')throw Error('rollback failed');return {async listen(){console.log('listen');if(process.argv[1]==='listen-error')throw Error()},async close(){console.log('close')}}}",
    'db.js':"export const openDb=async()=>({close:async()=>console.log('db-end')}),businessAvailable=async()=>true",
    'tos.js':"export const configuredTos=()=>undefined",
    'duplicates.js':"export const indexMissing=()=>globalThis.runIndex()"
   };
   registerHooks({load(url,context,next){
     const source=modules[url.split('/').pop()];
     return source?{source,format:'module',shortCircuit:true}:next(url,context);
   }});
   let count=0,tick;
   globalThis.setInterval=fn=>{tick=fn;return {unref(){}}};
   globalThis.runIndex=async()=>{
    count++;
    if(phase==='index-error')throw Error();
    if(phase==='initial'||count===2)process.emit('SIGTERM');
    await new Promise(resolve=>setTimeout(resolve,5));
    console.log('done'+count);
   };
   await import('${new URL('../dist/main.js',import.meta.url).href}');
   if(phase==='periodic'){tick();tick();}
   if(phase==='normal')process.emit('SIGTERM');
  `;
  const result=spawnSync(process.execPath,['--input-type=module','-e',program,phase],{encoding:'utf8',timeout:5000,env:{PATH:process.env.PATH}});
  assert.equal(result.status,phase.endsWith('error')?1:0,result.stderr);
  const lines=result.stdout.trim().split('\n');
  assert.equal(lines.at(-1),'db-end');
  if(phase==='rollback-error')return assert.deepEqual(lines,['db-end']);
  assert.equal(lines.filter(x=>x==='close').length,1);
  assert.equal(lines.includes('listen'),!['initial','index-error'].includes(phase));
  if(phase==='periodic')assert.ok(lines.includes('done2'));
  if(phase!=='index-error')assert.ok(lines.includes('done1'));
 });
}
