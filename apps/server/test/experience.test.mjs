import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isRegisteredHtml, configuration } from '../dist/assets/experience-package.js';
import { inspectBundle } from '../dist/assets/experience-validate.js';

test('experience checks use a single contract and never trust a lookalike route', async () => {
  const cli = await readFile(new URL('../../cli/aidatastory.mjs', import.meta.url), 'utf8');
  const source = await readFile(new URL('../src/assets/experience-validate.js', import.meta.url), 'utf8');
  assert.ok(cli.includes(source.slice(source.indexOf('// Shared'))));
  const base = 'https://iceblueai.com',
    path = '/APP/Author/Example/',
    html = path + 'index.html';
  const internal = (value) => isRegisteredHtml(value, new Set([base]), new Set([path, html]));
  assert.ok(internal(base + path));
  assert.ok(internal(base + html + '?preview=1'));
  for (const url of [
    'https://github.com' + path,
    'https://iceblueai.com.example.org' + path,
    base + path + 'other.html',
    base + '/APP/RexHua/SocioSync/',
    base + path + 'main.js',
  ])
    assert.equal(internal(url), false);
  assert.equal(configuration(new Set([base])), undefined);
});
test('standalone bundle validation rejects dependency gaps and undeclared types', () => {
  const file = (path, body) => ({ path, data: Buffer.from(body).toString('base64') });
  const index = file('index.html', '<main>ok</main>');
  assert.equal(inspectBundle([index]).schema, null);
  for (const bad of [
    file('app.js', 'import "./missing.js"'),
    file('schema.json', '{"sql":"example"}'),
    file('app.css', 'a {background:url(../missing.png)}'),
    file('a.sql', 'test'),
    file('../a.js', 'test'),
    file('INDEX.html', 'test'),
    file('_sdk.js', 'test'),
    { path: 'a.js', data: 'abc' },
  ])
    assert.throws(() => inspectBundle([index, bad]));
});

test('ordinary detail and edit depend only on checked access and intent', async () => {
  const { assetDestination: resolve, returnPath } = await import('../dist/assets/destination.js');
  const owner = { published: 'live', working: 'next' };
  assert.deepEqual(resolve('detail', owner), {
    scope: 'published',
    revision: 'live',
    editable: true,
    modified: true,
  });
  assert.equal(resolve('detail', { published: 'live', team: 'team' }).scope, 'published');
  assert.equal(resolve('detail', { working: 'draft' }).revision, 'draft');
  assert.equal(resolve('detail', { team: 'snapshot' }).scope, 'team');
  assert.equal(resolve('detail', { deletedReview: 'deleted' }), undefined);
  for (const intent of ['edit', 'preview', 'history', 'recovery', 'deletedReview'])
    assert.equal(resolve(intent, { published: 'live', team: 'team' }), undefined);
  assert.equal(resolve('edit', owner).revision, 'next');
  assert.equal(resolve('preview', owner).revision, 'next');
  assert.equal(resolve('history', { ...owner, history: 'old' }).revision, 'old');
  assert.equal(resolve('recovery', { ...owner, recovery: 'saved' }).editable, false);
  assert.equal(resolve('deletedReview', { deletedReview: 'removed' }).revision, 'removed');
  for (const bad of [
    '//example.org',
    '/workspace\\evil',
    '/workspace/../discover',
    '/discover#hi',
    '/discover?%0A',
    '/authors/abc',
    [],
  ])
    assert.equal(returnPath(bad), '/discover');
  assert.equal(returnPath('/discover?q=abc&revision=x&resume=1&page=2'), '/discover?q=abc&page=2');
  assert.equal(
    returnPath('/authors/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa?page=2'),
    '/authors/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa?page=2',
  );
});

test('fixed schema provisioner allows runtime CRUD without runtime DDL', async (t) => {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite('memory://');
  t.after(() => db.close());
  await db.exec(await readFile(new URL('../experience-ops/install.sql', import.meta.url), 'utf8'));
  await db.exec(
    'CREATE ROLE ice_fixture LOGIN; GRANT USAGE ON SCHEMA ice_apps TO ice_fixture; GRANT SELECT,INSERT,UPDATE ON ice_apps.registry TO ice_fixture; GRANT EXECUTE ON FUNCTION ice_apps.provision(uuid) TO ice_fixture; SET SESSION AUTHORIZATION ice_fixture;',
  );
  const id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
  await db.query("INSERT INTO ice_apps.registry(asset,path) VALUES($1,'/APP/test/app/')", [id]);
  await db.query('SELECT ice_apps.provision($1)', [id]);
  await db.query('SELECT ice_apps.provision($1)', [id]);
  const ns = 'ice_' + id.replaceAll('-', '');
  const result = await db.query(
    "SELECT has_schema_privilege(current_user,$1,'CREATE') AS ddl,has_table_privilege(current_user,$2,'INSERT') AS writable",
    [ns, ns + '.records'],
  );
  assert.deepEqual(result.rows, [{ ddl: false, writable: true }]);
});

test('storage reserves concurrent peak space and retains reads and cleanup under pressure',async t=>{
 const {reserve,transfer,part,clean,MiB,hash}=await import('../dist/assets/sandbox-storage.js');
 const {mkdtemp,rm,writeFile,readFile,readdir}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const root=await mkdtemp(join(tmpdir(),'ice-space-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 let available=3072+3*128+4;
 const space=async()=>({bavail:available,bsize:MiB});
 const claim=kind=>reserve(root,kind,128*MiB,undefined,space);
 const [a,b]=await Promise.allSettled([claim('static'),claim('data')]);
 assert.equal(a.status,'fulfilled');assert.equal(b.status,'rejected');
 a.value();
 available--;
 await writeFile(join(root,'kept'),'history');
 await assert.rejects(claim('data'));
 assert.equal(await readFile(join(root,'kept'),'utf8'),'history');
 await rm(join(root,'kept'));
 available=8192;
 (await claim('data'))();
 await assert.rejects(reserve(root,'static',1,undefined,async()=>{throw Error('unavailable')}));
 await assert.rejects(transfer(root,'one','static',{op:'begin',size:134217729}));
 const {upload}=await transfer(root,'one','static',{op:'begin',size:1});
 const req={op:'part',upload,offset:0,sha256:hash(Buffer.from('a')),data:'YQ=='};
 await assert.rejects(transfer(root,'two','static',req));
 await assert.rejects(transfer(root,'one','data',req));
 await transfer(root,'one','static',req);
 assert.equal((await part(join(root,'.incoming',upload),0,1)).toString(),'a');
 const now=Date.now;
 try{Date.now=()=>now()+1800001;await clean(root)}finally{Date.now=now}
 assert.deepEqual(await readdir(join(root,'.incoming')),[]);
});

test('unapproved or mismatched package cannot issue registry or provision SQL',async t=>{
 const {prepareBundle,verifySaved,InvalidBundle}=await import('../dist/assets/experience-package.js');
 const {mkdtemp,readdir,rm}=await import('node:fs/promises');
 const root=await mkdtemp((await import('node:os')).tmpdir()+'/ice-approval-');
 const previous=process.env.ICE_APP_APPROVED;
 t.after(async()=>{
  if(previous===undefined)delete process.env.ICE_APP_APPROVED;else process.env.ICE_APP_APPROVED=previous;
  await rm(root,{recursive:true,force:true});
 });
 const config={root,domain:'',sandbox:true,postgres:true};
 const id='00000000-0000-0000-0000-000000000001';
 const files=['index.html','schema.json'].map((path,i)=>({
  path,data:Buffer.from(i?'{"collections":{"demo":{"value":"number"}}}':'<main>test</main>').toString('base64')
 }));
 const {sha256}=inspectBundle(files);
 let queries=0;
 const db={query(){queries++;throw Error('unexpected SQL')}};
 const content={title:'test'};
 process.env.ICE_APP_APPROVED=id+':'+sha256;
 const changed=files.map(f=>f.path==='index.html'?{...f,data:Buffer.from('<main>changed</main>').toString('base64')}:f);
 await assert.rejects(prepareBundle(db,config,id,id,content,{sha256,files:changed}),InvalidBundle);
 await assert.rejects(prepareBundle(db,config,id,id,content,{sha256:inspectBundle(changed).sha256,files:changed}),InvalidBundle);
 process.env.ICE_APP_APPROVED='';
 await assert.rejects(verifySaved(db,config,id,{sha256,data:'postgres'}),/审批/);
 assert.equal(queries,0);
 assert.deepEqual(content,{title:'test'});
 assert.deepEqual(await readdir(root),[]);
});
