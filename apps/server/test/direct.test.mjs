import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '../dist/assets/direct-manifest.js';

test('direct declaration validation agrees with offline CLI', () => {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-'));
  try {
    const cli = fileURLToPath(new URL('../../cli/aidatastory.mjs', import.meta.url));
    const run = (...args) =>
      spawnSync(process.execPath, [cli, 'app', ...args], { cwd: dir, env: { ADS_NO_KEYCHAIN: '1' } }).status;
    assert.equal(run('init', '--template', 'checklist', '--topic', 'office'), 0);
    const file = join(dir, 'iceblue.app.json'),
      example = JSON.parse(readFileSync(file));
    const tables = example.data.collections;
    tables.notes = { fields: { done: { type: 'boolean', default: false } }, indexes: [['done']] };
    for (const [valid, change] of [
      [true, {}],
      [false, { sql: 'invalid' }],
      [false, { title: 'invalid' }],
      [false, { files: null }],
      [false, { data: { ...example.data, access: 'world' } }],
    ]) {
      const manifest = { ...example, ...change };
      writeFileSync(file, JSON.stringify(manifest));
      assert.equal(run('check'), valid ? 0 : 2);
      if (valid) assert.deepEqual(validateManifest(manifest), manifest);
      else assert.throws(() => validateManifest(manifest));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { Readable } from 'node:stream';
import { randomUUID, createHash } from 'node:crypto';
import { files } from '../dist/assets/direct-files.js';
import { describe, ensureObject, tos, verified, storage, objectKey } from '../dist/assets/direct-objects.js';

test('offline TOS client boundary uses immutable private streaming writes and verified ranges', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'direct-store-'));
  try {
    const path = join(dir, 'input');
    writeFileSync(path, 'hello');
    const scope = { asset: randomUUID(), actor: randomUUID(), preview: false, id: randomUUID() };
    const item = await describe(path, objectKey(scope, 'original'), 'original');
    let stored,
      deleted = false;
    const client = {
      async putObject(req) {
        assert.equal(req.body.pending, false);
        assert.equal(req.bucket, 'isolated');
        assert.equal(req.acl, 'private');
        assert.equal(req.forbidOverwrite, true);
        assert.equal(req.contentLength, 5);
        assert.equal(req.key, item.key);
        if (stored) throw Object.assign(Error('exists'), { statusCode: 409 });
        const parts = [];
        for await (const b of req.body) parts.push(b);
        stored = Buffer.concat(parts);
      },
      async getObjectV2({ key, rangeStart, rangeEnd, dataType }) {
        assert.equal(key, item.key);
        assert.equal(dataType, 'stream');
        return { data: { content: Readable.from([stored.subarray(rangeStart, rangeEnd + 1)]) } };
      },
      async deleteObject(req) {
        assert.equal(req.key, item.key);
        deleted = true;
        throw Error('retry');
      },
    };
    const store = tos(client, 'isolated', scope);
    await ensureObject(store, item, path);
    await ensureObject(store, item, path);
    stored[0] ^= 1;
    await assert.rejects(verified(store, item, 0), /OBJECT_DAMAGED/);
    await assert.rejects(store.remove(item), /retry/);
    assert(deleted);
    await assert.rejects(store.read({ ...item, key: 'other' }, 0, 1));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('shared prefix requires explicit approval bound to the private bucket and independent identity', async () => {
  const env = {
    ICE_DIRECT_STORE: 'tos',
    ICE_DIRECT_BUCKET: 'synthetic',
    ADS_TOS_BUCKET: 'synthetic',
    ICE_DIRECT_REGION: 'test',
    ICE_DIRECT_ENDPOINT: 'tos-test.volces.com',
    ICE_DIRECT_KEY: randomUUID(),
    ICE_DIRECT_SECRET: randomUUID(),
    ICE_DIRECT_BUCKET_MODE: 'private-unversioned',
  };
  const denied = (change) => assert.rejects(storage({ ...env, ...change }), /SERVICE_NOT_READY/);
  await denied({});
  await storage({ ...env, ICE_DIRECT_BUCKET: 'separate' });
  env.ICE_DIRECT_ISOLATION = 'shared-prefix';
  await denied({});
  env.ICE_DIRECT_POLICY_APPROVAL = createHash('sha256')
    .update(
      JSON.stringify([
        'shared-prefix-v1',
        env.ICE_DIRECT_BUCKET,
        env.ICE_DIRECT_REGION,
        env.ICE_DIRECT_ENDPOINT,
        env.ICE_DIRECT_KEY,
        'direct/',
        'private-unversioned',
      ]),
    )
    .digest('hex');
  await storage(env);
  await storage({ ...env, ADS_TOS_BUCKET: undefined }); // maintenance needs no site configuration
  for (const change of [
    { ADS_TOS_ACCESS_KEY: env.ICE_DIRECT_KEY },
    { ADS_TOS_SECRET_KEY: env.ICE_DIRECT_SECRET },
    { ICE_DIRECT_KEY: randomUUID() },
    { ICE_DIRECT_SECRET: '' },
    { ICE_DIRECT_BUCKET_MODE: 'versioned' },
    { ICE_DIRECT_REGION: 'other' },
    { ICE_DIRECT_ENDPOINT: 'other.volces.com' },
    { ICE_DIRECT_BUCKET: 'different', ADS_TOS_BUCKET: 'different' },
    { ADS_TOS_BUCKET: 'other' },
    { ICE_DIRECT_ISOLATION: 'unknown' },
    { ICE_DIRECT_POLICY_APPROVAL: 'yes' },
  ])
    await denied(change);
});

test('TOS rejects foreign reads, writes and deletes before I/O, including after restore', async () => {
  const scope = { asset: randomUUID(), actor: randomUUID(), preview: false, id: randomUUID() };
  const dir = mkdtempSync(join(tmpdir(), 'direct-scope-'));
  try {
    const path = join(dir, 'input');
    writeFileSync(path, 'hello');
    const item = await describe(path, objectKey(scope, 'original'), 'original');
    const objects = new Map([['attachments/fixture', Buffer.from('site')]]);
    let calls = 0;
    const client = {
      async putObject({ key, body, forbidOverwrite, acl }) {
        calls++;
        assert.equal(acl, 'private');
        assert.equal(forbidOverwrite, true);
        assert(!objects.has(key));
        const chunks = [];
        for await (const data of body) chunks.push(data);
        objects.set(key, Buffer.concat(chunks));
      },
      async getObjectV2({ key, rangeStart, rangeEnd, dataType }) {
        calls++;
        assert.equal(dataType, 'stream');
        return { data: { content: Readable.from([objects.get(key).subarray(rangeStart, rangeEnd + 1)]) } };
      },
      async deleteObject({ key }) {
        calls++;
        objects.delete(key);
      },
    };
    const store = tos(client, 'synthetic', scope);
    await ensureObject(store, item, path);
    const snapshot = structuredClone(item);
    const before = calls;
    for (const bad of [
      ...[{ asset: randomUUID() }, { actor: randomUUID() }, { preview: true }, { id: randomUUID() }].map(
        (change) => ({ ...item, key: objectKey({ ...scope, ...change }, 'original') }),
      ),
      { ...item, key: 'attachments/fixture' },
      { ...item, variant: 'thumb' },
      { ...item, key: item.key + '/..' },
      { ...item, variant: 'other', key: item.key.replace('original', 'other') },
    ]) {
      await assert.rejects(store.put(bad, path), /OBJECT_DAMAGED/);
      await assert.rejects(store.read(bad, 0, 1), /OBJECT_DAMAGED/);
      await assert.rejects(store.remove(bad), /OBJECT_DAMAGED/);
    }
    assert.equal(calls, before);
    assert.equal((await verified(tos(client, 'synthetic', { ...scope }), snapshot, 0)).toString(), 'hello');
    await store.remove(item);
    assert.deepEqual([...objects.keys()], ['attachments/fixture']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('file operations refuse client object paths before querying storage', async () => {
  const app = { asset_id: randomUUID(), actor: randomUUID(), spec: { manifest: { files: {} } } };
  for (const op of [
    'fileBegin',
    'filePart',
    'filePrepare',
    'fileFinish',
    'fileRead',
    'fileStat',
    'fileCancel',
    'fileRemove',
  ]) {
    for (const field of ['key', 'objectKey', 'bucket', 'prefix', 'objects']) {
      await assert.rejects(
        files({}, app, false, { op, id: randomUUID(), [field]: 'ignored' }),
        /INVALID_ARGUMENT/,
      );
    }
  }
});

test('installed TOS SDK serializes private conditional writes and inclusive ranges offline', async () => {
  const { TosClient } = await import('@volcengine/tos-sdk');
  const client = new TosClient({
    accessKeyId: randomUUID(),
    accessKeySecret: randomUUID(),
    region: 'test',
    endpoint: 'test.invalid',
    enableCRC: false,
    maxRetryCount: 0,
  });
  const dir = mkdtempSync(join(tmpdir(), 'direct-sdk-'));
  try {
    const path = join(dir, 'input');
    writeFileSync(path, 'hello');
    const scope = { asset: randomUUID(), preview: true, actor: randomUUID(), id: randomUUID() };
    const item = await describe(path, objectKey(scope, 'original'), 'original');
    const methods = [];
    client._fetchObject = async (input, method, query, headers, body) => {
      methods.push(method);
      assert.equal(input.key, item.key);
      assert.equal(input.bucket, 'synthetic');
      if (method === 'PUT') {
        assert.equal(String(headers['x-tos-forbid-overwrite']), 'true');
        assert.equal(headers['x-tos-acl'], 'private');
        assert.equal(Number(headers['content-length']), 5);
        const chunks = [];
        for await (const piece of body) chunks.push(piece);
        assert.equal(Buffer.concat(chunks).toString(), 'hello');
      }
      if (method === 'GET') {
        assert.equal(headers.range, 'bytes=1-3');
        return { headers: { 'content-length': '3' }, data: Readable.from([Buffer.from('ell')]) };
      }
      return { headers: {}, data: {} };
    };
    const store = tos(client, 'synthetic', scope);
    await store.put(item, path);
    assert.equal((await store.read(item, 1, 3)).toString(), 'ell');
    await store.remove(item);
    assert.deepEqual(methods, ['PUT', 'GET', 'DELETE']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

import { directOwnerAllowed } from '../dist/assets/direct-core.js';

test('single owner requires both authenticated actor and asset ownership', () => {
  const owner = randomUUID(), other = randomUUID();
  assert.equal(directOwnerAllowed(owner, owner, owner), true);
  assert.equal(directOwnerAllowed(other, owner, owner), false);
  assert.equal(directOwnerAllowed(owner, other, owner), false);
  for (const invalid of ['', 'invalid', owner + ' ', 'ABCDEF00-0000-0000-0000-000000000000'])
    assert.equal(directOwnerAllowed(invalid, invalid, invalid), false);
});

import { ownerWriteLease } from '../dist/assets/direct-core.js';

test('owner writes additionally require a trusted guard path, shared mode is unchanged', () => {
  const saved = process.env;
  try {
    process.env = { ...saved };
    delete process.env.ICE_DIRECT_OWNER_ID;
    delete process.env.ICE_APP_WRITE_LEASE;
    ownerWriteLease({});
    process.env.ICE_DIRECT_OWNER_ID = randomUUID();
    assert.throws(() => ownerWriteLease({}), { code: 'BACKUP_STALE' });
    process.env.ICE_APP_WRITE_LEASE = '/tmp/untrusted';
    assert.throws(() => ownerWriteLease({}), { code: 'BACKUP_STALE' });
  } finally {
    process.env = saved;
  }
});
