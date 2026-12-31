import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, lstatSync, readFileSync, realpathSync, statSync, statfsSync } from 'node:fs';
import { lstat, open, readdir, rm, statfs, mkdir } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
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
  let bytes = Math.max(4096, st.size, st.blocks * 512);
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
export const privatePg = () => process.env.ICE_APP_STORAGE === 'private-pg-v1';
// The issuer atomically replaces this file in a root-only writable directory.
// Boot time (including suspend) makes stale leases invalid after restart or reboot.
export function writeLease() {
  const path = process.env.ICE_APP_WRITE_LEASE;
  if (path === undefined && !privatePg()) return;
  try {
    if (path !== '/run/aidatastory-html-guard/lease' || realpathSync(path) !== path) throw Error();
    const dir = lstatSync(dirname(path)), file = lstatSync(path);
    if (!dir.isDirectory() || dir.uid !== 0 || (dir.mode & 0o7777) !== 0o755 ||
        !file.isFile() || file.uid !== 0 || (file.mode & 0o7777) !== 0o644 ||
        file.nlink !== 1 || file.size > 64) throw Error();
    const boot = readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim();
    const now = Number(readFileSync('/proc/uptime','utf8').split(' ')[0]) * 1000;
    const raw = readFileSync(path,'utf8');
    const expiry = Number(raw.slice(37,-1));
    if (uuid.test(boot) && raw === boot+' '+expiry+'\n' && Number.isSafeInteger(expiry) &&
        now >= 0 && expiry > now && expiry <= now + 12010) return;
  } catch {}
  throw Error('Experience writes suspended');
}
export function privateUrl() {
  const url = new URL(process.env.ICE_APP_DATA_URL ?? '');
  if (url.protocol !== 'postgresql:' || url.username !== 'ice_apps_runtime' || !url.hostname ||
      !/^\/[\w-]+$/.test(url.pathname) || url.search || url.hash ||
      process.env.ICE_APP_DATA !== 'postgres-v1' ||
      !process.env.ICE_APP_APPROVED?.split(',').every(pair =>
        pair.length === 101 && uuid.test(pair.slice(0,36)) && /^:[a-f0-9]{64}$/.test(pair.slice(36))))
    throw Error('Invalid private data configuration');
  return url.href;
}
const mounted = new Map<string,string>();
// Both variables absent selects the original shared-volume contract.
// Re-evaluate the device boundary on every write, including resumed chunks.
export function privateHost(root: string) {
  const { ICE_APP_STORAGE: mode, ICE_APP_HOST_ROOT: host } = process.env;
  if (!privatePg() && process.env.ICE_APP_DATA_URL !== undefined) throw Error('Unexpected data URL');
  if (mode === undefined && host === undefined) return;
  if (privatePg()) privateUrl();
  const mount = dirname(root);
  if ((!privatePg() && mode !== 'private-static-v1') || !host || !isAbsolute(host) || dirname(mount) !== host ||
      process.env.ICE_APP_ISOLATION !== 'sandbox-v1' || (!privatePg() && process.env.ICE_APP_DATA) ||
      (privatePg() && root !== join(host,'mnt','apps')) ||
      process.env.ICE_APP_ROOT !== root || realpathSync(root) !== root || realpathSync(host) !== host)
    throw Error('Invalid private storage configuration');
  const h = statSync(host), m = statSync(mount), r = statSync(root);
  if (!h.isDirectory() || !m.isDirectory() || !r.isDirectory() || h.dev === m.dev || m.dev !== r.dev ||
      (r.mode & 0o777) !== 0o700 || r.uid !== process.getuid?.())
    throw Error('Private storage unavailable');
  const disk = statfsSync(root);
  if (disk.type !== 0xef53 || !(disk.blocks > 0 && disk.bsize > 0 && disk.blocks * disk.bsize <= 1024 * MiB))
    throw Error('Unexpected private filesystem');
  if (privatePg()) {
    const identity = [root,h.dev,h.ino,m.dev,m.ino,r.ino].join(':');
    if (mounted.has(root) && mounted.get(root) !== identity) throw Error('Private mount changed');
    mounted.set(root,identity);
  }
  return host;
}

async function capacity(root: string, peak: number, space: typeof statfs, host?: string, beginning = 0) {
  writeLease();
  const d = await space(host ?? root);
  const available = (disk: typeof d) => {
    if (!Number.isSafeInteger(disk.bavail) || !Number.isSafeInteger(disk.bsize) || disk.bsize <= 0 ||
        !Number.isSafeInteger(disk.bavail * disk.bsize)) throw Error('Storage unavailable');
    return disk.bavail * disk.bsize - peak;
  };
  const free = available(d);
  if (free < 4096 * MiB) console.warn('Experience storage below warning threshold');
  if (free < 3072 * MiB) throw Error('Storage unavailable');
  if (!host) return;
  // Both sealed slots already allocated. Restore runs only after draining uploads.
  if (privatePg() && (free + peak < 4736 * MiB || !Number.isSafeInteger(d.ffree) || d.ffree < 65536))
    throw Error('Recovery reserve unavailable');
  const volume = await space(root);
  if (volume.type !== 0xef53 || !Number.isSafeInteger(volume.blocks) || volume.blocks < volume.bavail ||
      volume.blocks * volume.bsize > 1024 * MiB || !Number.isSafeInteger(volume.ffree) ||
      volume.ffree < 8192 + (beginning ? 5124 : 0) || volume.ffree > volume.files || !Number.isSafeInteger(volume.files) ||
      available(volume) < 128 * MiB + (beginning ? 2 * beginning - 6 * MiB : 0)) throw Error('Private storage unavailable');
}

async function stored(root: string, kind: Kind) {
  let used = 0;
  for (const name of await readdir(root)) {
    if (name === '.incoming') {
      if (privatePg()) {
        const dir = join(root,name), st = await lstat(dir);
        if (!st.isDirectory()) throw Error('Invalid staging area');
        used += Math.max(4096,st.blocks*512,st.size);
        for (const id of await readdir(dir))
          if (pending.get(id)?.path !== join(dir,id)) used += await tree(join(dir,id));
      }
      continue;
    }
    if (privatePg() || (name === '.files') === (kind === 'data')) used += await tree(join(root, name));
  }
  return used;
}

export async function checkPool(root: string) {
  if (!privatePg()) return;
  privateHost(root);
  if (await stored(root, 'static') > 512 * MiB) throw Error('Combined pool full');
  await checkHeadroom(root);
}

export async function checkStaged(root: string, stage: string, bytes: number) {
  // Count the actual pending tree, including deep directories, before rename.
  if (!privateHost(root)) return;
  if (await tree(stage) > bytes + 6 * MiB || await stored(root, 'static') > 512 * MiB)
    throw Error('Static pool full');
  await checkHeadroom(root);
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
    const host = privateHost(root);
    if (host && (holds.size || bytes > maxSize + 6 * MiB ||
        (kind === 'static' ? bytes <= 6 * MiB : !privatePg() || !db))) throw Error('Private storage busy or unsupported');
    const deleting = privatePg() && kind === 'data' && bytes === 0;
    let used = deleting ? 0 : await stored(root, kind);
    if (!deleting && kind === 'data' && db) {
      if (!privatePg()) used += await pgBytes(db);
      else if (await pgBytes(db) > 31 * MiB) throw Error('Relation budget exhausted');
    }
    // One incoming copy, one immutable copy, one backup plus metadata/WAL headroom.
    const hold = { kind, bytes, peak: bytes * 3 + 4 * MiB };
    let peak = hold.peak;
    for (const h of holds) {
      if (h.kind === kind) used += h.bytes;
      peak += h.peak;
    }
    if (!Number.isSafeInteger(bytes) || (!deleting && bytes <= 0) || !(used + bytes <= (host ? 512 : 1024) * MiB))
      throw Error('Storage unavailable');
    await capacity(root, peak, space, host, privatePg() && bytes <= 6 * MiB ? 0 : bytes);
    privateHost(root);
    writeLease();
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
  privateHost(u.root);
  await rm(u.path, { force: true });
  pending.delete(id);
  u.release();
}
export async function clean(root: string) {
  privateHost(root);
  const dir = join(root, '.incoming');
  if (privatePg()) {
    try {
      if (!(await lstat(dir)).isDirectory()) throw Error('Invalid staging area');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      return; // begin creates it only under a validated reservation
    }
  } else await mkdir(dir, { recursive: true, mode: 0o700 });
  for (const id of await readdir(dir)) {
    if (!uuid.test(id)) continue;
    const u = pending.get(id);
    if (!u) { privateHost(root); await rm(join(dir, id), { force: true }); }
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
    const release = await reserve(root, kind, size + (kind === 'static' || privatePg() ? 6 : 1) * MiB, db);
    const id = randomUUID(),
      path = join(root, '.incoming', id);
    const u = { path, root, owner, kind, size, used: 0, expires: Date.now() + 1800000, busy: true, release };
    pending.set(id, u);
    try {
      privateHost(root);
      writeLease();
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

export async function checkHeadroom(root: string, space = statfs) {
  const peak = [...holds].reduce((n, h) => n + h.peak, 0);
  await capacity(root, peak, space, privateHost(root));
  writeLease();
  privateHost(root);
}
