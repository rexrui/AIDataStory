import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { openDb } from '../dist/db.js';
import { createApp } from '../dist/app.js';
import { verifyTagSchema } from '../dist/tags/health.js';
import { listCandidates, planTags, createSharedWord, renameTag } from '../dist/tags/store.js';

const origin = 'http://127.0.0.1:60978';
const all = ['manage_assets', 'can_publish', 'can_withdraw', 'can_delete'];
const prompt = { type: 'prompt', title: '写作 | Writing', summary: '生成提纲', topic: 'office', body: '请根据材料撰写。', tags: ['写作'] };

async function setup(t) {
  const db = await openDb({ dataDir: 'memory://' });
  const app = createApp(db, { origin });
  t.after(async () => { await app.close(); await db.close(); });
  const form = (url, data, cookie = '') => app.inject({ url, method: 'POST', headers: { origin, cookie, 'content-type': 'application/x-www-form-urlencoded' }, payload: new URLSearchParams(data).toString() });
  async function account(nickname, role) {
    const reg = await form('/register', { user_code: 'S3_' + nickname, nickname, email: nickname + '@s3.test', password: 'test-only' });
    assert.equal(reg.statusCode, 303);
    const cookie = reg.headers['set-cookie'].split(';')[0];
    if (role === 'admin') await db.query(`UPDATE users SET role='admin' WHERE email=$1`, [nickname + '@s3.test']);
    const settings = () => app.inject({ url: '/settings/tokens', headers: { cookie } });
    const csrf = (await settings()).body.match(/name="csrf" value="([a-f0-9]+)"/)[1];
    const id = (await db.query('SELECT id FROM users WHERE email=$1', [nickname + '@s3.test'])).rows[0].id;
    const issue = async (scopes = all) => {
      const res = await form('/settings/tokens', { csrf, action: 'issue', label: 's3', ...Object.fromEntries(scopes.map(s => [s, '1'])) }, cookie);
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
    const adminCsrf = async () => (await app.inject({ url: '/admin/tags', headers: { cookie } })).body.match(/name="csrf" value="([a-f0-9]+)"/)[1];
    return { id, cookie, csrf, issue, web, adminCsrf, get: url => app.inject({ url, headers: { cookie } }) };
  }
  return { db, app, account };
}

const names = res => res.json().items.map(t => t.name);
const fixed = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const fid = n => "'" + fixed(n) + "'";

test('IB21-01 unbound/draft/private words are platform-shared without owner or usage fields', async t => {
  const { account, app } = await setup(t);
  const jia = await account('jia');
  const yi = await account('yi');
  const created = await jia.web('/studio/tags', { name: '巡检' });
  assert.equal(created.statusCode, 200);
  const word = created.json();
  assert.equal(word.scope, 'public');
  assert.match(word.id, /^[0-9a-f-]{36}$/);
  for (const res of [await jia.get('/studio/tags'), await yi.get('/studio/tags')]) {
    const item = res.json().items.find(x => x.name === '巡检');
    assert.ok(item);
    assert.deepEqual(Object.keys(item).sort(), ['id', 'name', 'scope']);
    assert.equal(item.scope, 'public');
  }
  const jiaApi = await jia.issue();
  const yiApi = await yi.issue();
  assert.ok((await jiaApi.get('/tags')).json().items.some(x => x.id === word.id));
  assert.ok((await yiApi.get('/tags')).json().items.some(x => x.id === word.id), 'other accounts share the unbound word');
  // Draft and private words created by Jia also enter the shared library.
  const draft = await jiaApi.post('/assets', { ...prompt, title: '草稿词 | Draft Word', tags: ['草稿词'] });
  assert.equal(draft.statusCode, 200, draft.body);
  const privateOne = await jiaApi.post('/assets', { ...prompt, title: '私稿词 | Private Word', status: 'private', tags: ['私稿词'] });
  assert.equal(privateOne.statusCode, 200, privateOne.body);
  const yiTags = await yiApi.get('/tags');
  assert.ok(names(yiTags).includes('草稿词'));
  assert.ok(names(yiTags).includes('私稿词'));
  // Sharing the word does not share the asset: Yi cannot read Jia's non-public assets.
  assert.equal((await yiApi.get('/assets/' + draft.json().asset_id)).statusCode, 404);
  assert.equal((await yiApi.get('/assets/' + privateOne.json().asset_id)).statusCode, 404);
  // Guests are still rejected.
  assert.equal((await app.inject({ url: '/studio/tags' })).statusCode, 403);
  assert.equal((await app.inject({ url: '/api/v1/manage/tags' })).statusCode, 401);
});

test('IB21-02 same canonical creation converges to one platform id', async t => {
  const { account, db } = await setup(t);
  const a = await account('samea');
  const b = await account('sameb');
  const wa = (await a.web('/studio/tags', { name: '  Unified Word ' })).json();
  const wb = (await b.web('/studio/tags', { name: 'unified   word' })).json();
  assert.equal(wa.id, wb.id);
  assert.equal((await db.query(`SELECT count(*)::int n FROM tags WHERE canonical='unified word' AND status<>'isolated'`)).rows[0].n, 1);
  const api = await b.issue();
  const created = await api.post('/assets', { ...prompt, tags: ['Unified Word'] });
  assert.equal(created.statusCode, 200, created.body);
});

test('IB21-03 withdrawal and author disable do not remove platform words', async t => {
  const { account, db } = await setup(t);
  const jia = await account('keepjia');
  const yi = await account('keepyi');
  const api = await jia.issue();
  const other = await yi.issue();
  const created = await api.post('/assets', { ...prompt, tags: ['保留词'] });
  const id = created.json().asset_id;
  await api.post('/assets/' + id + '/publish', { version: 1, confirm: true });
  assert.ok(names(await other.get('/tags')).includes('保留词'));
  const v = (await api.get('/assets/' + id)).json().version;
  assert.equal((await api.post('/assets/' + id + '/withdraw', { version: v, confirm: true })).statusCode, 200);
  assert.ok(names(await other.get('/tags')).includes('保留词'), 'word survives last public reference withdrawal');
  await db.query(`UPDATE users SET disabled_at=now() WHERE id=$1`, [jia.id]);
  assert.ok(names(await other.get('/tags')).includes('保留词'), 'word survives author disable');
  assert.equal((await other.get('/assets?status=public')).json().items.length, 0);
  await db.query(`UPDATE users SET disabled_at=NULL WHERE id=$1`, [jia.id]);
});

test('IB21-04 admin rename syncs canonical, duplicate is 409, disable rejects new writes', async t => {
  const { account, app } = await setup(t);
  const jia = await account('admjia');
  const admin = await account('admins3', 'admin');
  const api = await jia.issue();
  const first = await api.post('/assets', { ...prompt, tags: ['旧名'] });
  await api.post('/assets/' + first.json().asset_id + '/publish', { version: 1, confirm: true });
  const second = await api.post('/assets', { ...prompt, title: '另一名 | Other Name', tags: ['另一名'] });
  await api.post('/assets/' + second.json().asset_id + '/publish', { version: 1, confirm: true });
  const tagId = (await app.inject({ url: '/api/v1/manage/tags', headers: api.headers })).json().items.find(x => x.name === '旧名').id;
  const otherId = (await app.inject({ url: '/api/v1/manage/tags', headers: api.headers })).json().items.find(x => x.name === '另一名').id;
  const csrf = await admin.adminCsrf();
  const headers = { origin, cookie: admin.cookie, 'content-type': 'application/x-www-form-urlencoded' };
  const rename = (id, name) => app.inject({ method: 'POST', url: '/admin/tags', headers, payload: new URLSearchParams({ csrf, op: 'rename', id, name }).toString() });
  assert.equal((await rename(tagId, '新名')).statusCode, 303);
  assert.deepEqual((await app.inject({ url: '/api/v1/assets/' + first.json().asset_id })).json().tags, ['新名']);
  assert.deepEqual((await api.get('/assets/' + first.json().asset_id)).json().tags, ['旧名'], 'owner working content keeps original');
  assert.equal((await app.inject({ url: '/discovery-data?tag=' + encodeURIComponent('新名') })).json().total, 1);
  const dup = await rename(otherId, '新名');
  assert.equal(dup.statusCode, 409);
  const off = await app.inject({ method: 'POST', url: '/admin/tags', headers, payload: new URLSearchParams({ csrf, op: 'off', id: tagId }).toString() });
  assert.equal(off.statusCode, 303);
  const byId = await api.post('/assets', { ...prompt, tags: [{ id: tagId }] });
  assert.equal(byId.statusCode, 422);
  assert.equal(byId.json().error.code, 'TAG_DISABLED');
  const byName = await api.post('/assets', { ...prompt, tags: ['新名'] });
  assert.equal(byName.statusCode, 422);
  assert.equal(byName.json().error.code, 'TAG_DISABLED');
});

test('IB21-05 unknown id rejects the whole write atomically', async t => {
  const { account, db } = await setup(t);
  const api = await (await account('atom')).issue();
  const beforeAssets = (await db.query('SELECT count(*)::int n FROM assets')).rows[0].n;
  const beforeBindings = (await db.query('SELECT count(*)::int n FROM asset_revision_tags')).rows[0].n;
  const bad = await api.post('/assets', { ...prompt, tags: [{ id: randomUUID() }] });
  assert.equal(bad.statusCode, 422);
  assert.equal(bad.json().error.code, 'TAG_INVALID');
  assert.equal((await db.query('SELECT count(*)::int n FROM assets')).rows[0].n, beforeAssets);
  assert.equal((await db.query('SELECT count(*)::int n FROM asset_revision_tags')).rows[0].n, beforeBindings);
});

test('IB21-06 pre-016 alias id resolves to primary and keeps selected_id', async t => {
  const { account, db } = await setup(t);
  const api = await (await account('alias')).issue();
  const oldId = '00000000-0000-4000-8000-0000000000ab';
  const primary = (await db.query(`INSERT INTO tags(id,origin,canonical,display_name,status)
    VALUES(gen_random_uuid(),'platform','alias-word','Alias Word','active') RETURNING id`)).rows[0].id;
  await db.query('INSERT INTO tag_id_aliases(old_id,tag_id) VALUES($1,$2)', [oldId, primary]);
  const created = await api.post('/assets', { ...prompt, tags: [{ id: oldId }] });
  assert.equal(created.statusCode, 200, created.body);
  const binding = (await db.query('SELECT tag_id,selected_id FROM asset_revision_tags WHERE asset_id=$1', [created.json().asset_id])).rows[0];
  assert.equal(binding.tag_id, primary);
  assert.equal(binding.selected_id, oldId);
});

const sreSeed = `
INSERT INTO users(id,email,password_hash,nickname) VALUES (${fid(1)},'a@example.invalid','x','A'),(${fid(2)},'b@example.invalid','x','B');
INSERT INTO assets(id,owner_id,type,working_revision_id,published_revision_id,working_status) VALUES (${fid(3)},${fid(1)},'prompt',${fid(5)},${fid(6)},'private'),(${fid(4)},${fid(2)},'prompt',${fid(7)},NULL,'private');
INSERT INTO asset_revisions(id,asset_id,content) VALUES (${fid(5)},${fid(3)},'{"tags":"Blue"}'),(${fid(6)},${fid(3)},'{"tags":"Before"}'),(${fid(7)},${fid(4)},'{"tags":"Other"}'),(${fid(8)},${fid(4)},'{"tags":"Past"}');
INSERT INTO tags(id,owner_id,canonical,display_name,status,created_at) VALUES
(${fid(11)},${fid(1)},'blue','Blue','active','2020-01-01'),
(${fid(12)},${fid(2)},'other',' BLUE ','disabled','2021-01-01'),
(${fid(14)},${fid(1)},'before','TWO   Words','active','2021-01-01'),
(${fid(13)},${fid(2)},'past','two words','active','2021-01-01'),
(${fid(15)},${fid(2)},'unused','Unused','active','2021-01-01');
INSERT INTO tags(id,owner_id,origin,canonical,display_name,status) VALUES (${fid(16)},NULL,'legacy','two words','two words','isolated');
INSERT INTO asset_revision_tags(revision_id,asset_id,tag_id,selected_id,owner_id,original,position) VALUES
(${fid(5)},${fid(3)},${fid(11)},${fid(11)},${fid(1)},'Blue',0),
(${fid(6)},${fid(3)},${fid(14)},${fid(14)},${fid(1)},'Before',0),
(${fid(7)},${fid(4)},${fid(12)},${fid(12)},${fid(2)},'Other',0),
(${fid(8)},${fid(4)},${fid(13)},${fid(13)},${fid(2)},'Past',0);`;

async function build015(dir, extraSeed = sreSeed) {
  const { PGlite } = await import('@electric-sql/pglite');
  const migDir = new URL('../migrations/', import.meta.url).pathname;
  const base = ['001-identity.sql', '002-assets.sql', '003-discovery.sql', '004-community.sql', '005-machine.sql', '006-account-safety.sql', '007-editor-tags.sql', '008-documents.sql', '010-asset-knowledge.sql', '011-relationship-ai.sql', '012-cli.sql', '013-duplicates.sql', '014-user-code.sql', '015-owner-tags.sql'];
  const raw = new PGlite(dir);
  await raw.query('CREATE TABLE ads_schema_migrations(filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  for (const f of base) {
    await raw.exec(await readFile(join(migDir, f), 'utf8'));
    await raw.query('INSERT INTO ads_schema_migrations(filename) VALUES($1) ON CONFLICT DO NOTHING', [f]);
  }
  await raw.exec(extraSeed);
  await raw.close();
}

test('IB21-07 migration 016 merges per canonical with earliest primary, disable state and aliases', async t => {
  const dir = await mkdtemp(join(tmpdir(), 's3-016-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await build015(dir);
  const db = await openDb({ dataDir: dir });
  t.after(async () => { try { await db.close(); } catch { /* already closed for restart */ } });
  const tags = (await db.query('SELECT id,canonical,status FROM tags ORDER BY id')).rows;
  assert.equal(tags.length, 4);
  assert.ok(tags.some(x => x.id === fixed(11) && x.status === 'disabled'), 'earliest blue id becomes the disabled merged primary');
  assert.ok(!tags.some(x => x.id === fixed(12)), 'disabled later duplicate is merged away');
  assert.ok(tags.some(x => x.id === fixed(13) && x.canonical === 'two words'));
  assert.ok(!tags.some(x => x.id === fixed(14)));
  assert.ok(tags.some(x => x.id === fixed(16) && x.status === 'isolated'));
  assert.equal((await db.query(`SELECT count(*)::int n FROM information_schema.columns WHERE table_name='tags' AND column_name='owner_id'`)).rows[0].n, 0);
  const aliases = (await db.query('SELECT old_id,tag_id FROM tag_id_aliases ORDER BY old_id')).rows;
  assert.ok(aliases.some(a => a.old_id === fixed(14) && a.tag_id === fixed(13)));
  assert.ok(aliases.some(a => a.old_id === fixed(12) && a.tag_id === fixed(11)));
  assert.ok(!aliases.some(a => a.old_id === fixed(16)), 'isolated words are not merged or aliased');
  const binds = (await db.query('SELECT revision_id,tag_id,selected_id,owner_id,original,position FROM asset_revision_tags ORDER BY revision_id,position')).rows;
  assert.equal(binds.length, 4);
  assert.deepEqual(binds.map(b => b.original), ['Blue', 'Before', 'Other', 'Past']);
  assert.deepEqual(binds.map(b => b.selected_id), [fixed(11), fixed(14), fixed(12), fixed(13)]);
  assert.deepEqual(binds.map(b => b.owner_id), [fixed(1), fixed(1), fixed(2), fixed(2)]);
  assert.equal(binds[1].tag_id, fixed(13), 'Before binding re-pointed to merged two-words primary');
  assert.equal(binds[2].tag_id, fixed(11), 'Other binding re-pointed to merged blue primary');
  const health = await verifyTagSchema(db);
  assert.equal(health.ok, true, health.issues.join('; '));
  const c1 = await listCandidates(db, fixed(1));
  const c2 = await listCandidates(db, fixed(2));
  assert.deepEqual(c1.map(x => x.id).sort(), [fixed(13), fixed(15)].sort());
  assert.deepEqual(c1, c2);
  assert.ok(c1.every(x => Object.keys(x).sort().join() === 'id,name,scope' && x.scope === 'public'));
  const resolved = await planTags(db, fixed(1), [{ id: fixed(14) }]);
  assert.equal(resolved.bindings[0].tagId, fixed(13));
  assert.equal((await planTags(db, fixed(1), [{ name: 'two words' }])).bindings[0].tagId, fixed(13), 'active primary wins over isolated same-name row');
  await assert.rejects(() => planTags(db, fixed(1), [{ name: 'blue' }]), e => e.code === 'TAG_DISABLED');
  await assert.rejects(() => planTags(db, fixed(1), [{ id: fixed(11) }]), e => e.code === 'TAG_DISABLED');
  await assert.rejects(() => planTags(db, fixed(1), [{ id: fixed(16) }]), e => e.code === 'TAG_INVALID');
  await assert.rejects(() => planTags(db, fixed(1), [{ id: randomUUID(), name: 'Unused' }]), e => e.code === 'TAG_INVALID');
  assert.equal((await renameTag(db, fixed(15), 'BLUE')).reason, 'duplicate');
  const renamed = await renameTag(db, fixed(15), ' Free   Word ');
  assert.equal(renamed.ok, true);
  assert.equal((await db.query('SELECT canonical FROM tags WHERE id=$1', [fixed(15)])).rows[0].canonical, 'free word');
  assert.ok((await createSharedWord(db, 'New Platform Word')).id);
  assert.ok((await planTags(db, fixed(1), [{ name: 'Never before' }])).bindings[0].tagId);
  // Restart is a no-op ledger replay and keeps the merged snapshot.
  const snapshot = async conn => JSON.stringify(await Promise.all(['tags', 'asset_revision_tags', 'tag_id_aliases', 'ads_schema_migrations'].map(t => conn.query('SELECT * FROM ' + t + ' ORDER BY 1,2'))));
  const before = await snapshot(db);
  await db.close();
  const again = await openDb({ dataDir: dir });
  t.after(() => again.close());
  assert.equal(await snapshot(again), before);
});

test('IB21-08 collision revision keeps earliest binding and passes readiness', async t => {
  const dir = await mkdtemp(join(tmpdir(), 's3-collision-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const collisionSeed = sreSeed + `
    UPDATE asset_revisions SET content='{"tags":"Before,Past"}' WHERE id=${fid(6)};
    INSERT INTO asset_revision_tags(revision_id,asset_id,tag_id,selected_id,owner_id,original,position)
    VALUES (${fid(6)},${fid(3)},${fid(13)},${fid(13)},${fid(1)},'Past',1);`;
  await build015(dir, collisionSeed);
  const db = await openDb({ dataDir: dir });
  t.after(() => db.close());
  const rows = (await db.query('SELECT position,original,selected_id FROM asset_revision_tags WHERE revision_id=$1 ORDER BY position', [fixed(6)])).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].position, 0);
  assert.equal(rows[0].original, 'Before');
  assert.equal(rows[0].selected_id, fixed(14));
  const health = await verifyTagSchema(db);
  assert.equal(health.ok, true, health.issues.join('; '));
});

test('IB21-09 fresh start registers 016 and restart is stable', async t => {
  const dir = await mkdtemp(join(tmpdir(), 's3-fresh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = await openDb({ dataDir: dir });
  const health = await verifyTagSchema(db);
  assert.equal(health.ok, true, health.issues.join('; '));
  assert.equal(health.version, '024-ads-ext-visit-daily.sql');
  const ledger = (await db.query('SELECT count(*)::int n FROM ads_schema_migrations')).rows[0].n;
  await db.close();
  const again = await openDb({ dataDir: dir });
  assert.equal((await again.query('SELECT count(*)::int n FROM ads_schema_migrations')).rows[0].n, ledger);
  assert.equal((await again.query(`SELECT count(*)::int n FROM pg_trigger WHERE tgname='ads_saved_tags'`)).rows[0].n, 0);
  await again.close();
});

test('IB21-10 injected trigger and ledger anomalies fail readiness', async t => {
  const { db, account } = await setup(t);
  const api = await (await account('anom3')).issue();
  assert.equal((await api.post('/assets', { ...prompt })).statusCode, 200);
  assert.equal((await verifyTagSchema(db)).ok, true);
  await db.query(`CREATE OR REPLACE FUNCTION ads_register_saved_tags() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`);
  await db.query(`CREATE TRIGGER ads_saved_tags AFTER INSERT ON asset_revisions FOR EACH ROW EXECUTE FUNCTION ads_register_saved_tags()`);
  assert.equal((await verifyTagSchema(db)).ok, false);
  await db.query('DROP TRIGGER ads_saved_tags ON asset_revisions');
  await db.query(`INSERT INTO ads_schema_migrations(filename) VALUES('999-future.sql')`);
  const ledgerBad = await verifyTagSchema(db);
  assert.equal(ledgerBad.ok, false);
  assert.ok(ledgerBad.issues.some(i => i.startsWith('migration_ledger')));
});

test('IB21-11 real CLI reads unified candidates and rejects bad ids', { skip: process.env.ADS_TEST_HTTP !== '1' }, async t => {
  const { app, account } = await setup(t);
  const api = await (await account('cli3')).issue();
  await api.post('/assets', { ...prompt, tags: ['CLI 统一词'] });
  const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
  const cli = args => new Promise(resolve => {
    const proc = spawn(process.execPath, [new URL('../../cli/aidatastory.mjs', import.meta.url).pathname, ...args, '--url', baseUrl], { env: { ...process.env, AIDATASTORY_TOKEN: api.token, ADS_NO_KEYCHAIN: '1' } });
    let stdout = '', stderr = '';
    proc.stdout.on('data', c => stdout += c); proc.stderr.on('data', c => stderr += c);
    proc.on('close', code => resolve({ code, stdout, stderr }));
    proc.stdin.end();
  });
  const list = await cli(['tag', 'list', '--json']);
  assert.equal(list.code, 0, list.stderr);
  assert.ok(JSON.parse(list.stdout).items.some(x => x.name === 'CLI 统一词' && x.id && x.scope === 'public'));
  const search = await cli(['search', '--tag', 'CLI 统一词', '--json']);
  assert.equal(search.code, 0, search.stderr);
  const okFile = join(tmpdir(), 's3-ok-' + Date.now() + '.json');
  await writeFile(okFile, JSON.stringify({ ...prompt, title: 'CLI 写入 | CLI Write', tags: ['CLI 新统一词'] }));
  t.after(() => rm(okFile, { force: true }));
  const wrote = await cli(['asset', 'create', '--file', okFile, '--json']);
  assert.equal(wrote.code, 0, wrote.stderr);
  const badFile = join(tmpdir(), 's3-bad-' + Date.now() + '.json');
  await writeFile(badFile, JSON.stringify({ ...prompt, tags: [{ id: '00000000-0000-4000-8000-0000000000ff' }] }));
  t.after(() => rm(badFile, { force: true }));
  const check = await cli(['asset', 'check', '--file', badFile, '--json']);
  assert.equal(check.code, 2, check.stderr);
  assert.equal(JSON.parse(check.stderr).error.code, 'TAG_INVALID');
});

test('visit bridge starts empty and rejects a missing lookup index without repair', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'visit-bridge-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = await openDb({ dataDir: dir });
  try {
    assert.equal((await db.query('SELECT 1 FROM ads_ext_visit_events LIMIT 1')).rows.length, 0);
    await db.query('DROP INDEX ads_ext_visit_events_idx1');
  } finally { await db.close(); }
  await assert.rejects(openDb({ dataDir: dir, migrate: false }), /Visit ledger/);
});

test('daily bridge starts empty and refuses extra columns without repair', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'daily-bridge-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const db = await openDb({dataDir:dir});
  try {
    assert.equal((await db.query('SELECT 1 FROM ads_ext_visit_daily LIMIT 1')).rows.length,0);
    await db.query('ALTER TABLE ads_ext_visit_daily ADD COLUMN unexpected text');
  } finally { await db.close(); }
  await assert.rejects(openDb({dataDir:dir,migrate:false}), /Daily visit ledger/);
});
