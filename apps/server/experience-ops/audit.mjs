// Run offline on a stopped-writes snapshot. Output contains private identifiers.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import pg from 'pg';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const digest = (b) => createHash('sha256').update(b).digest('hex');
function check(ok) {
  if (!ok) throw Error('Invalid or incomplete snapshot');
}
export async function inventory(db, root, postgres) {
  check(root && root !== '/' && (await realpath(root)) === root);
  const expected = new Set(),
    packages = new Map(),
    files = [],
    orphans = [];
  async function verify(name, sha, size) {
    const path = join(root, name),
      st = await lstat(path);
    check((await realpath(path)) === path && st.isFile() && st.nlink === 1 && st.size === size);
    const h = createHash('sha256');
    for await (const b of createReadStream(path)) h.update(b);
    check(h.digest('hex') === sha);
    expected.add(name);
  }
  const revisions = (
    await db.query(
      "SELECT id,asset_id,content->'experience' AS app FROM asset_revisions WHERE content->'experience'->>'sha256' IS NOT NULL ORDER BY asset_id,id",
    )
  ).rows;
  for (const { asset_id, app } of revisions) {
    check(uuid.test(asset_id) && /^[a-f0-9]{64}$/.test(app.sha256));
    const base = asset_id + '/' + app.sha256;
    if (!packages.has(base)) {
      const name = base + '/.manifest',
        path = join(root, name);
      check((await realpath(path)) === path && (await lstat(path)).nlink === 1);
      const manifest = JSON.parse(await readFile(path, 'utf8'));
      const h = createHash('sha256');
      let total = 0;
      for (const [key, sha] of Object.entries(manifest)) {
        check(key.split('/').every((p) => /^[\w-][\w.-]*$/.test(p)));
        const entry = base + '/' + key;
        const size = (await lstat(join(root, entry))).size;
        await verify(entry, sha, size);
        total += size;
        h.update(JSON.stringify([key, sha]));
      }
      check(Object.hasOwn(manifest, 'index.html') && h.digest('hex') === app.sha256);
      expected.add(name);
      packages.set(base, { total, count: Object.keys(manifest).length });
    }
    check(packages.get(base).total === app.bytes && packages.get(base).count === app.files);
  }
  if (postgres)
    for (const { asset } of (await db.query('SELECT asset FROM ice_apps.registry ORDER BY asset')).rows) {
      check(uuid.test(asset));
      const table = 'ice_' + asset.replaceAll('-', '') + '.files';
      let cursor = '00000000-0000-0000-0000-000000000000';
      for (;;) {
        const rows = (
          await db.query(
            'SELECT preview,actor,id,original,thumb,mime,filename FROM ' +
              table +
              ' WHERE id>$1 ORDER BY id LIMIT 16',
            [cursor],
          )
        ).rows;
        if (!rows.length) break;
        for (const { preview, actor, id, original, thumb, mime, filename } of rows) {
          check(uuid.test(id) && id !== cursor);
          cursor = id;
          const raw = Buffer.from(original);
          let bytes = raw.length,
            sha256 = digest(raw);
          if (raw[0] === 0) {
            const m = /^\0v31:(\d{1,9}):([a-f0-9]{64})$/.exec(raw.toString());
            check(m && !expected.has('.files/' + id));
            bytes = Number(m[1]);
            sha256 = m[2];
            await verify('.files/' + id, sha256, bytes);
          }
          files.push({
            asset,
            preview,
            actor,
            id,
            bytes,
            sha256,
            mime,
            filename,
            thumb: thumb ? digest(thumb) : null,
          });
        }
      }
    }
  async function walk(base = '') {
    for (const item of await readdir(join(root, base), { withFileTypes: true })) {
      const path = base ? base + '/' + item.name : item.name;
      if (item.isDirectory()) await walk(path);
      else {
        check(item.isFile());
        if (!expected.has(path)) orphans.push(path);
      }
    }
  }
  await walk();
  return { revisions, files, orphans: orphans.sort() };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const db = new pg.Client();
  try {
    await db.connect();
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const result = await inventory(db, process.env.ICE_APP_ROOT, process.argv.includes('--postgres'));
    await db.query('ROLLBACK');
    console.log(JSON.stringify(result));
    if (result.orphans.length) process.exitCode = 2;
  } catch {
    console.error('Snapshot verification failed. Keep writes stopped.');
    process.exitCode = 1;
  } finally {
    await db.end();
  }
}
