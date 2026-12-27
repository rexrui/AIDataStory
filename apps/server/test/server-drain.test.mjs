import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';

for(const phase of ['normal','initial','periodic','index-error','listen-error']){
 test('server drains before database close: '+phase,()=>{
  const program=`
   import {registerHooks} from 'node:module';
   const phase=process.argv[1];
   const modules={
    'team-access.js':'export async function activate(){}',
    'app.js':"export const createApp=()=>({async listen(){console.log('listen');if(process.argv[1]==='listen-error')throw Error()},async close(){console.log('close')}})",
    'db.js':"export const openDb=async()=>({close:async()=>console.log('db-end')}),businessAvailable=async()=>true",
    'tos.js':"export const configuredTos=()=>undefined",
    'relationship-model.js':"export const relationshipArk=()=>undefined",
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
  assert.equal(lines.filter(x=>x==='close').length,1);
  assert.equal(lines.includes('listen'),!['initial','index-error'].includes(phase));
  if(phase==='periodic')assert.ok(lines.includes('done2'));
  if(phase!=='index-error')assert.ok(lines.includes('done1'));
 });
}

for(const path of ['direct','proxy']){
 test('SIGTERM drains Studio over '+path+' without abandoning a save',{skip:process.env.ADS_TEST_HTTP!=='1'},async t=>{
  const {spawn}=await import('node:child_process');
  const {once}=await import('node:events');
  const {fileURLToPath}=await import('node:url');
  const child=spawn(process.execPath,[fileURLToPath(new URL('./fixtures/studio-drain.mjs',import.meta.url)),path],
   {env:{PATH:process.env.PATH},timeout:60000});
  let log='';
  child.stdout.on('data',chunk=>{log+=chunk;});
  child.stderr.on('data',chunk=>{log+=chunk;});
  const [code]=await once(child,'close');
  const elapsed=Date.now()-Number(log.match(/signal (\d+)/)?.[1]);
  t.diagnostic(path+' SIGTERM to exit '+elapsed+'ms');
  assert.equal(code,0,log);
  assert.match(log,/one committed receipt/);
  assert.ok(elapsed>=0&&elapsed<20000,log);
 });
}
