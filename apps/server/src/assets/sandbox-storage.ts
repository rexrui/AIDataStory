import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, open, readdir, rm, statfs, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Db } from '../db.js';
import { uuid } from './model.js';
export const MiB = 1024 * 1024,
  chunk = 3 * MiB,
  maxSize = 128 * MiB;
export const hash = (b: Buffer) => createHash('sha256').update(b).digest('hex');
export async function fileHash(file: string, start = 0, end?: number) {
  const h = createHash('sha256');
  for await (const b of createReadStream(file, { start, end })) h.update(b);
  return h.digest('hex');
}
export async function durable(path: string) {
  const f = await open(path, 'r');
  try {
    await f.sync();
  } finally {
    await f.close();
  }
}
export async function part(file: string, offset: number, length: number) {
  const f = await open(file, 'r');
  try {
    const b = Buffer.alloc(length);
    let used = 0;
    while (used < length) {
      const n = (await f.read(b, used, length - used, offset + used)).bytesRead;
      if (!n) throw Error('Incomplete');
      used += n;
    }
    return b;
  } finally {
    await f.close();
  }
}
async function tree(path: string): Promise<number> {
  const st = await lstat(path);
  if (st.isFile()) return Math.max(st.size, st.blocks * 512);
  if (!st.isDirectory()) throw Error('Unexpected storage entry');
  let bytes = 4096;
  for (const name of await readdir(path)) bytes += await tree(join(path, name));
  return bytes;
}
export async function pgBytes(db: Db) {
  let used = Number(
    (await db.query<{ n: string }>("SELECT pg_total_relation_size('ice_apps.registry') AS n")).rows[0].n,
  );
  for (const { asset } of (await db.query<{ asset: string }>('SELECT asset FROM ice_apps.registry')).rows) {
    if (!uuid.test(asset)) throw Error('Invalid registry');
    const ns = 'ice_' + asset.replaceAll('-', '');
    for (const table of ['records', 'files']) {
      const row = (
        await db.query<{ n: string }>('SELECT pg_total_relation_size(to_regclass($1)) AS n', [ns + '.' + table])
      ).rows[0];
      if (row.n == null) throw Error('Missing data table');
      used += Number(row.n);
    }
  }
  return used;
}
type Kind = 'static' | 'data';
const holds = new Set<{ kind: Kind; bytes: number; peak: number }>();
let gate = Promise.resolve();
export async function reserve(root: string, kind: Kind, bytes: number, db?: Db, space = statfs) {
  const previous = gate;
  let unlock!: () => void;
  gate = new Promise<void>((r) => (unlock = r));
  await previous;
  try {
    let used = kind === 'data' && db ? await pgBytes(db) : 0;
    for (const name of await readdir(root)) {
      if (name === '.incoming') continue;
      if ((name === '.files') === (kind === 'data')) used += await tree(join(root, name));
    }
    // One incoming copy, one immutable copy, one backup plus metadata/WAL headroom.
    const hold = { kind, bytes, peak: bytes * 3 + 4 * MiB };
    let peak = hold.peak;
    for (const h of holds) {
      if (h.kind === kind) used += h.bytes;
      peak += h.peak;
    }
    const disk = await space(root);
    const free = Number(disk.bavail) * Number(disk.bsize) - peak;
    if (free < 4096 * MiB) console.warn('Experience storage below warning threshold');
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || !(used + bytes <= 1024 * MiB) || !(free >= 3072 * MiB))
      throw Error('Storage unavailable');
    holds.add(hold);
    return () => holds.delete(hold);
  } finally {
    unlock();
  }
}
type Upload = {
  path: string;
  owner: string;
  root: string;
  size: number;
  used: number;
  expires: number;
  busy: boolean;
  release: () => void;
  kind: Kind;
};
const pending = new Map<string, Upload>();
async function discard(id: string, u: Upload) {
  await rm(u.path, { force: true });
  pending.delete(id);
  u.release();
}
export async function clean(root: string) {
  const dir = join(root, '.incoming');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const id of await readdir(dir)) {
    if (!uuid.test(id)) continue;
    const u = pending.get(id);
    if (!u) await rm(join(dir, id), { force: true });
    else if (!u.busy && u.expires <= Date.now()) {
      u.busy = true;
      try {
        await discard(id, u);
      } finally {
        u.busy = false;
      }
    }
  }
}
export async function transfer(root: string, owner: string, kind: Kind, body: any, db?: Db) {
  if (body?.op === 'begin') {
    const size = body.size;
    if (!Number.isSafeInteger(size) || size <= 0 || size > maxSize || pending.size >= 128)
      throw Error('Invalid size');
    const release = await reserve(root, kind, size + (kind === 'static' ? 6 : 1) * MiB, db);
    const id = randomUUID(),
      path = join(root, '.incoming', id);
    const u = { path, root, owner, kind, size, used: 0, expires: Date.now() + 1800000, busy: true, release };
    pending.set(id, u);
    try {
      await mkdir(join(root, '.incoming'), { recursive: true, mode: 0o700 });
      await (await open(path, 'wx', 0o600)).close();
      return { upload: id };
    } catch (e) {
      pending.delete(id);
      release();
      throw e;
    } finally {
      u.busy = false;
    }
  }
  const u = lookup(root, owner, kind, body?.upload);
  if (body.op === 'cancel') {
    u.busy = true;
    try {
      await discard(body.upload, u);
      return { ok: true };
    } finally {
      u.busy = false;
    }
  }
  const { offset, data, sha256 } = body;
  if (
    body.op !== 'part' ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset % chunk ||
    offset > u.used ||
    typeof data !== 'string' ||
    data.length > 4 * MiB
  )
    throw Error('Invalid offset');
  const b = Buffer.from(data, 'base64');
  if (
    !b.length ||
    b.length !== Math.min(chunk, u.size - offset) ||
    b.toString('base64') !== data ||
    hash(b) !== sha256
  )
    throw Error('Invalid chunk');
  u.busy = true;
  try {
    if (offset < u.used) {
      if (hash(await part(u.path, offset, b.length)) !== sha256) throw Error('Different replay');
    } else {
      await checkHeadroom(root);
      const f = await open(u.path, 'r+');
      try {
        let n = 0;
        while (n < b.length) {
          const wrote = (await f.write(b, n, b.length - n, offset + n)).bytesWritten;
          if (!wrote) throw Error('Incomplete');
          n += wrote;
        }
      } finally {
        await f.close();
      }
      u.used += b.length;
    }
    return { offset: u.used };
  } finally {
    u.busy = false;
  }
}
function lookup(root: string, owner: string, kind: Kind, id: string) {
  const u = pending.get(id);
  if (!u || u.root !== root || u.owner !== owner || u.kind !== kind || u.expires <= Date.now() || u.busy)
    throw Error('Unavailable');
  return u;
}
export function completed(root: string, owner: string, kind: Kind, id: string) {
  const u = lookup(root, owner, kind, id);
  if (u.used !== u.size) throw Error('Incomplete');
  u.busy = true;
  return {
    ...u,
    unlock: () => {
      u.busy = false;
    },
    close: async () => {
      try {
        await discard(id, u);
      } finally {
        u.busy = false;
      }
    },
  };
}
export async function copyRange(file: string, target: string, start: number, size: number) {
  await pipeline(
    createReadStream(file, { start, end: start + size - 1 }),
    createWriteStream(target, { flags: 'wx', mode: 0o600 }),
  );
  await durable(target);
}

// Retain only chunk digests, never bytes or authorization. Every range is
// checked against a complete verified file, including after another session.
const indexes = new Map<string, { size: number; chunks: string[] }>();
export async function checkedPart(file: string, sha: string, size: number, offset: number) {
  if (size <= offset || size > maxSize || offset % chunk || offset < 0 || !Number.isSafeInteger(offset))
    throw Error('Range');
  const previous = indexes.get(sha);
  if (previous && previous.size !== size) throw Error('Invalid size');
  let index = previous?.chunks;
  if (!index) {
    const h = createHash('sha256');
    index = [];
    for (let start = 0; start < size; start += chunk) {
      const b = await part(file, start, Math.min(chunk, size - start));
      h.update(b);
      index.push(hash(b));
    }
    if (h.digest('hex') !== sha) throw Error('Invalid digest');
    if (indexes.size >= 256) indexes.delete(indexes.keys().next().value!);
    indexes.set(sha, { size, chunks: index });
  }
  const b = await part(file, offset, Math.min(chunk, size - offset));
  if (hash(b) !== index[offset / chunk]) throw Error('Invalid chunk');
  return b;
}

export async function checkHeadroom(root: string) {
  const d = await statfs(root);
  const peak = [...holds].reduce((n, h) => n + h.peak, 0);
  if (!(d.bavail * d.bsize - peak >= 3072 * MiB)) throw Error('Storage unavailable');
}
