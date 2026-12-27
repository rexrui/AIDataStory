import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {identityStore} from '../dist/identity/store.js';
import {sessionToken,csrfFor,digest} from '../dist/identity/security.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {register} from '../dist/assets/source-import.js';

const origin='http://127.0.0.1:60957';
const local={kind:'local',filename:'SKILL.md',license:'own',text:'准备清单，校对步骤。',title:'本地核对'};
async function setup(t){
 const db=await openDb({dataDir:'memory://'});
 const app=createApp(db,{origin}),identity=identityStore(db);
 // The module can also run independently of the shared workspace shell.
 if(!app.hasRoute({method:'GET',url:'/workspace/import'})){
  register(app,db,async req=>{
   const token=sessionToken(req.headers.cookie);
   return {token,csrf:csrfFor(token),actor:await identity.actor(token)};
  });
 }
 t.after(async()=>{await app.close();await db.close();});
 async function user(name){
  const token=await identity.register(name+'@example.test',name,'test-only',name);
  const {id}=await identity.actor(token),csrf=csrfFor(token),cookie='ads_session='+token;
  const post=async(path,input,status=200)=>{
   const result=await app.inject({url:'/workspace/import/'+path,method:'POST',headers:{origin,cookie},payload:{csrf,...input}});
   assert.equal(result.statusCode,status,path+': '+result.body.slice(0,180));
   return result.json();
  };
  const asset=(title,body,publish=false)=>assetStore(db).create(id,'skill',contentFrom('skill',{title,body,topic:'office'}),'private',publish);
  return {id,post,asset,cookie,csrf,token};
 }
 return {db,app,a:await user('AuthorOne'),b:await user('AuthorTwo')};
}
const save=(input,{review})=>({...input,review,confirm:true,rights:true});

test('source previews are read only, bound to the author and exact text, retries never overwrite edits',async t=>{
 const {app,db,a,b}=await setup(t);
 const stats=async()=> (await db.query('SELECT (SELECT count(*)::int FROM assets) assets,(SELECT count(*)::int FROM document_drafts) drafts')).rows[0];
 const page=await app.inject({url:'/workspace/import',headers:{cookie:a.cookie}});
 assert.equal(page.statusCode,302);
 assert.equal(page.headers.location,'/workspace?assistant=1');
 assert.doesNotMatch(page.body,/data-source/);
 assert.equal((await app.inject('/workspace/import')).statusCode,302);
 const other=await b.asset('本地核对','绝密材料');
 const before=await stats();
 await a.post('preview',{...local,csrf:'bad'},403);
 await a.post('preview',{...local,publish:true},400);
 await a.post('preview',{...local,text:'%PDF-1.7'},400);
 await a.post('preview',{...local,text:'---\nlicense: restricted\n---\n仅供阅读'},400);
 await a.post('preview',{...local,text:'SPDX-License-Identifier: MIT\n独立文件'},400);
 await a.post('preview',{...local,filename:'../SKILL.md'},400);
 await a.post('preview',{...local,text:'a'.repeat(40001)},400);
 await a.post('preview',{...local,text:'ads_'+'b'.repeat(64)},400);
 const preview=await a.post('preview',local);
 assert.equal(preview.change,'new');
 assert.equal(preview.body,local.text);
 assert.doesNotMatch(JSON.stringify(preview),new RegExp(other+'|绝密材料'));
 const input=save(local,preview);
 await a.post('save',{...input,confirm:false},400);
 await a.post('save',{...input,rights:false},400);
 await a.post('save',{...input,text:'改动'},409);
 await b.post('save',input,409);
 assert.deepEqual(await stats(),before);
 const saved=await Promise.all([a.post('save',input),a.post('save',input)]);
 const id=saved[0].asset_id;
 assert.deepEqual(saved.map(x=>x.reused).sort(),[false,true]);
 assert.equal(saved[1].asset_id,id);
 const store=assetStore(db),[draft]=await store.owned(a.id,id);
 assert.equal(draft.working_status,'draft');
 assert.equal(draft.published_revision_id,null);
 assert.deepEqual(draft.content.refs,[]);
 assert.equal((await app.inject('/api/v1/assets/'+id)).statusCode,404);
 const next={...local,text:'新版材料'};
 const v2=await a.post('preview',next);
 assert.equal(v2.change,'new_version');
 assert.equal(v2.previous.body,local.text);
 await store.update(a.id,id,1,{...draft.content,body:'保留手改'},'draft',false);
 await a.post('save',save(next,v2),409);
 assert.equal((await a.post('save',input)).asset_id,id);
 const refreshed=await a.post('preview',next);
 assert.equal(refreshed.previous.body,'保留手改');
 assert.notEqual((await a.post('save',save(next,refreshed))).asset_id,id);
 assert.equal((await store.owned(a.id,id))[0].content.body,'保留手改');
 const second={...local,title:'本地复盘'};
 assert.notEqual((await a.post('save',save(second,await a.post('preview',second)))).asset_id,id);
 const unknown={...local,text:'不可复制正文',license:'other',note:'我的摘记'};
 const view=await a.post('preview',unknown);
 assert.equal(view.mode,'note');
 assert.doesNotMatch(JSON.stringify(view),/不可复制正文/);
 const note=(await a.post('save',save(unknown,view))).asset_id;
 const [record]=await store.owned(a.id,note);
 assert.equal(record.content.body,unknown.note);
 assert.doesNotMatch(JSON.stringify(record),/不可复制正文|SKILL\.md/);
});

test('fixed GitHub commit walks only the selected trees and file, unlicensed source is link-only',async t=>{
 const {db,a}=await setup(t);
 const ids=['a','b','c','d','e'].map(s=>s.repeat(40));
 const [commit,root,skills,example,file]=ids;
 const input={kind:'github',repo:'demo/example',commit,directory:'skills/example',filename:'SKILL.md',note:'自写笔记'};
 let mode='100644',text='---\nlicense: MIT\n---\n# 核对\n<script>throw Error()</script>';
 const requests=[];
 t.mock.method(globalThis,'fetch',async(url,init)=>{
  requests.push({url,init});
  const tree=(sha,path,child,directory=true)=>({sha,truncated:false,tree:[
   {path,type:directory?'tree':'blob',mode:directory?'040000':mode,sha:child},
   {path:'setup.sh',type:'blob',mode:'100755',sha:'f'.repeat(40)}
  ]});
  const objects={
   ['commits/'+commit]:{sha:commit,tree:{sha:root}},
   ['trees/'+root]:tree(root,'skills',skills),
   ['trees/'+skills]:tree(skills,'example',example),
   ['trees/'+example]:tree(example,'SKILL.md',file,false),
   ['blobs/'+file]:{sha:file,encoding:'base64',content:Buffer.from(text).toString('base64'),size:Buffer.byteLength(text)}
  };
  return Response.json(objects[url.split('/git/')[1]]);
 });
 for(const bad of [{commit:'main'},{directory:'/'},{repo:'https://other.test/repo'},{directory:'skills/..'},{directory:'%2e%2e'},{filename:'setup.sh'},{license:'MIT'}]){
  await a.post('preview',{...input,...bad},400);
 }
 assert.equal(requests.length,0);
 for(mode of ['120000','100755','160000'])await a.post('preview',input,422);
 mode='100644';
 const preview=await a.post('preview',input);
 assert.equal(preview.license,'MIT');
 assert.equal(preview.body,text);
 assert.equal(preview.source,'https://github.com/demo/example/blob/'+commit+'/skills/example/SKILL.md');
 assert.equal((await db.query('SELECT id FROM assets')).rows.length,0);
 const imported=await a.post('save',save(input,preview));
 const [asset]=await assetStore(db).owned(a.id,imported.asset_id);
 assert.equal(asset.content.body,text);
 assert.equal(asset.content.bodyHtml,undefined);
 text='# 无许可\n不可导入正文\n示例 license: MIT';
 const unknown=await a.post('preview',input);
 assert.equal(unknown.mode,'note');
 assert.doesNotMatch(JSON.stringify(unknown),/不可导入正文/);
 await a.post('preview',{...input,note:text},400);
 const saved=await a.post('save',save(input,unknown));
 const [note]=await assetStore(db).owned(a.id,saved.asset_id);
 assert.equal(note.content.source,preview.source);
 assert.equal(note.content.body,input.note);
 for(const {url,init} of requests){
  assert.ok(url.startsWith('https://api.github.com/repos/demo/example/git/'));
  assert.equal(init.redirect,'error');
  assert.equal(init.credentials,'omit');
  assert.equal(init.method,'GET');
  assert.equal(init.headers.authorization,undefined);
  assert.ok(!url.includes('f'.repeat(40)));
 }
});

test('directional suggestions require explicit evidence, visible endpoints and current revisions',async t=>{
 const {db,a,b}=await setup(t);
 const calls=await b.asset('统计工具 | Statistics','公开',true);
 const hidden=await b.asset('内部清单','不能访问');
 const alt=await a.asset('旧流程','说明');
 const dep=await a.asset('准备清单','说明');
 await b.asset('仅相似','同样关键词',true);
 await a.asset('重名','甲');await b.asset('重名','乙',true);
 const asset=await a.asset('复核流程','依赖 准备清单。调用 统计工具。替代《旧流程》。\n不依赖 仅相似。\n调用 内部清单。\n依赖 重名。\n~~~\n调用 仅相似\n~~~');
 const view=await a.post('relations',{asset});
 assert.deepEqual(view.suggested.map(x=>x.kind).sort(),['alternative','calls','depends']);
 assert.deepEqual(view.suggested.map(x=>x.target).sort(),[alt,calls,dep].sort());
 assert.ok(view.suggested.every(x=>x.direction==='out'&&x.evidence&&x.status==='suggested'));
 assert.doesNotMatch(JSON.stringify(view),new RegExp(hidden+'|内部清单|仅相似|重名'));
 assert.deepEqual((await db.query('SELECT * FROM asset_links')).rows,[]);
 await b.post('relations',{asset},404);
 const item=view.suggested.find(x=>x.kind==='calls');
 const proof={asset,target:calls,kind:'calls',revision:item.revision,targetRevision:item.targetRevision,confirm:true};
 await a.post('confirm',{...proof,shared:true},400);
 await a.post('confirm',{...proof,confirm:false},400);
 await a.post('confirm',{...proof,kind:'depends'},409);
 await a.post('confirm',{...proof,targetRevision:randomUUID()},409);
 await b.post('confirm',proof,404);
 const result=await a.post('confirm',proof);
 assert.equal(result.confirmed[0].target,calls);
 assert.equal(result.confirmed[0].shared,false);
 await a.post('confirm',proof);
 assert.deepEqual((await db.query('SELECT owner_id,src,dst,kind,shared FROM asset_links')).rows,
  [{owner_id:a.id,src:'a:'+asset,dst:'a:'+calls,kind:'calls',shared:false}]);
 await db.query('UPDATE assets SET published_revision_id=NULL WHERE id=$1',[calls]);
 await a.post('confirm',proof,409);
 assert.doesNotMatch(JSON.stringify(await a.post('relations',{asset})),new RegExp(calls+'|统计工具'));
});

test('single-file CLI checks manage_assets, saves only reviewed input and separates suggestions from historical stats',async t=>{
 const {db,app,a,b}=await setup(t);
 const url=await app.listen({host:'127.0.0.1',port:0});
 const dir=await mkdtemp(join(tmpdir(),'source-cli-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 const file=join(dir,'SKILL.md');
 const text='调用 统计工具。\n\n~~~\nnode setup.js\n~~~';
 await writeFile(file,text);
 const peer=await b.asset('统计工具','说明',true);
 const entry=fileURLToPath(new URL('../../cli/aidatastory.mjs',import.meta.url));
 async function issue(owner,manage){
  const token='ads_'+randomUUID().replaceAll('-','')+randomUUID().replaceAll('-','');
  await db.query(`INSERT INTO machine_tokens(id,user_id,token_hash,label,expires_at,manage_assets,private_read)
   VALUES($1,$2,$3,'fixture',now()+interval '1 hour',$4,true)`,[randomUUID(),owner,digest(token),manage]);
  return token;
 }
 const full=await issue(a.id,true),other=await issue(b.id,true),read=await issue(a.id,false);
 async function cli(args,code=0,token=full,json=true){
  const proc=spawn(process.execPath,[entry,...args,...json?['--json']:[]],{env:{ADS_NO_KEYCHAIN:'1',AIDATASTORY_URL:url,AIDATASTORY_TOKEN:token}});
  let out='',err='';
  proc.stdout.setEncoding('utf8').on('data',s=>out+=s);
  proc.stderr.setEncoding('utf8').on('data',s=>err+=s);
  proc.stdin.end();
  const exit=await new Promise((resolve,reject)=>proc.on('close',resolve).on('error',reject));
  assert.ok(!out.includes(token)&&!err.includes(token));
  assert.equal(exit,code,err);
  assert.equal(code?out:err,'');
  return JSON.parse(code?err:out);
 }
 const args=['--file',file,'--license','own'];
 const preview=['source','preview',...args,'--online'];
 await cli(preview,3,read);
 const result=await cli(preview);
 assert.equal(result.body,text);
 const command=['source','import',...args,'--review',result.review,'--confirm'];
 await cli(command,7,other);
 await cli(command,3,read);
 await writeFile(file,'修改');
 await cli(command,7);
 await writeFile(file,text);
 const saved=await cli(command),id=saved.asset_id;
 assert.equal(saved.status,'draft');
 assert.equal((await cli(command)).asset_id,id);
 const detail=await cli(['asset','get',id]);
 assert.equal(detail.body,text);
 assert.equal(detail.status,'draft');
 await cli(['show',id,'--mine'],4);
 await cli(['asset','relations',id],4,other);
 await cli(['asset','relations',id],3,read);
 const {suggested,confirmed}=await cli(['asset','relations',id]);
 assert.equal(confirmed.length,0);
 assert.equal(suggested[0].target,peer);
 const {target,kind,revision,targetRevision}=suggested[0];
 await a.post('confirm',{asset:id,target,kind,revision,targetRevision,confirm:true});
 const after=await cli(['asset','relations',id]);
 assert.equal(after.suggested.length,0);
 assert.equal(after.confirmed[0].status,'confirmed');
 assert.equal((await cli(['show',peer,'--relations'])).relations.total,0);
 await db.query('INSERT INTO asset_usage(asset_id,user_id,reused_at,rating) VALUES($1,$2,now(),4)',[peer,a.id]);
 const shown=await cli(['show',peer],0,full,false);
 assert.deepEqual(Object.keys(shown.stats),['views','downloads']);
 const history=(await cli(['show',peer])).stats;
 assert.equal(history.reuses,1);
 assert.equal(history.rating_average,4);
 await db.query('UPDATE machine_tokens SET revoked_at=now() WHERE token_hash=$1',[digest(full)]);
 await cli(command,3);
});

test('chat accepts GitHub links, pins branches, rejects foreign hosts and preserves relationship view',async t=>{
 const {app,a}=await setup(t);
 const sha='d'.repeat(40);
 const old=global.fetch;
 let reads=0;
 t.after(()=>{global.fetch=old;});
 global.fetch=async(url,options)=>{
  reads++;assert.equal(url,'https://api.github.com/repos/sample/lib/commits/main');
  assert.equal(options.redirect,'error');
  return new Response(sha+'\n');
 };
 const resolve=link=>a.post('resolve',{link});
 assert.deepEqual(await resolve('https://github.com/sample/lib/tree/main/tools/x'),
  {kind:'github',repo:'sample/lib',commit:sha,directory:'tools/x',filename:'SKILL.md'});
 assert.equal((await resolve('https://github.com/sample/lib/blob/'+sha+'/README.md')).directory,'');
 for(const link of ['https://example.com/sample/lib','https://github.com/sample/lib/blob/main/../SKILL.md','https://github.com/sample/lib/blob/main/a.js'])
  await a.post('resolve',{link},400);
 assert.equal(reads,1);
 const page=await app.inject({url:'/workspace/import?asset='+randomUUID(),headers:{cookie:a.cookie}});
 assert.match(page.body,/data-links/);assert.doesNotMatch(page.body,/data-source /);
});
