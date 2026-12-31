import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdir, mkdtemp, rm, writeFile, readFile, symlink, realpath } from 'node:fs/promises';
import { canonical, schema, sha } from '../dist/assets/direct-core.js';
import { objectKey } from '../dist/assets/direct-objects.js';
import { chunk } from '../dist/assets/sandbox-storage.js';
import { recoverFiles, generationDigest } from '../scripts/direct-recovery.mjs';

async function fixture(t) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'recover-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const root = join(base, 'source'),
    dest = join(base, 'target');
  await mkdir(dest);
  const save = async (key, data) => {
    const path = join(root, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  };
  const asset = randomUUID(),
    actor = randomUUID(),
    id = randomUUID(),
    revision = randomUUID(),
    preview = false;
  const ns = schema(asset),
    scope = { asset, actor, id, preview };
  const model = {
    files: { portraits: { accept: ['image/png'], maxBytes: chunk + 1, variants: ['display'] } },
    data: {
      engine: 'postgres',
      access: 'per_user',
      schemaVersion: 1,
      collections: {
        cards: {
          fields: {
            cover: { type: 'file', policy: 'portraits' },
            gallery: { type: 'files', policy: 'portraits', maxItems: 2 },
            caption: { type: 'string' },
          },
        },
      },
    },
  };
  const manifest = {
    ...model,
    manifestVersion: 1,
    type: 'ai_app',
    title: '卡片 | Cards',
    summary: 'test',
    topic: 'test',
    audience: 'test',
    dist: 'dist',
    entry: 'index.html',
    sdkVersion: 2,
  };
  const html = '<html>',
    hash = sha(html),
    sum = sha(JSON.stringify(['index.html', hash]));
  const spec = {
    manifest,
    manifest_sha256: sha(canonical(manifest)),
    bundle_sha256: sum,
    bytes: html.length,
    files: [{ path: 'index.html', size: html.length, sha256: hash }],
  };
  const path = 'packages/' + asset + '/' + sum + '/';
  await save(path + 'index.html', html);
  await save(path + '.manifest', JSON.stringify({ 'index.html': hash }));
  const objects = [],
    remote = new Map();
  for (const variant of ['original', 'display']) {
    const key = objectKey(scope, variant),
      b = Buffer.alloc(variant === 'original' ? chunk + 1 : 3, 7);
    const chunks = [];
    for (let i = 0; i < b.length; i += chunk) chunks.push(sha(b.subarray(i, i + chunk)));
    objects.push({ key, variant, bytes: b.length, sha256: sha(b), chunks });
    remote.set(key, b);
    await save('objects/' + key, b);
  }
  const file = {
    ...scope,
    policy: 'portraits',
    mime: 'image/png',
    bytes: chunk + 1,
    received: chunk + 1,
    parts: [...objects[0].chunks],
    state: 'active',
    objects,
  };
  const record = {
    preview,
    actor,
    id: randomUUID(),
    collection: 'cards',
    value: { cover: id, gallery: [id], caption: id },
  };
  const refs = ['cover', 'gallery'].map((field) => ({ ...record, field, file_id: id }));
  const app = {
    asset_id: asset,
    owner_id: actor,
    owner: actor,
    active: revision,
    preview: null,
    route: '/demo/',
  };
  const rev = {
    asset_id: asset,
    id: revision,
    spec,
    published: true,
    policy: 1,
    experience: { data: 'postgres', path: app.route, sha256: sum, bytes: html.length, files: 1 },
  };
  const tables = {
    'public.direct_operations': [],
    'public.direct_apps': [app],
    'public.direct_revisions': [rev, { ...rev, id: randomUUID(), revoked: true }],
    pg_namespace: [{ nspname: ns }],
    pg_tables: ['records', 'receipts', 'migrations', 'files', 'refs'].map((tablename) => ({ tablename })),
    [ns + '.migrations']: [{ version: 1, preview, model, digest: sha(canonical(model)) }],
    [ns + '.files']: [file],
    [ns + '.records']: [record],
    [ns + '.refs']: refs,
  };
  const client = {
    async query(sql) {
      const key = sql.match(/FROM ([\w.]+)/)[1];
      assert.ok(Object.hasOwn(tables, key), key);
      return { rows: tables[key] };
    },
  };
  const run = (to, external) => recoverFiles(client, { root, external }, to ? { root: to } : undefined);
  return { root, dest, run, file, refs, objects, app, record, save, remote, tables };
}

test('restore original and declared derivative in blocks, keep revoked history and bind db and roles', async (t) => {
  const { run, dest, objects } = await fixture(t);
  const report = await run(dest);
  assert.equal(report.revisions, 2);
  assert.equal(report.objects, 2);
  assert.equal(sha(await readFile(join(dest, 'objects', objects[0].key))), objects[0].sha256);
  await assert.rejects(run(dest), /empty/);
  await assert.rejects(generationDigest(dest, '1', report), /pair/);
  for (const key of ['db', 'roles']) await writeFile(join(dest, key), key);
  const digest = await generationDigest(dest, '1', report);
  assert.notEqual(await generationDigest(dest, '2', report), digest);
  await writeFile(join(dest, 'roles'), 'changed');
  assert.notEqual(await generationDigest(dest, '1', report), digest);
});
test('strict references, scopes, state, history and digests', async (t) => {
  const { run, file, record, objects, refs, app, tables } = await fixture(t);
  const reject = async (obj, key, value) => {
    const old = obj[key];
    obj[key] = value;
    try {
      await assert.rejects(run());
    } finally {
      obj[key] = old;
    }
  };
  for (const state of ['pending', 'prepared', 'uploading', 'deleted']) await reject(file, 'state', state);
  for (const key of ['actor', 'asset', 'id'])
    await reject(objects[0], 'key', objectKey({ ...file, [key]: randomUUID() }, 'original'));
  await reject(objects[0], 'key', objectKey({ ...file, preview: true }, 'original'));
  await reject(file, 'objects', [objects[0]]);
  await reject(file, 'policy', 'other');
  await reject(objects[1].chunks, 0, sha('bad'));
  await reject(objects[1], 'sha256', sha('bad'));
  await reject(refs[0], 'field', 'caption');
  await reject(record.value, 'cover', null);
  await reject(app, 'active', randomUUID());
  await reject(tables['public.direct_revisions'][0], 'revoked', true);
  await reject(tables, 'public.direct_operations', [{}]);
  await reject(tables, 'pg_namespace', [{ nspname: 'ice_other' }]);
  const saved = refs.pop();
  await assert.rejects(run(), /missing reference/);
  delete record.value.gallery;
  await run();
  refs.push(saved);
  await assert.rejects(run(), /extra reference/);
});
test('refuse staging, unexpected bytes, symlinks and missing objects', async (t) => {
  const { root, run, save, objects } = await fixture(t);
  for (const key of ['staging/upload', 'objects/extra', 'packages/extra']) {
    await save(key, 'x');
    await assert.rejects(run());
    await rm(join(root, key));
  }
  const key = join(root, 'objects', objects[0].key);
  await rm(key);
  await assert.rejects(run(), /missing/);
  await symlink('/dev/null', key);
  await assert.rejects(run(), /unsafe/);
});
test('read known keys without listing or use a complete paged prefix inventory', async (t) => {
  const { root, run, dest, remote, objects } = await fixture(t);
  await rm(join(root, 'objects'), { recursive: true });
  const external = {
    knownKeysOnly: true,
    open: () => ({ read: async (i, s, n) => remote.get(i.key).subarray(s, s + n) }),
  };
  assert.equal((await run(dest, external)).unknownObjectsChecked, false);
  delete external.knownKeysOnly;
  external.list = async (prefix, cursor) => {
    assert.equal(prefix, 'direct/');
    return cursor
      ? { entries: objects.slice(1), truncated: false }
      : { entries: [objects[0]], truncated: true, next: 'more' };
  };
  assert.equal((await run(null, external)).unknownObjectsChecked, true);
  external.list = async () => ({ entries: [], truncated: true, next: 'loop' });
  await assert.rejects(run(null, external), /cursor/);
});
