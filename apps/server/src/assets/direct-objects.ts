import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { mkdir, link, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { part, chunk, durable, fileHash } from './sandbox-storage.js';
import { check, mainPool, root, sha } from './direct-core.js';
import { uuid } from './model.js';
import type { TosClient, ACLType } from '@volcengine/tos-sdk';
import { stage } from './direct-packages.js';

export type Item = { key: string; variant: string; bytes: number; sha256: string; chunks: string[] };
export type Store = {
  put: (item: Item, file: string) => Promise<void>;
  read: (item: Item, start: number, count: number) => Promise<Buffer>;
  remove: (item: Item) => Promise<void>;
};
export type Scope = { owner?: string; asset: string; preview: boolean; actor: string; id: string };
export type OpenStore = (scope: Scope) => Store;
export function objectKey({ owner, asset, preview, actor, id }: Scope, variant: string) {
  check(
    [asset, actor, id].every((v) => typeof v === 'string' && uuid.test(v)) &&
      typeof preview === 'boolean' &&
      ['original', 'display', 'thumb'].includes(variant),
    'OBJECT_DAMAGED',
    503,
  );
  if (owner !== undefined) check(owner === actor, 'OBJECT_DAMAGED', 503);
  const prefix = owner === undefined ? ['direct'] : ['direct', 'personal', sha(owner)];
  return [...prefix, asset, preview ? 'preview' : 'live', sha(actor), id, variant].join('/');
}
export function ownedKey(scope: Scope, item: Item) {
  const expected = objectKey(scope, item.variant);
  check(item.key === expected, 'OBJECT_DAMAGED', 503);
  return expected;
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
function local(scope: Scope): Store {
  const path = (i: Item) => join(root(), 'objects', ownedKey(scope, i));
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
export function tos(client: TosClient, bucket: string, scope: Scope): Store {
  return {
    async put(i, file) {
      const key = ownedKey(scope, i);
      const body = createReadStream(file);
      try {
        // A conflict can be returned before the SDK starts consuming the stream.
        await once(body, 'open');
        await client.putObject({
          bucket,
          key,
          body,
          contentLength: i.bytes,
          acl: 'private' as ACLType.ACLPrivate,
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
        key: ownedKey(scope, i),
        dataType: 'stream',
        rangeStart: start,
        rangeEnd: start + count - 1,
      });
      const b = Buffer.alloc(count);
      let n = 0;
      for await (const piece of content) {
        check(Buffer.isBuffer(piece) && n + piece.length <= count);
        b.set(piece, n);
        n += piece.length;
      }
      check(n === count);
      return b;
    },
    async remove(i) {
      await client.deleteObject({ bucket, key: ownedKey(scope, i) });
    },
  };
}
// This capability shares the attachment client, never its raw keys or arbitrary paths.
export function personalTos(client: TosClient, bucket: string, owner: string): OpenStore {
  return (scope) => {
    check(uuid.test(owner) && scope.owner === owner && scope.actor === owner, 'NOT_FOUND', 404);
    return tos(client, bucket, { ...scope });
  };
}
export async function storage(env: NodeJS.ProcessEnv = process.env, direct?: OpenStore): Promise<OpenStore> {
  if (env.ICE_DIRECT_MAIN_POOL === '1') {
    check(direct && uuid.test(env.ICE_DIRECT_OWNER_ID ?? ''), 'SERVICE_NOT_READY', 503);
    return direct;
  }
  const {
    ICE_DIRECT_STORE: mode,
    ICE_DIRECT_BUCKET: bucket,
    ICE_DIRECT_REGION: region,
    ICE_DIRECT_ENDPOINT: endpoint,
    ICE_DIRECT_KEY: accessKeyId,
    ICE_DIRECT_SECRET: accessKeySecret,
    ICE_DIRECT_ISOLATION: isolation = 'dedicated',
  } = env;
  if (mode === 'local') return local;
  const shared = isolation === 'shared-prefix';
  check(
    mode === 'tos' &&
      bucket &&
      /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket) &&
      (shared
        ? (!env.ADS_TOS_BUCKET || bucket === env.ADS_TOS_BUCKET) &&
          env.ICE_DIRECT_POLICY_APPROVAL ===
            sha(
              JSON.stringify([
                'shared-prefix-v1',
                bucket,
                region,
                endpoint,
                accessKeyId,
                'direct/',
                'private-unversioned',
              ]),
            )
        : isolation === 'dedicated' && bucket !== env.ADS_TOS_BUCKET) &&
      region &&
      endpoint &&
      /^[a-z0-9.-]+\.volces\.com$/.test(endpoint) &&
      accessKeyId &&
      accessKeyId.trim() === accessKeyId &&
      accessKeyId !== env.ADS_TOS_ACCESS_KEY &&
      accessKeySecret &&
      accessKeySecret.trim() === accessKeySecret &&
      accessKeySecret !== env.ADS_TOS_SECRET_KEY &&
      env.ICE_DIRECT_BUCKET_MODE === 'private-unversioned',
    'SERVICE_NOT_READY',
    503,
  );
  const { TosClient } = await import('@volcengine/tos-sdk');
  const client = new TosClient({
    region,
    endpoint,
    accessKeyId,
    accessKeySecret,
    secure: true,
    maxRetryCount: 0,
    requestTimeout: 60000,
  });
  return (scope) => tos(client, bucket, scope);
}
export async function probe(id: string, owner: string, preview: boolean, direct?: OpenStore) {
  const file = randomUUID(),
    scope = { owner: mainPool() ? owner : undefined, asset: id, actor: owner, preview, id: file },
    store = (await storage(process.env, direct))(scope),
    path = stage('probe-' + file);
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await writeFile(path, file, { flag: 'wx', mode: 0o600 });
  const i = await describe(path, objectKey(scope, 'original'), 'original');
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
