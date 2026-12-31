import { createReadStream } from 'node:fs';
import { mkdir, link, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { part, chunk, durable, fileHash } from './sandbox-storage.js';
import { check, root, sha } from './direct-core.js';
import { stage } from './direct-packages.js';

export type Item = { key: string; variant: string; bytes: number; sha256: string; chunks: string[] };
export type Store = {
  put: (item: Item, file: string) => Promise<void>;
  read: (item: Item, start: number, count: number) => Promise<Buffer>;
  remove: (item: Item) => Promise<void>;
};
function key(item: Item) {
  check(
    /^direct\/[a-f0-9-]{36}\/(?:preview|live)\/[a-f0-9]{64}\/[a-f0-9-]{36}\/(?:original|display|thumb)$/.test(
      item.key,
    ),
  );
  return item.key;
}
export async function describe(path: string, key: string, variant: string) {
  const bytes = (await stat(path)).size,
    chunks = [];
  for (let start = 0; start < bytes; start += chunk)
    chunks.push(sha(await part(path, start, Math.min(chunk, bytes - start))));
  return { key, variant, bytes, sha256: await fileHash(path), chunks };
}
export async function verified(store: Store, item: Item, start: number) {
  check(Number.isSafeInteger(start) && start >= 0 && start < item.bytes && start % chunk === 0);
  const size = Math.min(chunk, item.bytes - start),
    b = await store.read(item, start, size);
  check(b.length === size && sha(b) === item.chunks[start / chunk], 'OBJECT_DAMAGED', 503);
  return b;
}
export async function ensureObject(store: Store, item: Item, path: string) {
  try {
    await store.put(item, path);
  } catch (e) {
    // A prior attempt may have completed before its response was lost.
    if (
      !['EEXIST', 'FileAlreadyExists', 'ObjectAlreadyExists'].includes((e as any)?.code) &&
      (e as any)?.statusCode !== 409
    )
      throw e;
  }
  for (let start = 0; start < item.bytes; start += chunk) await verified(store, item, start);
}
export function local(): Store {
  const path = (i: Item) => join(root(), 'objects', key(i));
  return {
    async put(i, file) {
      const target = path(i);
      await mkdir(dirname(target), { recursive: true, mode: 0o700 });
      await durable(file);
      await link(file, target);
      await durable(dirname(target));
    },
    async read(i, start, count) {
      return part(path(i), start, count);
    },
    async remove(i) {
      await rm(path(i), { force: true });
      await durable(dirname(path(i)));
    },
  };
}
export function tos(client: any, bucket: string): Store {
  return {
    async put(i, file) {
      const body = createReadStream(file);
      try {
        await client.putObject({
          bucket,
          key: key(i),
          body,
          contentLength: i.bytes,
          acl: 'private',
          forbidOverwrite: true,
          contentType: 'application/octet-stream',
        });
      } finally {
        body.destroy();
      }
    },
    async read(i, start, count) {
      const {
        data: { content },
      } = await client.getObjectV2({
        bucket,
        key: key(i),
        dataType: 'stream',
        rangeStart: start,
        rangeEnd: start + count - 1,
      });
      const b = Buffer.alloc(count);
      let n = 0;
      for await (const piece of content) {
        check(n + piece.length <= count);
        b.set(piece, n);
        n += piece.length;
      }
      check(n === count);
      return b;
    },
    async remove(i) {
      await client.deleteObject({ bucket, key: key(i) });
    },
  };
}
export async function storage(): Promise<Store> {
  const {
    ICE_DIRECT_STORE: mode,
    ICE_DIRECT_BUCKET: bucket,
    ICE_DIRECT_REGION: region,
    ICE_DIRECT_ENDPOINT: endpoint,
    ICE_DIRECT_KEY: accessKeyId,
    ICE_DIRECT_SECRET: accessKeySecret,
  } = process.env;
  if (mode === 'local') return local();
  check(
    mode === 'tos' &&
      bucket &&
      bucket !== process.env.ADS_TOS_BUCKET &&
      region &&
      endpoint &&
      /^[a-z0-9.-]+\.volces\.com$/.test(endpoint) &&
      accessKeyId &&
      accessKeyId !== process.env.ADS_TOS_ACCESS_KEY &&
      accessKeySecret &&
      process.env.ICE_DIRECT_BUCKET_MODE === 'private-unversioned',
    'SERVICE_NOT_READY',
    503,
  );
  const { TosClient } = await import('@volcengine/tos-sdk');
  return tos(
    new TosClient({
      region,
      endpoint,
      accessKeyId,
      accessKeySecret,
      secure: true,
      maxRetryCount: 0,
      requestTimeout: 60000,
    }),
    bucket,
  );
}
export async function probe(id: string, owner: string, preview: boolean) {
  const store = await storage(),
    file = randomUUID(),
    path = stage('probe-' + file);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, file, { flag: 'wx', mode: 0o600 });
  const i = await describe(
    path,
    ['direct', id, preview ? 'preview' : 'live', sha(owner), file, 'original'].join('/'),
    'original',
  );
  try {
    await store.put(i, path);
    try {
      await verified(store, i, 0);
    } finally {
      await store.remove(i);
    }
  } finally {
    await rm(path, { force: true });
  }
}
