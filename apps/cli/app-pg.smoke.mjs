// Opt-in only. No exposed ports, mounted host directories or application backend.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';

const {chromium}=createRequire(import.meta.url)('playwright');
const name='iceblue-cli-smoke-'+randomUUID();
const cwd=mkdtempSync(join(tmpdir(),'iceblue-pg-'));
const docker=(args,input)=>execFileSync('docker',args,{encoding:'utf8',input,timeout:30000,stdio:['pipe','pipe','pipe']}).trim();
let container,browser;
try{
 const cli=fileURLToPath(new URL('./aidatastory.mjs',import.meta.url));
 for(const args of [['init','--template','checklist','--topic','office'],['check']])
  execFileSync(process.execPath,[cli,'app',...args,'--json'],{cwd,env:{ADS_NO_KEYCHAIN:'1'}});
 const html=readFileSync(join(cwd,'dist/index.html'),'utf8');
 container=docker(['run','--pull=never','--rm','-d','--network=none','--name',name,
  '--tmpfs','/var/lib/postgresql/data:rw','-e','POSTGRES_HOST_AUTH_METHOD=trust','postgres:16.15-alpine']);
 const sql=input=>docker(['exec','-i',container,'psql','-XAtq','-v','ON_ERROR_STOP=1','-U','postgres'],input);
 for(let i=0;i<60;i++){
  try{docker(['exec',container,'pg_isready','-h','127.0.0.1','-U','postgres']);break;}
  catch{await delay(250);}
 }
 assert.match(sql('SHOW server_version;'),/^16\./);
 sql('CREATE TABLE tasks(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,title varchar(200) NOT NULL);');
 browser=await chromium.launch({headless:true,args:['--disable-background-networking']});
 const sample='合成 '+randomUUID()+" ' <demo>";
 for(const action of ['写入','回读']){
  const context=await browser.newContext({offline:true,serviceWorkers:'block'});
  const page=await context.newPage();
  await page.exposeFunction('insertTask',title=>{
   assert.equal(title,sample);
   const hex=Buffer.from(title).toString('hex');
   sql("INSERT INTO tasks(title) VALUES(convert_from(decode('"+hex+"','hex'),'UTF8'));");
  });
  await page.exposeFunction('readTasks',()=>JSON.parse(sql("SELECT coalesce(json_agg(t),'[]') FROM (SELECT title FROM tasks ORDER BY id DESC LIMIT 20) t;")));
  await page.evaluate(()=>{
   window.IceBlue={collection(name){
    if(name!=='tasks')throw Error('unknown collection');
    return {create:({title})=>window.insertTask(title),list:async()=>({items:(await window.readTasks()).map(value=>({value}))})};
   }};
  });
  await page.setContent(html);
  assert.equal(await page.locator('input').count(),1);
  if(action==='写入')await page.locator('input').fill(sample);
  await page.getByRole('button',{name:action}).click({timeout:5000});
  await page.getByText(sample,{exact:true}).waitFor({timeout:5000});
  assert.equal(sql('SELECT count(*) FROM tasks;'),'1');
  await context.close();
 }
 console.log('PASS Chromium '+browser.version()+' / PostgreSQL 16 / one table, one synthetic row, fresh context read');
}finally{
 await browser?.close().catch(()=>{});
 rmSync(cwd,{recursive:true,force:true});
 if(container)docker(['rm','-f',container]);
}
