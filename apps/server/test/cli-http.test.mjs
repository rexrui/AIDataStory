import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';

const entry=fileURLToPath(new URL('../../cli/aidatastory.mjs',import.meta.url));
const origin='http://127.0.0.1:60999';
async function setup(t){
 const db=await openDb({dataDir:'memory://'});
 const app=createApp(db,{origin});
 t.after(async()=>{await app.close();await db.close();});
 return {db,app};
}

test('agent links serve the exact published guide and single-file CLI',async t=>{
 const {app}=await setup(t);
 for(const name of ['README.md','aidatastory.mjs']){
  const res=await app.inject('/cli/'+name);
  assert.equal(res.statusCode,200);
  assert.equal(res.body,await readFile(new URL('../../cli/'+name,import.meta.url),'utf8'));
  if(name.endsWith('.md')){
   assert.match(res.headers['content-type'],/^text\/markdown/);
   assert.ok(res.body.includes(createHash('sha256').update(await readFile(entry)).digest('hex')));
   for (const name of ['asset create','asset update','--confirm','whoami','AIDATASTORY_TOKEN'])assert.ok(res.body.includes(name));
  }else assert.match(res.headers['content-disposition'],/^attachment/);
 }
 assert.equal((await app.inject('/cli/package.json')).statusCode,404);
});

test('Node CLI over real HTTP: tool login, CRUD, consent, conflict and revocation',async t=>{
 const {db,app}=await setup(t);
 const post=(url,form,cookie='')=>app.inject({method:'POST',url,
  headers:{origin,cookie,'content-type':'application/x-www-form-urlencoded'},payload:new URLSearchParams(form).toString()});
 const res=await post('/register',{nickname:'cli-test',email:'cli@example.test',password:'test-only'});
 const cookie=res.headers['set-cookie'].split(';')[0];
 const csrf=(await app.inject({url:'/settings/tokens',headers:{cookie}})).body.match(/name="csrf" value="([a-f0-9]+)"/)[1];
 const issued=await post('/settings/tokens',{csrf,action:'issue',label:'automation',manage_assets:'1',can_publish:'1',can_withdraw:'1',can_delete:'1'},cookie);
 const token=issued.body.match(/ads_[a-f0-9]{64}/)?.[0];
 assert.ok(token);
 const url=await app.listen({host:'127.0.0.1',port:0});
 const cli=(args,input='',envToken=true)=>new Promise((resolve,reject)=>{
  const proc=spawn(process.execPath,[entry,...args,'--json'],{env:{ADS_NO_KEYCHAIN:'1',AIDATASTORY_URL:url,...(envToken?{AIDATASTORY_TOKEN:token}:{})}});
  let out='',err='';
  proc.stdout.setEncoding('utf8').on('data',s=>out+=s);
  proc.stderr.setEncoding('utf8').on('data',s=>err+=s);
  proc.on('error',reject);
  proc.on('close',code=>resolve({code,out,err}));
  proc.stdin.end(input);
 });
 async function check(args,code=0,input='',envToken=true){
  const r=await cli(args,input,envToken);
  assert.ok(!(r.out+r.err).includes(token),'must never echo a token');
  assert.equal(r.code,code,args.join(' ')+': '+r.err);
  assert.equal(code?r.out:r.err,'');
  const data=JSON.parse(code?r.err:r.out);
  if(code)assert.ok(data.error.code&&data.error.message);
  return data;
 }
 for (const login of [await check(['login'],0,token,false),await check(['login'])]){
  assert.equal(login.authorized,true);
  assert.equal(login.stored,false);
 }
 const identity=await check(['whoami']);
 assert.equal(identity.nickname,'cli-test');
 assert.ok(identity.scopes.includes('manage_assets'));
 await check(['whoami','--url','https://other.invalid'],2);
 await check(['login','unexpected'],2);
 await check(['asset','create','--file',entry+'.missing'],6);
 await check(['asset','create','--file',entry],2);
 await check(['asset','create','--confirm'],2,'{"type":"skill"}');
 const {items}=await check(['topic','list']);
 assert.ok(items.some(t=>t.id==='office'));
 assert.ok(Array.isArray((await check(['tag','list'])).items));
 await check(['asset','create'],2,'[]');
 await check(['asset','create'],2,'{');
 await check(['asset','create'],3,'{}',false);
 const temp=await mkdtemp(join(tmpdir(),'ads-cli-test-'));
 t.after(()=>rm(temp,{recursive:true,force:true}));
 const fixture=join(temp,'one skill.json');
 await writeFile(fixture,JSON.stringify({type:'skill',title:'文件创建'}));
 const skill=await check(['asset','create','--file',fixture]);
 assert.equal((await check(['asset','list','--query','文件创建'])).items[0].asset_id,skill.asset_id);
 const a=await check(['asset','create'],0,JSON.stringify({title:'写作',type:'prompt',topic:'office',summary:'提纲',body:'请生成一份提纲',tags:['写作']}));
 assert.equal(a.status,'draft');
 const id=a.asset_id;
 assert.equal((await check(['asset','list','--status','draft','--type','prompt','--limit','5'])).items[0].asset_id,id);
 const version=v=>['--version',String(v.version)];
 const update=['asset','update',id,...version(a)];
 await check(['asset','update',id],2,'{"title":"新标题"}');
 const b=await check([...update,'--file','-'],0,'{"title":"新标题","status":"private"}');
 assert.equal(b.status,'private');
 assert.equal((await check(['asset','get',id])).body,'请生成一份提纲');
 assert.equal((await check(update,7,'{"title":"旧版"}')).error.code,'CONFLICT');
 const action=(verb,record)=>['asset',verb,id,...version(record)];
 for(const verb of ['publish','withdraw','delete'])await check(action(verb,b),2);
 const published=await check([...action('publish',b),'--confirm']);
 assert.equal(published.status,'public');
 assert.equal((await check(['show',id],0,'',false)).title,'新标题');
 const draft=await check([...action('withdraw',published),'--confirm']);
 assert.equal(draft.status,'draft');
 await check(['show',id],4,'',false);
 assert.equal((await check([...action('delete',draft),'--confirm'])).status,'deleted');
 await check(['asset','get',id],4);
 assert.equal((await db.query('SELECT deleted_at IS NOT NULL AS deleted FROM assets WHERE id=$1',[id])).rows[0].deleted,true);
 assert.deepEqual(await check(['logout']),{local_credential_removed:false,environment_token:true});
 assert.equal((await check(['whoami'])).user_id,identity.user_id);
 await post('/settings/tokens',{action:'revoke',csrf,id:(await db.query('SELECT id FROM machine_tokens')).rows[0].id},cookie);
 await check(['whoami'],3);
});
