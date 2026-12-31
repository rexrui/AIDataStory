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
import { describe, ensureObject, tos, verified } from '../dist/assets/direct-objects.js';

test('offline TOS client boundary uses immutable private streaming writes and verified ranges', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'direct-store-'));
  try {
    const path = join(dir, 'input');
    writeFileSync(path, 'hello');
    const item = await describe(
      path,
      'direct/' + 'a'.repeat(36) + '/live/' + 'b'.repeat(64) + '/' + 'c'.repeat(36) + '/original',
      'original',
    );
    let stored,
      deleted = false;
    const client = {
      async putObject(req) {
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
    const store = tos(client, 'isolated');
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
