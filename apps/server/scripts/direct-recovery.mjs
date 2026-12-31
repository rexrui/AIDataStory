// Offline library. Never reads runtime credentials or activates a restored generation.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, realpath } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { canonical, sha } from '../dist/assets/direct-core.js';
import { ownedKey, verified } from '../dist/assets/direct-objects.js';
import { chunk, part, fileHash } from '../dist/assets/sandbox-storage.js';
import { planRecovery, requireMatch } from './direct-inventory.mjs';

async function directory(root) {
  requireMatch(resolve(root) === (await realpath(root)) && (await lstat(root)).isDirectory(), 'unsafe root');
}
async function inventory(root, prefix = '') {
  const files = [];
  for (const name of await readdir(join(root, prefix))) {
    const key = prefix + name,
      st = await lstat(join(root, key));
    if (st.isDirectory()) files.push(...(await inventory(root, key + '/')));
    else {
      requireMatch(st.isFile() && st.nlink === 1, 'unsafe entry');
      files.push({ key, bytes: st.size });
    }
  }
  return files;
}
async function list(root, name) {
  if (!(await readdir(root)).includes(name)) return [];
  const dir = join(root, name);
  await directory(dir);
  return inventory(dir);
}
function match(entries, expected) {
  const left = new Map(expected);
  for (const { key, bytes } of entries) {
    requireMatch(left.get(key)?.bytes === bytes && left.delete(key), 'unexpected key or size');
  }
  requireMatch(!left.size, 'missing key');
}
function reader(root, scope) {
  return { read: (item, offset, count) => part(join(root, 'objects', ownedKey(scope, item)), offset, count) };
}
async function* blocks(store, item) {
  const digest = createHash('sha256');
  for (let start = 0; start < item.bytes; start += chunk) {
    const b = await verified(store, item, start);
    digest.update(b);
    yield b;
  }
  requireMatch(digest.digest('hex') === item.sha256, 'full digest');
}
async function write(input, path) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await pipeline(input, createWriteStream(path, { flags: 'wx', mode: 0o600, flush: true }));
}
async function externalInventory(external) {
  const entries = [],
    seen = new Set();
  let cursor = null;
  do {
    const page = await external.list('direct/', cursor);
    requireMatch(Array.isArray(page.entries) && typeof page.truncated === 'boolean', 'inventory page');
    for (const entry of page.entries) {
      requireMatch(typeof entry.key === 'string' && entry.key.startsWith('direct/'), 'external prefix');
      entries.push(entry);
    }
    if (!page.truncated) {
      requireMatch(page.next == null, 'ambiguous inventory');
      return entries;
    }
    cursor = page.next;
    requireMatch(typeof cursor === 'string' && cursor && !seen.has(cursor), 'inventory cursor');
    seen.add(cursor);
  } while (true);
}
async function scan({ root, external }, plan, destination) {
  await directory(root);
  const { packages, objects } = plan;
  requireMatch(!(await list(root, 'staging')).length, 'staging');
  match(await list(root, 'packages'), packages);
  const local = await list(root, 'objects');
  if (external) requireMatch(!local.length, 'mixed object sources');
  if (!external || external.knownKeysOnly !== true)
    match(
      external ? await externalInventory(external) : local,
      Array.from(objects, ([key, o]) => [key, o.item]),
    );
  for (const [key, info] of packages) {
    const file = join(root, 'packages', key);
    requireMatch((await fileHash(file)) === info.sha256, 'package digest');
    if (destination) await write(createReadStream(file), join(destination.root, 'packages', key));
  }
  for (const { scope, item } of objects.values()) {
    const source = external ? external.open(scope) : reader(root, scope);
    const stream = blocks(source, item);
    if (destination?.external) {
      // A sealed local archive is the only supported source for remote restoration.
      for await (const _ of stream) {
        /* verify before upload */
      }
      await destination.external.open(scope).put(item, join(root, 'objects', item.key));
    } else if (destination) await write(stream, join(destination.root, 'objects', item.key));
    else
      for await (const _ of stream) {
        /* audit only */
      }
  }
}

export async function recoverFiles(client, source, destination) {
  const plan = await planRecovery(client);
  if (destination) {
    await directory(destination.root);
    const a = resolve(source.root) + sep,
      b = resolve(destination.root) + sep;
    requireMatch(
      !a.startsWith(b) && !b.startsWith(a) && !(await readdir(destination.root)).length,
      'target must be separate and empty',
    );
    if (destination.external) {
      requireMatch(
        !source.external &&
          !destination.external.knownKeysOnly &&
          !(await externalInventory(destination.external)).length,
        'external target',
      );
      await scan(source, plan);
    }
  }
  await scan(source, plan, destination);
  if (destination) await scan(destination, plan);
  const { apps, revisions, objects, packages } = plan;
  const sorted = (m) => Array.from(m).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    apps,
    revisions,
    unknownObjectsChecked: source.external?.knownKeysOnly !== true,
    objects: objects.size,
    packages: packages.size,
    digest: sha(canonical([apps, revisions, sorted(objects), sorted(packages)])),
  };
}

// Bind a protected, immutable payload to the database-derived readback. The caller
// must protect this digest separately and compare it again before restoring.
export async function generationDigest(root, generation, report) {
  await directory(root);
  requireMatch(
    typeof generation === 'string' && generation.length && /^[a-f0-9]{64}$/.test(report.digest),
    'generation',
  );
  const entries = await inventory(root);
  const files = {};
  for (const { key, bytes } of entries) {
    requireMatch(
      bytes > 0 &&
        (['db', 'roles'].includes(key) || key.startsWith('objects/') || key.startsWith('packages/')),
      'payload',
    );
    files[key] = [bytes, await fileHash(join(root, key))];
  }
  requireMatch(
    files.db && files.roles && entries.length === 2 + report.objects + report.packages,
    'incomplete pair',
  );
  return sha(canonical(['direct-pair-v1', generation, report, files]));
}
