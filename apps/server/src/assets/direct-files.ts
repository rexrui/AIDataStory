import { createReadStream } from 'node:fs';
import { statfs, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { uuid } from './model.js';
import { attachmentType } from './experience-data.js';
import { chunk, MiB, part } from './sandbox-storage.js';
import {
  budget,
  canonical,
  check,
  Denied,
  lease,
  mainPool,
  ownerWriteLease,
  root,
  schema,
  type Tx,
} from './direct-core.js';
import { append, stage } from './direct-packages.js';
import {
  describe,
  ensureObject,
  objectKey,
  ownedKey,
  storage,
  verified,
  type Item,
  type OpenStore,
} from './direct-objects.js';
const path = (id: string, variant = 'original') => stage('file-' + id + '-' + variant);
const visible = (x: any) => x.state === 'active' || (x.state === 'pending' && x.expires_at > Date.now());
const info = (x: any) => ({
  id: x.id,
  mime: x.mime,
  name: x.name,
  bytes: x.bytes,
  version: x.version,
  sha256: x.objects[0].sha256,
});
const where = 'preview=$1 AND actor=$2 AND id=$3';

async function inspect(x: any, policy: any, asset: string, owner?: string) {
  const file = path(x.id);
  const scope = { owner, asset, preview: x.preview, actor: x.actor, id: x.id };
  const objects = [await describe(file, objectKey(scope, 'original'), 'original')];
  check(
    objects[0].bytes === x.bytes && canonical(objects[0].chunks) === canonical(x.parts),
    'DIGEST_MISMATCH',
  );
  try {
    if (x.mime.startsWith('image/')) {
      const options = { failOn: 'warning' as const, limitInputPixels: 64000000 };
      const meta = await sharp(file, options).metadata(),
        pages = meta.pages ?? 1;
      check(
        'image/' + meta.format === x.mime &&
          pages <= 200 &&
          (meta.format === 'gif' || pages === 1) &&
          meta.width! * meta.height! * pages <= (meta.format === 'gif' ? 64000000 : 32000000),
      );
      // Force full frame decoding even when the application requests no derivatives.
      await sharp(file, { ...options, animated: true }).stats();
      for (const variant of policy.variants) {
        const size = variant === 'thumb' ? 320 : 1200;
        const out = await sharp(file, options)
          .rotate()
          .resize(size, size, { fit: 'inside', withoutEnlargement: true })
          .webp()
          .toBuffer();
        check(out.length <= 4 * MiB);
        await writeFile(path(x.id, variant), out, { mode: 0o600, flush: true });
        objects.push(await describe(path(x.id, variant), objectKey(scope, variant), variant));
      }
    } else {
      const pdf = x.mime === 'application/pdf';
      const sample = pdf
        ? Buffer.concat([
            await part(file, 0, Math.min(x.bytes, 32)),
            await part(file, Math.max(0, x.bytes - 1024), Math.min(1024, x.bytes)),
          ])
        : Buffer.from('a');
      check(attachmentType(x.name, x.mime, sample) === x.mime);
      if (!pdf) {
        const decoder = new TextDecoder('utf8', { fatal: true });
        for await (const b of createReadStream(file))
          check(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(decoder.decode(b, { stream: true })));
        decoder.decode();
        check((await part(file, 0, Math.min(x.bytes, 5))).toString() !== '%PDF-');
      }
    }
  } catch {
    throw new Denied('INVALID_FILE');
  }
  return objects;
}
export async function fileTables(c: Tx, s: string) {
  await c.query(`CREATE TABLE ${s}.files(preview boolean,actor uuid,id uuid,policy text NOT NULL,name text NOT NULL,mime text NOT NULL,bytes int NOT NULL,reserved int NOT NULL,received int NOT NULL DEFAULT 0,state text NOT NULL DEFAULT 'uploading',objects jsonb NOT NULL DEFAULT '[]',version int NOT NULL DEFAULT 1,expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',protected_until timestamptz,operation_id uuid NOT NULL,parts jsonb NOT NULL DEFAULT '[]',PRIMARY KEY(preview,actor,id),UNIQUE(preview,actor,operation_id));
 CREATE TABLE ${s}.refs(preview boolean,actor uuid,collection text,id uuid,file_id uuid,field text,PRIMARY KEY(preview,actor,collection,id,file_id,field),FOREIGN KEY(preview,actor,file_id) REFERENCES ${s}.files(preview,actor,id),FOREIGN KEY(preview,actor,collection,id) REFERENCES ${s}.records(preview,actor,collection,id) ON DELETE CASCADE);
 GRANT SELECT,INSERT,DELETE ON ${s}.refs TO ice_runtime;
 GRANT SELECT,INSERT,UPDATE(received,state,objects,version,expires_at,reserved,parts) ON ${s}.files TO ice_runtime;
 GRANT SELECT ON ${s}.migrations TO ice_runtime`);
}
async function reserve(c: Tx, s: string, actor: string, preview: boolean, bytes: number) {
  const summaries = (
    await c.query(
      `SELECT DISTINCT r.asset_id FROM direct_revisions r
      JOIN direct_apps d ON d.asset_id=r.asset_id JOIN assets a ON a.id=r.asset_id
      WHERE r.spec->'manifest' ? 'files' AND ($1::uuid IS NULL OR (d.owner_id=$1 AND a.owner_id=$1))`,
      [mainPool() ? actor : null],
    )
  ).rows;
  let total = 0;
  for (const row of summaries) {
    const table = schema(row.asset_id);
    const stats = (
      await c.query(
        `SELECT sum(reserved) used,count(*) n,sum(reserved) FILTER(WHERE actor=$1) own,count(*) FILTER(WHERE actor=$1) mine,
 sum(reserved) FILTER(WHERE preview) draft,count(*) FILTER(WHERE preview) previews,count(*) FILTER(WHERE state IN ('uploading','prepared')) inflight FROM ${table}.files`,
        [actor],
      )
    ).rows[0];
    total += +stats.used;
    if (table === s)
      check(
        +stats.used + bytes <= 512 * MiB &&
          +stats.n < 500 &&
          +stats.own + bytes <= 384 * MiB &&
          +stats.mine < 400 &&
          +stats.inflight < 8 &&
          (!preview || (+stats.draft + bytes <= 64 * MiB && +stats.previews < 50)),
        'QUOTA_EXCEEDED',
      );
  }
  const disk = await statfs(root());
  check(total + bytes <= 1024 * MiB && disk.bavail * disk.bsize >= bytes + 256 * MiB, 'QUOTA_EXCEEDED');
  if (total + bytes >= 819.2 * MiB) console.warn('Direct object budget >=80%');
}
const fields = new Map<string, string[]>([
  ['fileBegin', ['policy', 'name', 'operationId', 'mime', 'bytes']],
  ['filePart', ['id', 'offset', 'data', 'sha256']],
  ['filePrepare', ['id', 'parts']],
  ['fileFinish', ['id', 'parts']],
  ['fileCancel', ['id']],
  ['fileRemove', ['id', 'ifVersion']],
  ['fileStat', ['id']],
  ['fileRead', ['id', 'variant', 'offset']],
]);

export async function files(c: Tx, a: any, preview: boolean, r: any, direct?: OpenStore) {
  const policies = a.spec.manifest.files,
    s = schema(a.asset_id),
    actor = a.actor;
  check(policies, 'SCOPE_REQUIRED', 403);
  const owner = mainPool() ? a.owner_id : undefined;
  if (mainPool()) check(direct && owner === actor, 'SERVICE_NOT_READY', 503);
  const allowed = fields.get(r.op);
  check(allowed && Object.keys(r).every((k) => k === 'op' || allowed.includes(k)));
  const args = [preview, actor, r.id];
  if (r.op === 'fileBegin') {
    await lease(c, a.backup_until, s, true);
    check(typeof r.policy === 'string' && Object.hasOwn(policies, r.policy) && uuid.test(r.operationId));
    const policy = policies[r.policy];
    check(
      policy.accept.includes(r.mime) &&
        typeof r.name === 'string' &&
        Buffer.byteLength(r.name) <= 150 &&
        /^[\p{L}\p{N}_-][\p{L}\p{N}_ .()-]*$/u.test(r.name),
      'INVALID_FILE',
    );
    check(Number.isSafeInteger(r.bytes) && r.bytes > 0 && r.bytes <= policy.maxBytes, 'QUOTA_EXCEEDED');
    const prior = (
      await c.query(`SELECT * FROM ${s}.files WHERE preview=$1 AND actor=$2 AND operation_id=$3`, [
        preview,
        actor,
        r.operationId,
      ])
    ).rows[0];
    if (prior) {
      check(
        prior.bytes === r.bytes &&
          prior.name === r.name &&
          prior.mime === r.mime &&
          prior.policy === r.policy &&
          prior.state !== 'deleted',
        'OPERATION_CONFLICT',
        409,
      );
      return { id: prior.id, offset: prior.received, parts: prior.parts };
    }
    const reserved = r.bytes + policy.variants.length * 4 * MiB;
    await reserve(c, s, actor, preview, reserved);
    const id = randomUUID();
    await c.query(
      `INSERT INTO ${s}.files(preview,actor,id,policy,name,mime,bytes,reserved,operation_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [preview, actor, id, r.policy, r.name, r.mime, r.bytes, reserved, r.operationId],
    );
    return { id, offset: 0, parts: [] };
  }
  check(typeof r.id === 'string' && uuid.test(r.id));
  const x = (await c.query(`SELECT * FROM ${s}.files WHERE ${where} FOR UPDATE`, args)).rows[0];
  check(x && Object.hasOwn(policies, x.policy), 'NOT_FOUND', 404);
  const scope = { owner, asset: a.asset_id, preview, actor, id: r.id };
  for (const item of x.objects) ownedKey(scope, item);
  if (r.op === 'fileStat' || r.op === 'fileRead') {
    check(visible(x), 'NOT_FOUND', 404);
    if (r.op === 'fileStat') return info(x);
    const i = x.objects.find((i: Item) => i.variant === r.variant);
    check(i, 'NOT_FOUND', 404);
    const bytes = await verified((await storage(process.env, direct))(scope), i, r.offset);
    return {
      data: bytes.toString('base64'),
      more: r.offset + bytes.length < i.bytes,
      mime: i.variant === 'original' ? x.mime : 'image/webp',
      name: x.name,
    };
  }
  await lease(c, a.backup_until, s, true);
  if (r.op === 'fileCancel' || r.op === 'fileRemove') {
    if (r.op === 'fileCancel') check(['uploading', 'prepared'].includes(x.state), 'OPERATION_CONFLICT', 409);
    else {
      check(visible(x) && x.version === r.ifVersion, 'VERSION_CONFLICT', 409);
      check(
        !(await c.query(`SELECT 1 FROM ${s}.refs WHERE preview=$1 AND actor=$2 AND file_id=$3`, args))
          .rowCount,
        'FILE_IN_USE',
        409,
      );
    }
    await c.query(
      `UPDATE ${s}.files SET state='deleted',version=version+1,expires_at=now()+interval '7 days' WHERE ${where}`,
      args,
    );
    return true;
  }
  if (r.op === 'filePart') {
    check(x.state === 'uploading' && x.expires_at > Date.now());
    const received = await append(path(x.id), r, x.bytes, x.received);
    if (x.received < received)
      await c.query(
        `UPDATE ${s}.files SET received=$4,parts=parts||jsonb_build_array($5::text) WHERE ${where}`,
        [...args, received, r.sha256],
      );
    return { offset: received };
  }
  check(
    ['filePrepare', 'fileFinish'].includes(r.op) &&
      x.received === x.bytes &&
      canonical(x.parts) === canonical(r.parts),
    'DIGEST_MISMATCH',
  );
  if (visible(x)) return info(x);
  check(x.expires_at > Date.now() && ['uploading', 'prepared'].includes(x.state));
  if (r.op === 'filePrepare') {
    if (x.state === 'uploading') {
      const objects = await inspect(x, policies[x.policy], a.asset_id, owner);
      await c.query(`UPDATE ${s}.files SET state='prepared',objects=$4,reserved=$5 WHERE ${where}`, [
        ...args,
        JSON.stringify(objects),
        objects.reduce((n, i) => n + i.bytes, 0),
      ]);
    }
    return true;
  }
  check(x.state === 'prepared');
  const store = (await storage(process.env, direct))(scope);
  for (const i of x.objects) {
    ownerWriteLease(c);
    await ensureObject(store, i, path(x.id, i.variant));
  }
  await c.query(
    `UPDATE ${s}.files SET state='pending',expires_at=now()+interval '24 hours' WHERE ${where}`,
    args,
  );
  await budget(c, s);
  return info(x);
}
export async function references(c: Tx, s: string, args: any[], value: any) {
  const model = (await c.query(`SELECT model FROM ${s}.migrations ORDER BY version DESC LIMIT 1`)).rows[0]
    .model;
  const fields = model.data.collections[args[2]].fields;
  await c.query(`DELETE FROM ${s}.refs WHERE preview=$1 AND actor=$2 AND collection=$3 AND id=$4`, args);
  for (const [field, f] of Object.entries<any>(fields)) {
    if (!['file', 'files'].includes(f.type) || value[field] == null) continue;
    for (const id of f.type === 'file' ? [value[field]] : value[field]) {
      const fileArgs = [...args.slice(0, 2), id];
      const x = (await c.query(`SELECT * FROM ${s}.files WHERE ${where} FOR UPDATE`, fileArgs)).rows[0];
      check(x && visible(x) && x.policy === f.policy, 'INVALID_REFERENCE');
      await c.query(`UPDATE ${s}.files SET state='active' WHERE ${where}`, fileArgs);
      await c.query(
        `INSERT INTO ${s}.refs(preview,actor,collection,id,file_id,field) VALUES($1,$2,$3,$4,$5,$6)`,
        [...args, id, field],
      );
    }
  }
}
export async function clearStage(id: string) {
  check(typeof id === 'string' && uuid.test(id));
  for (const variant of ['original', 'thumb', 'display']) await rm(path(id, variant), { force: true });
}
