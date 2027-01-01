import { liveSchema, testBridge } from './direct-live-smoke.mjs';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { cp, mkdir, readFile, writeFile, appendFile } from 'node:fs/promises';
import { contentFrom } from '../dist/assets/model.js';

export async function checkAddresses({ temp, run, open, q, owner, origin, app, session, second, token }) {
  const withFiles = process.env.DIRECT_TEST_NO_FILES !== '1';
  async function fixture(name) {
    const dir = join(temp, name);
    await mkdir(dir);
    await run('init --template checklist --topic office', 0, dir);
    const path = join(dir, 'iceblue.app.json'),
      m = JSON.parse(await readFile(path));
    if (withFiles && name === 'Binding') liveSchema(m);
    m.title = '清单 | ' + name;
    m.data.collections.tasks.uniqueIndexes = [['title']];
    await writeFile(path, JSON.stringify(m));
    return (cmd, code, cli) => run(cmd, code, dir, cli);
  }
  const legacy = process.env.DIRECT_TEST_LEGACY_CLI;
  if (legacy) {
    const old = await fixture('Legacy');
    const r = await old('create --preview', 0, legacy);
    assert(r.url.endsWith('/app-' + r.asset_id + '/'));
    assert.equal(
      (await old('deploy ' + r.asset_id + ' --version 1 --publish --confirm', 0, legacy)).state,
      'published',
    );
    console.log('PASS legacy CLI create/deploy');
  }
  const cmd = await fixture('Named');
  for (const name of ['SocioSync', 'Admin', 'a/b']) await cmd('create --private --path ' + name, 2);
  const live = await cmd('create --private --path MyTasks');
  assert.equal(live.state, 'private');
  assert.deepEqual(await cmd('status --operation ' + live.operation_id), live);
  const id = live.asset_id;
  assert.equal(live.url, origin + '/APP/' + owner + '/MyTasks/');
  const duplicate = await fixture('Duplicate');
  assert.equal((await duplicate('create --private --path mytasks', 7)).error.code, 'PATH_CONFLICT');
  if (legacy) {
    assert.equal(
      (await duplicate('deploy ' + id + ' --version 1 --preview', 2, legacy)).error.code,
      'UNSUPPORTED_CAPABILITY',
    );
    assert.equal((await q('SELECT version FROM assets WHERE id=$1', [id]))[0].version, 1);
  }
  const headers = { cookie: 'ads_session=' + session };
  const get = (url) => app.inject({ url, headers });
  const shell = await get(new URL(live.url).pathname);
  assert.equal(shell.headers['cache-control'], 'private, no-store');
  assert.equal(shell.headers['x-accel-buffering'], 'no');
  assert.match(shell.headers['content-security-policy'], /frame-src 'self'/);
  assert(!shell.body.includes(owner));
  const view = await open(live.url + '?work=' + id);
  assert.equal(await view.call(() => IceBlue.work), id);
  const concurrent = await view.call(async () =>
    Promise.allSettled([1, 2].map(() => IceBlue.collection('tasks').create({ title: 'same' }))).then((x) =>
      x.map((r) => r.status).sort(),
    ),
  );
  assert.deepEqual(concurrent, ['fulfilled', 'rejected']);
  assert.equal(
    await view.call(() =>
      IceBlue.commit(
        [1, 2].map(() => ({ op: 'create', collection: 'tasks', value: { title: 'batch' } })),
      ).then(
        () => false,
        (e) => e.code,
      ),
    ),
    'UNIQUE_CONFLICT',
  );
  const list = async (v) => (await v.call(() => IceBlue.collection('tasks').list())).items;
  assert.equal((await list(view)).length, 1);
  const deploy = 'deploy ' + id + ' --version ';
  await cmd(deploy + '1 --preview');
  const draft = await open(live.url + '?preview=1');
  assert.equal((await list(draft)).length, 0);
  await draft.call(() => IceBlue.collection('tasks').create({ title: 'same' }));
  assert.equal((await cmd(deploy + '2 --private')).url, live.url);
  const fallback = await open(origin + '/APP/' + owner + '/app-' + id + '/');
  assert.equal((await list(fallback)).length, 1);
  assert.equal((await cmd(deploy + '3 --publish --confirm', 7)).error.code, 'PRIVATE_REQUIRED');
  assert.equal(
    (await q('SELECT published_revision_id FROM assets WHERE id=$1', [id]))[0].published_revision_id,
    null,
  );
  assert((await get('/assets/' + id)).body.includes(new URL(live.url).pathname));
  for (const cookie of [second, '']) {
    const res = await app.inject({
      method: 'POST',
      url: '/_sandbox/open',
      headers: {
        origin,
        host: new URL(origin).host,
        'sec-fetch-mode': 'same-origin',
        'sec-fetch-site': 'same-origin',
        'x-ice-app': '1',
        cookie: 'ads_session=' + cookie,
      },
      payload: { path: new URL(live.url).pathname, preview: false },
    });
    assert.equal(res.statusCode, cookie ? 404 : 401);
  }
  console.log(
    'PASS private live, named path, legacy alias, workspace, preview and concurrent/batch unique constraints',
  );
  const external = process.env.DIRECT_TEST_FIRST;
  const dir = join(temp, 'Binding');
  async function install(src) {
    await cp(join(src, 'dist'), join(dir, 'dist'), { recursive: true });
    await cp(join(src, 'iceblue.app.json'), join(dir, 'iceblue.app.json'));
  }
  if (external) assert(withFiles && process.env.DIRECT_TEST_OUT && process.env.DIRECT_TEST_ASSET_ID);
  const bind = await fixture('Binding');
  if (external) await install(external);
  const asset = external ? process.env.DIRECT_TEST_ASSET_ID : randomUUID(),
    rev = randomUUID(),
    home = '/APP/RexHua/SocioSync/';
  const content = contentFrom('ai_app', {
    title: '内置 | Builtin',
    url: 'https://iceblueai.com' + home,
    topic: 'office',
    audience: '本人',
  });
  await q("UPDATE users SET user_code='RexHua' WHERE id=$1", [owner]);
  await q(
    "INSERT INTO assets(id,owner_id,type,working_revision_id,working_status) VALUES($1,$2,'ai_app',$3,'private')",
    [asset, owner, rev],
  );
  await q('INSERT INTO asset_revisions(id,asset_id,content) VALUES($1,$2,$3)', [rev, asset, content]);
  await q('UPDATE assets SET version=5 WHERE id=$1', [asset]);
  const initialize = 'deploy ' + asset + ' --version 5 --private';
  await bind(initialize, 4);
  const extra = randomUUID(),
    extraRev = randomUUID();
  await q(
    "INSERT INTO assets(id,owner_id,type,working_revision_id,working_status) VALUES($1,$2,'ai_app',$3,'private')",
    [extra, owner, extraRev],
  );
  await q('INSERT INTO asset_revisions(id,asset_id,content) VALUES($1,$2,$3)', [extraRev, extra, content]);
  assert.equal((await bind(initialize + ' --bind-builtin', 7)).error.code, 'AMBIGUOUS_BUILTIN');
  await q('UPDATE assets SET deleted_at=now() WHERE id=$1', [extra]);
  const first = await bind(initialize + ' --bind-builtin');
  assert.deepEqual(await bind('status --operation ' + first.operation_id), first);
  assert.equal(first.asset_id, asset);
  assert.equal(first.version, 6);
  assert.equal(first.url, origin + '/APP/RexHua/app-' + asset + '/');
  const oldPage = async () => assert((await get(home)).body.includes('sociosync-owner'));
  await oldPage();
  const before = await open(first.url);
  const bridge = withFiles ? await testBridge({ origin, q, temp, owner, token, before, asset }) : null;
  const route = (version, to, code) =>
    bind('route ' + asset + ' --version ' + version + ' --to ' + to + ' --confirm', code);
  await route(6, 'direct', 7);
  await route(6, 'freeze-builtin');
  await assert.rejects(list(before));
  await oldPage();
  if (!external)
    await (await open(first.url)).call(() => IceBlue.collection('tasks').create({ title: 'import' }));
  if (bridge) await bridge.migrate(await open(first.url));
  assert.equal((await route(7, 'direct', 7)).error.code, 'UPGRADE_REQUIRED');
  if (external) await install(process.env.DIRECT_TEST_OUT);
  else await appendFile(join(dir, 'dist', 'index.html'), '<!-- finished -->');
  const updated = await bind('deploy ' + asset + ' --version 7 --private');
  assert.equal(updated.version, 8);
  assert.equal(updated.url, first.url);
  await oldPage();
  const upgraded = await open(first.url);
  assert.equal(await upgraded.call(() => typeof IceBlue.migration), 'undefined');
  if (external) assert.equal(await upgraded.f.getByText('导入旧作品').count(), 0);
  await route(8, 'direct');
  const direct = await open(origin + home + '?work=' + (bridge?.id ?? asset));
  assert.equal(await direct.call(() => IceBlue.work), bridge?.id ?? asset);
  if (!external) assert.equal((await list(direct)).length, 1);
  else await direct.f.locator('.ow-reading').getByText('Original', { exact: true }).first().waitFor();
  await route(9, 'freeze-direct');
  await route(10, 'builtin');
  await oldPage();
  if (bridge && process.env.DIRECT_TEST_REVERSE_DRIFT === '1') {
    await bridge.drift();
    await route(11, 'freeze-builtin');
    assert.equal((await route(12, 'direct', 7)).error.code, 'RECONCILIATION_REQUIRED');
    console.log('PASS refusal after new legacy history on clean reversal');
    return;
  }
  await route(11, 'freeze-builtin');
  await route(12, 'direct');
  if (!bridge)
    await (await open(origin + home)).call(() => IceBlue.collection('tasks').create({ title: 'new' }));
  if (bridge) await bridge.verify(await open(origin + home));
  await route(13, 'freeze-direct');
  if (bridge) await bridge.frozen();
  await assert.rejects(
    (await open(first.url)).call(() => IceBlue.collection('tasks').create({ title: 'blocked' })),
  );
  assert.equal((await route(14, 'builtin', 7)).error.code, 'RECONCILIATION_REQUIRED');
  await route(14, 'direct');
  assert.deepEqual(
    (await q('SELECT working_status,published_revision_id FROM assets WHERE id=$1', [asset]))[0],
    { working_status: 'private', published_revision_id: null },
  );
  console.log(
    'PASS original UUID binding, private visibility, freeze, cutover, clean reversal and dirty refusal',
  );
}
