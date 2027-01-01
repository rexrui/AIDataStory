import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { configuredTos } from '../dist/assets/tos.js';
import { enabled, directOwnerAllowed, connections, sha } from '../dist/assets/direct-core.js';
import { describe, objectKey, storage, verified } from '../dist/assets/direct-objects.js';
import { validName, namedPath, byId } from '../dist/assets/direct-address.js';

test('single pool needs an owner and a real platform pool, rejects ambiguous modes', async () => {
  const saved = process.env;
  try {
    process.env = { ICE_DIRECT_MAIN_POOL: '1' };
    assert(!enabled());
    assert(!directOwnerAllowed('a', 'a'));
    process.env.ICE_DIRECT_OWNER_ID = randomUUID();
    assert(enabled());
    assert.throws(() => connections(true), /SERVICE_NOT_READY/);
    process.env.ICE_DIRECT_ENABLED = '1';
    assert(!enabled());
    delete process.env.ICE_DIRECT_ENABLED;
    await assert.rejects(storage({ ...process.env, ICE_DIRECT_STORE: 'local' }), /SERVICE_NOT_READY/);
  } finally {
    process.env = saved;
  }
});

test('configured platform TOS uses one client and owner-bound keys without altering attachment routes', async (t) => {
  const owner = randomUUID(),
    asset = randomUUID(),
    id = randomUUID();
  const scope = { owner, asset, actor: owner, id, preview: false };
  const { TosClient } = await import('@volcengine/tos-sdk');
  const seen = new Set(),
    calls = [];
  const path = await mkdtemp(join(tmpdir(), 'personal-store-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  const file = join(path, 'blob');
  await writeFile(file, 'hello');
  const item = await describe(file, objectKey(scope, 'original'), 'original');
  assert.equal(
    item.key,
    ['direct', 'personal', sha(owner), asset, 'live', sha(owner), id, 'original'].join('/'),
  );
  t.mock.method(TosClient.prototype, '_fetchObject', async function (input, method, query, headers, body) {
    seen.add(this);
    calls.push(method);
    assert.equal(input.bucket, 'synthetic');
    if (input.key.startsWith('attachments/')) {
      assert.equal(input.key, 'attachments/' + id);
      assert.equal(method, 'GET');
    } else {
      assert.equal(input.key, item.key);
      if (method === 'PUT') {
        assert.equal(String(headers['x-tos-forbid-overwrite']), 'true');
        assert.equal(headers['x-tos-acl'], 'private');
        for await (const chunk of body) assert.equal(chunk.toString(), 'hello');
      }
      if (method === 'GET') assert.equal(headers.range, 'bytes=0-4');
    }
    return method === 'GET'
      ? { headers: { 'content-length': '5' }, data: Readable.from([Buffer.from('hello')]) }
      : { headers: {}, data: {} };
  });
  const env = {
    ICE_DIRECT_MAIN_POOL: '1',
    ICE_DIRECT_OWNER_ID: owner,
    ADS_TOS_BUCKET: 'synthetic',
    ADS_TOS_REGION: 'test',
    ADS_TOS_ENDPOINT: 'tos-test.volces.com',
    ADS_TOS_ACCESS_KEY: randomUUID(),
    ADS_TOS_SECRET_KEY: randomUUID(),
  };
  const platform = await configuredTos(env);
  const open = await storage(env, platform.direct);
  const store = open(scope);
  assert.throws(() => open({ ...scope, owner: randomUUID() }), /NOT_FOUND/);
  assert.throws(() => open({ ...scope, actor: randomUUID() }), /NOT_FOUND/);
  for (const key of [
    'attachments/' + id,
    objectKey({ ...scope, owner: undefined }, 'original'),
    objectKey({ ...scope, preview: true }, 'original'),
    objectKey({ ...scope, asset: randomUUID() }, 'original'),
    objectKey({ ...scope, id: randomUUID() }, 'original'),
  ]) {
    const other = { ...item, key };
    await assert.rejects(store.read(other, 0, 5), /OBJECT_DAMAGED/);
    await assert.rejects(store.put(other, file), /OBJECT_DAMAGED/);
    await assert.rejects(store.remove(other), /OBJECT_DAMAGED/);
  }
  await assert.rejects(platform.read({ id, objectKey: item.key, size: 5 }), /Invalid attachment/);
  assert.deepEqual(calls, []);
  await store.put(item, file);
  assert.equal((await verified(store, item, 0)).toString(), 'hello');
  await store.remove(item);
  assert.equal((await platform.read({ id, size: 5 })).toString(), 'hello');
  assert.equal(seen.size, 1);
  assert.deepEqual(calls, ['PUT', 'GET', 'DELETE', 'GET']);
});

test('named routes are bounded single ASCII segments with stable UUID fallback', () => {
  for (const bad of [
    '',
    '123',
    'a/b',
    'aa%2fb',
    'Aa?',
    'a#',
    'Admin',
    'SOCIOSYNC',
    'API',
    'app',
    'preview',
    'z'.repeat(33),
  ])
    assert(!validName(bad));
  assert(namedPath('/APP/Owner/Task-List_2/'));
  assert(!namedPath('/APP/Owner/Task-List_2//'));
  const id = randomUUID();
  assert.equal(byId('/APP/Owner/Task-List_2/', id), '/APP/Owner/app-' + id + '/');
});
