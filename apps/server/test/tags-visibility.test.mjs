import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { openDb } from '../dist/db.js';
import { createApp } from '../dist/app.js';
import { verifyTagSchema } from '../dist/tags/health.js';

const origin = 'http://127.0.0.1:60977';
const all = ['manage_assets', 'can_publish', 'can_withdraw', 'can_delete'];
const prompt = { type: 'prompt', title: '写作 | Writing', summary: '生成提纲', topic: 'office', body: '请根据材料撰写。', tags: ['写作'] };

async function setup(t) {
  const db = await openDb({ dataDir: 'memory://' });
  const app = createApp(db, { origin });
  t.after(async () => { await app.close(); await db.close(); });
  const form = (url, data, cookie = '') => app.inject({ url, method: 'POST', headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(data).toString() });
  async function account(nickname, role) {
    const reg = await form('/register', { user_code: 'QA_' + nickname, nickname, email: nickname + '@qa.test', password: 'test-only' });
    assert.equal(reg.statusCode, 303);
    const cookie = reg.headers['set-cookie'].split(';')[0];
    if (role === 'admin') await db.query(`UPDATE users SET role='admin' WHERE email=$1`, [nickname + '@qa.test']);
    const settings = () => app.inject({ url: '/settings/tokens', headers: { cookie } });
    const csrf = (await settings()).body.match(/name="csrf" value="([a-f0-9]+)"/)[1];
    const id = (await db.query('SELECT id FROM users WHERE email=$1', [nickname + '@qa.test'])).rows[0].id;
    const issue = async (scopes = all) => {
      const res = await form('/settings/tokens', { csrf, action: 'issue', label: 'qa', ...Object.fromEntries(scopes.map(s => [s, '1'])) }, cookie);
      assert.equal(res.statusCode, 200);
      const token = res.body.match(/ads_[a-f0-9]{64}/)[0];
      const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
      return {
        token, headers,
        get: path => app.inject({ url: '/api/v1/manage' + path, headers }),
        post: (path, payload) => app.inject({ method: 'POST', url: '/api/v1/manage' + path, headers, payload: JSON.stringify(payload) }),
      };
    };
    const web = (url, fields) => form(url, { csrf, ...fields }, cookie);
    const adminCsrf = async () => {
      const page = await app.inject({ url: '/admin/tags', headers: { cookie } });
      return page.body.match(/name="csrf" value="([a-f0-9]+)"/)[1];
    };
    return { id, cookie, csrf, issue, web, adminCsrf, get: url => app.inject({ url, headers: { cookie } }) };
  }
  return { db, app, account };
}

const tagNames = res => res.json().items.map(t => t.name);

test('AC01 explicit unbound personal words stay owner-only; guests are rejected', async t => {
  const { account, db, app } = await setup(t);
  const jia = await account('jia');
  const yi = await account('yi');
  const created = await jia.web('/studio/tags', { name: '巡检' });
  assert.equal(created.statusCode, 200);
  const word = created.json();
  assert.equal(word.scope, 'mine');
  assert.match(word.id, /^[0-9a-f-]{36}$/);
  // Idempotent same-name creation returns the same id, no second row.
  const again = await jia.web('/studio/tags', { name: ' 巡检 ' });
  assert.equal(again.json().id, word.id);
  assert.equal((await db.query(`SELECT count(*)::int n FROM tags WHERE owner_id=$1 AND canonical='巡检'`, [jia.id])).rows[0].n, 1);
  // The unbound word is selectable by its owner on both web and manage APIs.
  assert.ok((await jia.get('/studio/tags')).json().items.some(x => x.id === word.id));
  const jiaApi = await jia.issue();
  assert.ok((await jiaApi.get('/tags')).json().items.some(x => x.id === word.id && x.scope === 'mine'));
  // Other users and the admin governance library cannot see an unbound personal word.
  const yiApi = await yi.issue();
  assert.deepEqual((await yiApi.get('/tags')).json().items, []);
  const admin = await account('admin1', 'admin');
  const adminPage = await admin.get('/admin/tags');
  assert.equal(adminPage.statusCode, 200);
  assert.ok(!adminPage.body.includes('巡检'));
  // Guests have no candidate access on either channel.
  assert.equal((await app.inject({ url: '/studio/tags' })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/v1/manage/tags' })).statusCode, 401);
});

test('AC02 same names stay distinct by owner/id; ambiguous name requires an id', async t => {
  const { account } = await setup(t);
  const jia = await account('jia2');
  const yi = await account('yi2');
  const jiaWord = (await jia.web('/studio/tags', { name: '巡检' })).json();
  const yiWord = (await yi.web('/studio/tags', { name: '巡检' })).json();
  assert.notEqual(jiaWord.id, yiWord.id);
  const jiaApi = await jia.issue();
  const yiApi = await yi.issue();
  const pub = await jiaApi.post('/assets', { ...prompt, tags: [{ id: jiaWord.id }] });
  assert.equal(pub.statusCode, 200, pub.body);
  await jiaApi.post('/assets/' + pub.json().asset_id + '/publish', { version: 1, confirm: true });
  // Yi sees both own (mine) and Jia's shared (public) same-name words.
  const candidates = (await yiApi.get('/tags')).json().items.filter(x => x.name === '巡检');
  assert.equal(candidates.length, 2);
  assert.deepEqual(candidates.map(x => x.scope).sort(), ['mine', 'public']);
  // Plain name is ambiguous and must not silently merge.
  const ambiguous = await yiApi.post('/assets', { ...prompt, tags: ['巡检'] });
  assert.equal(ambiguous.statusCode, 422);
  assert.equal(ambiguous.json().error.code, 'TAG_AMBIGUOUS');
  assert.equal(ambiguous.json().error.candidates.length, 2);
  // Explicit own id binds correctly.
  const own = await yiApi.post('/assets', { ...prompt, tags: [{ id: yiWord.id }] });
  assert.equal(own.statusCode, 200, own.body);
  const got = await yiApi.get('/assets/' + own.json().asset_id);
  assert.deepEqual(got.json().tags, ['巡检']);
  const bound = await yiApi.get('/assets/' + own.json().asset_id);
  assert.equal(bound.statusCode, 200);
});

test('AC03 working-copy rename does not leak; republish replaces the shared set', async t => {
  const { account, app } = await setup(t);
  const jia = await account('jia3');
  const yi = await account('yi3');
  const jiaApi = await jia.issue();
  const yiApi = await yi.issue();
  const publicTags = async id => (await app.inject({ url: '/api/v1/assets/' + id })).json().tags;
  const created = await jiaApi.post('/assets', { ...prompt, tags: ['甲词'] });
  const id = created.json().asset_id;
  await jiaApi.post('/assets/' + id + '/publish', { version: 1, confirm: true });
  assert.ok(tagNames(await yiApi.get('/tags')).includes('甲词'));
  // Web working draft switches to a brand new tag; the public revision is unchanged.
  const saved = await jia.web('/workspace/' + id, { ...prompt, version: 2, action: 'save-draft', title: '工作稿', tags: '乙工作词' });
  assert.equal(saved.statusCode, 303);
  assert.ok(!tagNames(await yiApi.get('/tags')).includes('乙工作词'));
  assert.deepEqual(await publicTags(id), ['甲词']);
  // Publish the new working revision through the web channel (machine publish of an
  // already-public asset is blocked by the baseline state machine until withdrawal).
  const draftVersion = (await jiaApi.get('/assets/' + id)).json().version;
  const repub = await jia.web('/workspace/' + id, { ...prompt, version: draftVersion, action: 'publish', title: '工作稿 | Working Draft', tags: '乙工作词' });
  assert.equal(repub.statusCode, 303, repub.body);
  assert.deepEqual(await publicTags(id), ['乙工作词']);
  const after = tagNames(await yiApi.get('/tags'));
  assert.ok(after.includes('乙工作词'));
  assert.ok(!after.includes('甲词'));
});

test('AC04 last visible public reference withdrawal removes sharing but keeps the owner word', async t => {
  const { account } = await setup(t);
  const jia = await account('jia4');
  const yi = await account('yi4');
  const api = await jia.issue();
  const other = await yi.issue();
  const ids = [];
  for (const title of ['共用一 | Shared One', '共用二 | Shared Two']) {
    const r = await api.post('/assets', { ...prompt, title, tags: ['共用词'] });
    assert.equal(r.statusCode, 200, r.body);
    ids.push(r.json().asset_id);
    const p = await api.post('/assets/' + r.json().asset_id + '/publish', { version: 1, confirm: true });
    assert.equal(p.statusCode, 200, p.body);
  }
  assert.ok(tagNames(await other.get('/tags')).includes('共用词'));
  let v = (await api.get('/assets/' + ids[0])).json().version;
  assert.equal((await api.post('/assets/' + ids[0] + '/withdraw', { version: v, confirm: true })).statusCode, 200);
  assert.ok(tagNames(await other.get('/tags')).includes('共用词'), 'one public reference keeps sharing');
  v = (await api.get('/assets/' + ids[1])).json().version;
  assert.equal((await api.post('/assets/' + ids[1] + '/withdraw', { version: v, confirm: true })).statusCode, 200);
  assert.ok(!tagNames(await other.get('/tags')).includes('共用词'));
  assert.ok(tagNames(await api.get('/tags')).includes('共用词'), 'owner retains the personal word');
});

test('AC05 admin public rename/disable changes public surfaces only; history and drafts keep text', async t => {
  const { account, app } = await setup(t);
  const jia = await account('jia5');
  const admin = await account('admin5', 'admin');
  const api = await jia.issue();
  const publicTags = async assetId => (await app.inject({ url: '/api/v1/assets/' + assetId })).json().tags;
  const created = await api.post('/assets', { ...prompt, tags: ['旧名'] });
  const id = created.json().asset_id;
  await api.post('/assets/' + id + '/publish', { version: 1, confirm: true });
  const tagId = (await app.inject({ url: '/api/v1/manage/tags', headers: api.headers })).json().items.find(x => x.name === '旧名').id;
  const csrf = await admin.adminCsrf();
  const originHeaders = { origin, cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' };
  const rename = await app.inject({ method: 'POST', url: '/admin/tags', headers: originHeaders, payload: new URLSearchParams({ csrf, op: 'rename', id: tagId, name: '新名' }).toString() });
  assert.equal(rename.statusCode, 303);
  // Public API detail and web detail show the new display name; manage detail keeps owner text.
  assert.deepEqual(await publicTags(id), ['新名']);
  assert.deepEqual((await api.get('/assets/' + id)).json().tags, ['旧名']);
  const publicPage = await app.inject({ url: '/assets/' + id });
  assert.match(publicPage.body, /新名/);
  // Discovery filter and counts resolve the renamed word by id.
  const search = await app.inject({ url: '/discovery-data?tag=' + encodeURIComponent('新名') });
  assert.equal(search.json().total, 1);
  assert.equal(search.json().items[0].id, id);
  // Owner workspace editor still carries the original text.
  const editor = await jia.get('/workspace/' + id);
  assert.match(editor.body, /value="旧名"/);
  // Disable: new bindings using the id are rejected; existing public display remains.
  const off = await app.inject({ method: 'POST', url: '/admin/tags', headers: originHeaders, payload: new URLSearchParams({ csrf, op: 'off', id: tagId }).toString() });
  assert.equal(off.statusCode, 303);
  const rejected = await api.post('/assets', { ...prompt, tags: [{ id: tagId }] });
  assert.equal(rejected.statusCode, 422);
  assert.equal(rejected.json().error.code, 'TAG_DISABLED');
  assert.deepEqual(await publicTags(id), ['新名']);
});

test('AC06 stale id rejects the whole write with no asset or binding created', async t => {
  const { account, db } = await setup(t);
  const jia = await account('jia6');
  const api = await jia.issue();
  const beforeAssets = (await db.query('SELECT count(*)::int n FROM assets')).rows[0].n;
  const beforeBindings = (await db.query('SELECT count(*)::int n FROM asset_revision_tags')).rows[0].n;
  const bad = await api.post('/assets', { ...prompt, tags: [{ id: '00000000-0000-4000-8000-000000000000' }] });
  assert.equal(bad.statusCode, 422);
  assert.equal(bad.json().error.code, 'TAG_INVALID');
  assert.equal((await db.query('SELECT count(*)::int n FROM assets')).rows[0].n, beforeAssets);
  assert.equal((await db.query('SELECT count(*)::int n FROM asset_revision_tags')).rows[0].n, beforeBindings);
});

test('AC08 disabling an author immediately removes their public tag sharing', async t => {
  const { account, db } = await setup(t);
  const ding = await account('ding8');
  const yi = await account('yi8');
  const api = await ding.issue();
  const other = await yi.issue();
  const created = await api.post('/assets', { ...prompt, tags: ['丁词'] });
  const id = created.json().asset_id;
  await api.post('/assets/' + id + '/publish', { version: 1, confirm: true });
  assert.ok(tagNames(await other.get('/tags')).includes('丁词'));
  await db.query(`UPDATE users SET disabled_at=now() WHERE id=$1`, [ding.id]);
  assert.ok(!tagNames(await other.get('/tags')).includes('丁词'));
  const publicList = await other.get('/assets?status=public');
  assert.equal(publicList.json().items.length, 0);
  await db.query(`UPDATE users SET disabled_at=NULL WHERE id=$1`, [ding.id]);
  assert.ok(tagNames(await other.get('/tags')).includes('丁词'));
});

test('IB-05 fresh and repeated starts pass self-check with a stable ledger', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ads-tags-fresh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = await openDb({ dataDir: dir });
  const health = await verifyTagSchema(db);
  assert.equal(health.ok, true, health.issues.join('; '));
  assert.equal(health.version, '015-owner-tags.sql');
  const ledgerCount = (await db.query('SELECT count(*)::int n FROM ads_schema_migrations')).rows[0].n;
  const tagCount = (await db.query('SELECT count(*)::int n FROM tags')).rows[0].n;
  await db.close();
  const again = await openDb({ dataDir: dir });
  assert.equal((await again.query('SELECT count(*)::int n FROM ads_schema_migrations')).rows[0].n, ledgerCount);
  assert.equal((await again.query('SELECT count(*)::int n FROM tags')).rows[0].n, tagCount);
  assert.equal((await again.query(`SELECT count(*)::int n FROM pg_trigger WHERE tgname='ads_saved_tags'`)).rows[0].n, 0);
  await again.close();
});

test('IB-05 upgrade from the 014 baseline rebuilds ownership, preserves disables and isolates legacy words', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ads-tags-upgrade-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { PGlite } = await import('@electric-sql/pglite');
  const migDir = new URL('../migrations/', import.meta.url).pathname;
  const baseline = ['001-identity.sql', '002-assets.sql', '003-discovery.sql', '004-community.sql', '005-machine.sql', '006-account-safety.sql', '007-editor-tags.sql', '008-documents.sql', '010-asset-knowledge.sql', '011-relationship-ai.sql', '012-cli.sql', '013-duplicates.sql', '014-user-code.sql'];
  const raw = new PGlite(dir);
  for (const file of baseline) await raw.exec(await readFile(join(migDir, file), 'utf8'));
  const owner = '11111111-1111-4111-8111-111111111111';
  const asset = '22222222-2222-4222-8222-222222222222';
  const rev = '33333333-3333-4333-8333-333333333333';
  await raw.query(`INSERT INTO users(id,email,password_hash,nickname) VALUES($1,'up@qa.test','x','升级')`, [owner]);
  await raw.query(`INSERT INTO assets(id,owner_id,type,working_revision_id,published_revision_id,working_status,version) VALUES($1,$2,'prompt',$3,$3,'draft',1)`, [asset, owner, rev]);
  await raw.query(`INSERT INTO asset_revisions(id,asset_id,content) VALUES($1,$2,$3::jsonb)`, [rev, asset, JSON.stringify({ title: '升级样例', tags: 'PPT, 工作，PPT', summary: 's', topic: 'office', body: 'b' })]);
  // The legacy 007 trigger already registered tag tokens from the seeded revision.
  await raw.exec(`INSERT INTO editor_tags(key,name,active) VALUES ('ppt','PPT',true),('工作','工作',true),('停用旧词','停用旧词',false),('无主旧词','无主旧词',true) ON CONFLICT (key) DO NOTHING`);
  await raw.close();

  const db = await openDb({ dataDir: dir });
  // Owner-scoped rebuild, de-duplicated canonical words.
  const own = (await db.query(`SELECT canonical,status FROM tags WHERE owner_id=$1 ORDER BY canonical`, [owner])).rows;
  assert.deepEqual(own.map(r => r.canonical), ['ppt', '工作']);
  assert.ok(own.every(r => r.status === 'active'));
  // The disabled legacy name is preserved as a disabled tombstone; unattributed active word is isolated.
  const legacy = (await db.query(`SELECT canonical,status FROM tags WHERE owner_id IS NULL ORDER BY canonical`)).rows;
  assert.deepEqual(legacy.map(r => [r.canonical, r.status]), [['停用旧词', 'disabled'], ['无主旧词', 'isolated']]);
  const bindings = (await db.query(`SELECT tag_id,position,original FROM asset_revision_tags WHERE revision_id=$1 ORDER BY position`, [rev])).rows;
  assert.equal(bindings.length, 2);
  assert.deepEqual(bindings.map(b => b.original), ['PPT', '工作']);
  assert.equal((await db.query(`SELECT count(*)::int n FROM pg_trigger WHERE tgname='ads_saved_tags'`)).rows[0].n, 0);
  const health = await verifyTagSchema(db);
  assert.equal(health.ok, true, health.issues.join('; '));
  await db.close();

  // Restart must not re-run the one-time backfill or re-apply the historical disable list.
  const db2 = await openDb({ dataDir: dir });
  assert.equal((await db2.query(`SELECT count(*)::int n FROM tags`)).rows[0].n, 4);
  assert.equal((await db2.query(`SELECT count(*)::int n FROM asset_revision_tags`)).rows[0].n, 2);
  assert.equal((await db2.query(`SELECT count(*)::int n FROM ads_schema_migrations WHERE filename='007-editor-tags.sql'`)).rows[0].n, 1);
  await db2.close();
});

test('IB-05 injected schema anomalies are reported and fail the health check', async t => {
  const { db, account } = await setup(t);
  const jia = await account('anom');
  const api = await jia.issue();
  const created = await api.post('/assets', { ...prompt });
  assert.equal(created.statusCode, 200, created.body);
  assert.equal((await verifyTagSchema(db)).ok, true);
  await db.query(`CREATE OR REPLACE FUNCTION ads_register_saved_tags() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`);
  await db.query(`CREATE TRIGGER ads_saved_tags AFTER INSERT ON asset_revisions FOR EACH ROW EXECUTE FUNCTION ads_register_saved_tags()`);
  const bad = await verifyTagSchema(db);
  assert.equal(bad.ok, false);
  assert.ok(bad.issues.some(i => i.includes('old_trigger_removed')));
  await db.query(`DROP TRIGGER ads_saved_tags ON asset_revisions`);
  await db.query(`DELETE FROM asset_revision_tags`);
  const drift = await verifyTagSchema(db);
  assert.equal(drift.ok, false);
  assert.ok(drift.issues.some(i => i.includes('revision_binding_consistency')));
});

test('AC07 real CLI subprocess reads candidates/search and rejects unusable tag writes', { skip: process.env.ADS_TEST_HTTP !== '1' }, async t => {
  const { app, account } = await setup(t);
  const jia = await account('cli4');
  const api = await jia.issue();
  const created = await api.post('/assets', { ...prompt, tags: ['CLI 词'] });
  await api.post('/assets/' + created.json().asset_id + '/publish', { version: 1, confirm: true });
  const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  const cli = (args, input) => new Promise(resolve => {
    const proc = spawn(process.execPath, [new URL('../../cli/aidatastory.mjs', import.meta.url).pathname, ...args, '--url', baseUrl], { env: { ...process.env, AIDATASTORY_TOKEN: api.token, ADS_NO_KEYCHAIN: '1' } });
    let stdout = '', stderr = '';
    proc.stdout.on('data', c => stdout += c); proc.stderr.on('data', c => stderr += c);
    proc.on('close', code => resolve({ code, stdout, stderr }));
    if (input) proc.stdin.end(input); else proc.stdin.end();
  });
  const list = await cli(['tag', 'list', '--json']);
  assert.equal(list.code, 0, list.stderr);
  assert.ok(JSON.parse(list.stdout).items.some(x => x.name === 'CLI 词' && x.id));
  const search = await cli(['search', '--tag', 'CLI 词', '--json']);
  assert.equal(search.code, 0, search.stderr);
  const { writeFile } = await import('node:fs/promises');
  const okFile = join(tmpdir(), 'ads-ok-tag-' + Date.now() + '.json');
  await writeFile(okFile, JSON.stringify({ ...prompt, title: 'CLI 写入 | CLI Write', tags: ['CLI 写入词'] }));
  t.after(() => rm(okFile, { force: true }));
  const wrote = await cli(['asset', 'create', '--file', okFile, '--json']);
  assert.equal(wrote.code, 0, wrote.stderr);
  const createdBody = JSON.parse(wrote.stdout);
  assert.match(createdBody.asset_id, /^[0-9a-f-]{36}$/);
  const got = await cli(['asset', 'get', createdBody.asset_id, '--json']);
  assert.equal(got.code, 0, got.stderr);
  assert.ok(JSON.parse(got.stdout).tags.includes('CLI 写入词'));
  const badFile = join(tmpdir(), 'ads-bad-tag-' + Date.now() + '.json');
  await writeFile(badFile, JSON.stringify({ ...prompt, tags: [{ id: '00000000-0000-4000-8000-000000000000' }] }));
  t.after(() => rm(badFile, { force: true }));
  const check = await cli(['asset','check','--file',badFile,'--json']);
  assert.equal(check.code,2,check.stderr);
  assert.equal(JSON.parse(check.stderr).error.code,'TAG_INVALID');
  const preview=await cli(['asset','check','--file','-','--json'], JSON.stringify({...prompt,tags:['预检未确认']}));
  assert.equal(preview.code,0,preview.stderr);
  assert.ok(!JSON.parse((await cli(['tag','list','--json'])).stdout).items.some(x=>x.name==='预检未确认'));
  const bad = await cli(['asset', 'create', '--file', badFile, '--json']);
  assert.notEqual(bad.code, 0);
  assert.match(bad.stderr + bad.stdout, /TAG_INVALID|失效/);
});
