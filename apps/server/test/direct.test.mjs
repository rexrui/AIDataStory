import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateManifest } from '../dist/direct/manifest.js';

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
