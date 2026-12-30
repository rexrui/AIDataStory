#!/usr/bin/env node
/**
 * IB-03 read-only CLI regression with a synthetic, loopback-only fixture.
 *
 * This file owns the CLI-facing contract: help, argument/exit codes, search,
 * show, export, scope=mine filtering and 404 mapping. The fixture speaks the
 * read-only contract in contracts/assets-api.v1.openapi.yaml with fake UUIDs
 * and bytes; it never touches the real server, database or external data.
 *
 * Full-stack CLI behaviour against the real Fastify/PGlite server (publish
 * flow, stale revision, re-export, attachment revocation) stays covered by
 * apps/server/test/mvp.test.mjs — do not duplicate it here.
 *
 * Run from the repository root with Node.js 24:
 *   node --test apps/cli/cli.test.mjs
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, symlinkSync, writeFileSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const cliPath = fileURLToPath(new URL('./aidatastory.mjs', import.meta.url));
const TOKEN = `ads_${'a'.repeat(64)}`;
const OWNER = 'owner-a';
const OTHER_OWNER = 'owner-b';

const PUB_ID = '11111111-1111-4111-8111-111111111111';
const PUB_REV = '22222222-2222-4222-8222-222222222222';
const MINE_ID = '33333333-3333-4333-8333-333333333333';
const MINE_REV = '44444444-4444-4444-8444-444444444444';
const DRAFT_ID = '55555555-5555-4555-8555-555555555555';
const DRAFT_REV = '99999999-9999-4999-8999-999999999999';
const OTHER_ID = '66666666-6666-4666-8666-666666666666';
const OTHER_REV = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const HIDDEN_REV = '77777777-7777-4777-8777-777777777777';
const FILE_ID = '88888888-8888-4888-8888-888888888888';
let delivery='normal';
const FILE_BYTES = Buffer.from('synthetic attachment bytes\n', 'utf8');

function manifest({ id, rev, title, owner, visibility, state }) {
  return {
    schema_version: 1,
    asset_id: id,
    revision_id: rev,
    type: 'prompt',
    title,
    summary: `合成摘要：${title}`,
    topic: 'knowledge',
    tags: ['synthetic', 'ib03'],
    source: '原创',
    license: 'CC0',
    compatibility: 'Node.js 24',
    updated_at: '2026-12-25T00:00:00.000Z',
    payload: { body: `合成正文：${title}` },
    files: [{ id: FILE_ID, name: 'guide.txt', size: FILE_BYTES.length }],
    links: [],
    // Fixture-only visibility fields used by the fake server; stripped from
    // the manifest wire body below to stay aligned with the v1 schema.
    owner,
    visibility,
    state,
  };
}

const ASSETS = [
  manifest({ id: PUB_ID, rev: PUB_REV, title: '合成公开资产', owner: OWNER, visibility: 'public', state: 'published' }),
  manifest({ id: MINE_ID, rev: MINE_REV, title: '合成我的私有工作稿', owner: OWNER, visibility: 'private', state: 'published' }),
  manifest({ id: DRAFT_ID, rev: DRAFT_REV, title: '合成我的草稿', owner: OWNER, visibility: 'private', state: 'draft' }),
  manifest({ id: OTHER_ID, rev: OTHER_REV, title: '合成他人私有工作稿', owner: OTHER_OWNER, visibility: 'private', state: 'published' }),
];

const requests = [];

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

function error(res, status, code, message) {
  json(res, status, { error: { code, message }, request_id: `synthetic-${requests.length}` });
}

function bearerUser(req) {
  return req.headers.authorization === `Bearer ${TOKEN}` ? OWNER : null;
}

function canRead(asset, scope, user) {
  if (scope === 'mine') {
    return Boolean(user) && asset.owner === user && asset.visibility === 'private' && asset.state !== 'draft';
  }
  return asset.visibility === 'public';
}

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const query = Object.fromEntries(url.searchParams);
  requests.push({ method: req.method, pathname: url.pathname, query, authorization: req.headers.authorization ?? null });

  const listMatch = url.pathname === '/api/v1/assets';
  const detailMatch = url.pathname.match(/^\/api\/v1\/assets\/([a-f0-9-]+)$/);
  const revisionMatch = url.pathname.match(/^\/api\/v1\/assets\/([a-f0-9-]+)\/revisions\/([a-f0-9-]+)$/);
  const fileMatch = url.pathname.match(/^\/api\/v1\/assets\/([a-f0-9-]+)\/revisions\/([a-f0-9-]+)\/files\/([a-f0-9-]+)$/);

  if (listMatch && req.method === 'GET') {
    const scope = query.scope === 'mine' ? 'mine' : 'public';
    const user = bearerUser(req);
    if (scope === 'mine' && !user) return error(res, 401, 'INVALID_CREDENTIAL', '需要授权。');
    let items = ASSETS.filter(asset => canRead(asset, scope, user));
    if (query.q) items = items.filter(asset => asset.title.includes(query.q));
    return json(res, 200, {
      items: items.map(asset => ({ asset_id: asset.asset_id, title: asset.title, type: asset.type, revision_id: asset.revision_id })),
      total: items.length,
      next_cursor: null,
    });
  }

  if (detailMatch && req.method === 'GET') {
    const [, id] = detailMatch;
    const asset = ASSETS.find(item => item.asset_id === id);
    const scope = query.scope === 'mine' ? 'mine' : 'public';
    const user = bearerUser(req);
    if (scope === 'mine' && !user) return error(res, 401, 'INVALID_CREDENTIAL', '需要授权。');
    if (!asset || !canRead(asset, scope, user)) return error(res, 404, 'ASSET_NOT_FOUND', '资产不存在或不可见。');
    const { owner, visibility, state, ...wire } = asset;
    return json(res, 200, wire);
  }

  if ((revisionMatch || fileMatch) && req.method === 'GET') {
    const match = fileMatch ?? revisionMatch;
    const [, id, rev, fileId] = match;
    const asset = ASSETS.find(item => item.asset_id === id);
    const scope = query.scope === 'mine' ? 'mine' : 'public';
    const user = bearerUser(req);
    if (scope === 'mine' && !user) return error(res, 401, 'INVALID_CREDENTIAL', '需要授权。');
    // Only the current visible revision is served; HIDDEN_REV simulates a
    // withdrawn/outdated revision that the contract says must 404.
    if (!asset || !canRead(asset, scope, user) || rev !== asset.revision_id) {
      return error(res, 404, 'ASSET_NOT_FOUND', '修订不存在或不可见。');
    }
    if (fileMatch) {
      if (fileId !== FILE_ID) return error(res, 404, 'ASSET_NOT_FOUND', '附件不存在。');
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': FILE_BYTES.length });
      if(delivery==='slow'){
        res.write(FILE_BYTES.subarray(0,5));
        setTimeout(()=>res.write(FILE_BYTES.subarray(5,10)),600);
        setTimeout(()=>res.end(FILE_BYTES.subarray(10)),1200);
        return;
      }
      if(delivery==='stall'){res.write(FILE_BYTES.subarray(0,2));return;}
      if(delivery==='interrupt'){res.write(FILE_BYTES.subarray(0,2));setTimeout(()=>res.destroy(),30);return;}
      return res.end(FILE_BYTES);
    }
    const { owner, visibility, state, ...wire } = asset;
    return json(res, 200, wire);
  }

  return error(res, 404, 'ASSET_NOT_FOUND', '未知路由。');
});

let baseUrl;

before(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise(resolve => server.close(resolve));
});

// Async spawn (not spawnSync) so this process's loop remains free to serve the
// in-process fixture while the CLI waits for HTTP responses.
function runCli(args, { token = TOKEN,envUrl,flag=true,idle,home } = {}) {
  // Clean environment on purpose: no developer AIDATASTORY_URL/TOKEN leakage,
  // and ADS_NO_KEYCHAIN keeps macOS Keychain/Secret Service out of the test.
  const env = { PATH: process.env.PATH, ADS_NO_KEYCHAIN: '1' };
  if(home)env.HOME=home;
  if(envUrl)env.AIDATASTORY_URL=envUrl;
  if(idle)env.AIDATASTORY_DOWNLOAD_IDLE_MS=idle;
  if (token) env.AIDATASTORY_TOKEN = token;
  if (process.env.SystemRoot) env.SystemRoot = process.env.SystemRoot;
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, [cliPath, ...args, ...(flag?['--url',baseUrl]:[])], { env });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error(`CLI timed out: ${args.join(' ')}`));
    }, 20_000);
    proc.stdout.on('data', chunk => { stdout += chunk; });
    proc.stderr.on('data', chunk => { stderr += chunk; });
    proc.on('error', error => { clearTimeout(timer); reject(error); });
    proc.on('close', status => { clearTimeout(timer); resolve({ status, stdout, stderr }); });
    proc.stdin.end();
  });
}

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ads-cli-ib03-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('help exits 0 and lists the read-only command surface', async () => {
  const result = await runCli(['--help'], { token: null });
  assert.equal(result.status, 0, result.stderr);
  for (const command of ['search [关键词]', 'show ID', 'pull|export ID', 'login', 'logout', 'asset list', 'asset create']) {
    assert.ok(result.stdout.includes(command), `help should list ${command}\n${result.stdout}`);
  }
});

test('usage errors exit 2: missing command, unknown flag, malformed UUID', async () => {
  for (const args of [[], ['--no-such-flag'], ['show', 'not-a-uuid']]) {
    const result = await runCli([...args, '--json']);
    assert.equal(result.status, 2, `expected exit 2 for ${JSON.stringify(args)}, got ${result.status}: ${result.stderr}`);
    assert.equal(JSON.parse(result.stderr).error.code, 'INVALID_ARGUMENT');
  }
});

test('search without scope is anonymous/public and sends no scope parameter', async () => {
  const result = await runCli(['search', '合成', '--json'], { token: null });
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.deepEqual(body.items.map(item => item.asset_id), [PUB_ID]);
  const last = requests.at(-1);
  assert.equal(last.pathname, '/api/v1/assets');
  assert.equal(last.query.q, '合成');
  assert.equal(last.query.scope, undefined);
  assert.equal(last.authorization, null);
});

test('search --mine is authorized and returns only own private non-draft assets', async () => {
  const result = await runCli(['search', '--mine', '--json']);
  assert.equal(result.status, 0, result.stderr);
  const body = JSON.parse(result.stdout);
  assert.deepEqual(body.items.map(item => item.asset_id), [MINE_ID]);
  assert.ok(!body.items.some(item => [DRAFT_ID, OTHER_ID, PUB_ID].includes(item.asset_id)), 'draft, other-owner and public rows must not leak into --mine');
  const last = requests.at(-1);
  assert.equal(last.query.scope, 'mine');
  assert.equal(last.authorization, `Bearer ${TOKEN}`);

  const before = requests.length;
  const anonymous = await runCli(['search', '--mine', '--json'], { token: null });
  assert.equal(anonymous.status, 3, anonymous.stderr);
  assert.equal(JSON.parse(anonymous.stderr).error.code, 'INVALID_CREDENTIAL');
  assert.equal(requests.length, before, 'missing credentials must fail before HTTP');

  const rejected = await runCli(['search', '--mine', '--json'], { token: `ads_${'b'.repeat(64)}` });
  assert.equal(rejected.status, 3, rejected.stderr);
  assert.equal(JSON.parse(rejected.stderr).error.code, 'INVALID_CREDENTIAL');
  assert.equal(JSON.parse(rejected.stderr).request_id, `synthetic-${before + 1}`);
});

test('show prints the public asset detail as JSON', async () => {
  const result = await runCli(['show', PUB_ID, '--json'], { token: null });
  assert.equal(result.status, 0, result.stderr);
  const doc = JSON.parse(result.stdout);
  assert.equal(doc.asset_id, PUB_ID);
  assert.equal(doc.revision_id, PUB_REV);
  assert.equal(doc.title, '合成公开资产');
  assert.equal(doc.visibility, undefined, 'fixture must strip internal visibility fields from the manifest wire body');
});

test('export writes manifest, body and attachment into a fresh directory', async t => {
  const dir = tempDir(t);
  const out = join(dir, 'exported');
  const result = await runCli(['export', PUB_ID, '--out', out, '--json'], { token: null });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { asset_id: PUB_ID, revision_id: PUB_REV, directory: out });

  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
  assert.equal(manifest.asset_id, PUB_ID);
  assert.equal(manifest.revision_id, PUB_REV);
  assert.equal(readFileSync(join(out, 'content.txt'), 'utf8'), ASSETS[0].payload.body);

  const files = readdirSync(join(out, 'files'));
  assert.equal(files.length, 1);
  assert.match(files[0], new RegExp(`^${FILE_ID}-guide\\.txt$`));
  assert.ok(readFileSync(join(out, 'files', files[0])).equals(FILE_BYTES));
  assert.deepEqual(readdirSync(dir), ['exported'], 'no staging directory may remain next to the export');
});

test('unknown asset and invisible revision return HTTP 404 and exit code 4', async t => {
  const missing = await runCli(['show', '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f', '--json'], { token: null });
  assert.equal(missing.status, 4, missing.stderr);
  assert.equal(JSON.parse(missing.stderr).error.code, 'ASSET_NOT_FOUND');

  const dir = tempDir(t);
  const out = join(dir, 'invisible-revision');
  const hidden = await runCli(['export', PUB_ID, '--revision', HIDDEN_REV, '--out', out, '--json'], { token: null });
  assert.equal(hidden.status, 4, hidden.stderr);
  assert.equal(JSON.parse(hidden.stderr).error.code, 'ASSET_NOT_FOUND');
  assert.equal(existsSync(out), false, 'failed export must not create the destination');
  assert.deepEqual(readdirSync(dir), [], 'failed export must clean its staging directory');
});

test('service selection uses CLI option then environment then local server default',async()=>{
 const help=await runCli(['--help']);
 assert.match(help.stdout,/127\.0\.0\.1:60937/);
 assert.equal((await runCli(['search'],{token:null,envUrl:'http://127.0.0.1:1'})).status,0);
 assert.equal((await runCli(['search'],{token:null,envUrl:baseUrl,flag:false})).status,0);
 assert.equal((await runCli(['search'],{envUrl:'https://example.invalid'})).status,2);
 const down=await runCli(['search'],{token:null,envUrl:'http://127.0.0.1:1',flag:false});
 assert.equal(down.status,5);
 assert.match(down.stderr,/AIDATASTORY_URL/);
});
test('slow progress renews download deadline; stalled or interrupted exports leave no files',async t=>{
 const dir=tempDir(t);
 t.after(()=>{delivery='normal';});
 for(const mode of ['slow','stall','interrupt']){
   delivery=mode;
   const out=join(dir,mode);
   const r=await runCli([mode==='slow'?'pull':'export',PUB_ID,'--out',out],{idle:'1000'});
   if(mode==='slow'){
     assert.equal(r.status,0,r.stderr);
     assert.deepEqual(readFileSync(join(out,'files',FILE_ID+'-guide.txt')),FILE_BYTES);
   }else{
     assert.equal(r.status,5);
     assert.match(r.stderr,/重试/);
     assert.deepEqual(readdirSync(dir),['slow']);
   }
 }
});

test('local segment list is offline, keeps original page numbers and emits no excerpts',async t=>{
 const dir=tempDir(t),file=join(dir,'extract.txt');
 const before=requests.length;
 writeFileSync(file,'第一页隐私\f第二页\f\f第四页');
 const result=await runCli(['material','segments','--file',file,'--pages','64,62-64,62','--start-page','61','--json'],{token:null});
 assert.equal(result.status,0,result.stderr);
 const {pages}=JSON.parse(result.stdout);
 assert.deepEqual(pages.map(x=>[x.page,x.chars]),[[62,3],[63,0],[64,3]]);
 assert.ok(pages[1].warnings.length);
 assert.doesNotMatch(result.stdout+result.stderr,/第一页|第二页|第四页|extract\.txt/);
 for(const range of ['','0','61,62','1-3,5','1.5','-1','1-a','4-1','1000001','1-61']){
  const bad=await runCli(['material','segments','--file',file,'--pages',range,'--json']);
  assert.equal(bad.status,2,range);
  assert.doesNotMatch(bad.stdout+bad.stderr,/第一页|第二页|第四页/);
 }
 assert.equal(requests.length,before);
});

test('segment errors never print source bytes or contact any service',async t=>{
 const dir=tempDir(t),before=requests.length;
 const marker='PRIVATE_FIXTURE';
 const check=async file=>{
  const result=await runCli(['material','segments','--file',file,'--json']);
  assert.ok([2,6].includes(result.status),result.stderr);
  assert.equal(result.stdout,'');
  assert.ok(!result.stderr.includes(marker));
  assert.ok(JSON.parse(result.stderr).error.message);
 };
 for(const [name,body] of [
  ['slides.ppt',marker],['slides.pptx',marker],['file.pdf',marker],['fake.md','%PDF-1.7\n'+marker],
  ['fake.txt','PK\x03\x04'+marker],['binary.md',marker+'\0'],['binary.txt',Buffer.from([0xff,0xfe])],
  ['large.md',marker+'x'.repeat(5*1024*1024)],['long.txt',marker+'x'.repeat(60000)],
  ['many.md',marker+'\f'.repeat(60)],['empty.txt','']
 ]){
  const file=join(dir,name);
  writeFileSync(file,body);
  await check(file);
 }
 assert.equal(requests.length,before);
});

test('local source preview requires opt-in for network and skips unknown license text',async t=>{
 const dir=tempDir(t),file=join(dir,'SKILL.md'),before=requests.length;
 writeFileSync(file,'# 仅本机查看\n~~~\nnode setup.js\n~~~');
 const run=(...options)=>runCli(['source','preview','--file',file,...options,'--json'],{token:null});
 const preview=await run('--license','own');
 assert.equal(preview.status,0,preview.stderr);
 assert.equal(JSON.parse(preview.stdout).offline,true);
 assert.ok(preview.stdout.includes('仅本机查看'));
 assert.ok(!preview.stdout.includes(dir));
 const unknown=await run('--note','只保留我的话');
 assert.equal(JSON.parse(unknown.stdout).body,'只保留我的话');
 assert.doesNotMatch(unknown.stdout,/仅本机查看|setup\.js/);
 assert.equal((await run('--online','--license','own')).status,3);
 assert.equal((await runCli(['source','import','--file',file,'--license','own','--confirm'])).status,2);
 assert.equal((await runCli(['source','preview','--github','demo/repo','--commit','main','--directory','skills'])).status,2);
 if(process.platform!=='win32'){
  const link=join(dir,'alias.md');
  symlinkSync(file,link);
  assert.equal((await runCli(['source','preview','--file',link,'--license','own'])).status,6);
 }
 assert.equal(requests.length,before);
});

test('init, install, pinned update and uninstall stay inside the chosen user profile',async t=>{
 const home=tempDir(t),run=(...args)=>runCli([...args,'--json'],{home,token:''});
 const init=await run('init');
 assert.equal(init.status,0);
 assert.equal(JSON.parse(init.stdout).persisted,false);
 assert.equal((await run('install',PUB_ID)).status,0);
 assert.equal(JSON.parse((await run('list')).stdout).items[0].revision_id,PUB_REV);
 assert.equal((await run('update',PUB_ID,'--against',MINE_REV,'--confirm')).status,7);
 assert.equal((await run('update',PUB_ID,'--against',PUB_REV,'--confirm')).status,0);
 assert.equal((await run('uninstall',PUB_ID,'--against',PUB_REV,'--confirm')).status,0);
 assert.deepEqual(JSON.parse((await run('list')).stdout).items,[]);
});
