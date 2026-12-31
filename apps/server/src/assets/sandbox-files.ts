import type { FastifyReply } from 'fastify';
import { createReadStream } from 'node:fs';
import { mkdir, link } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import sharp from 'sharp';
import type { Db } from '../db.js';
import { uuid } from './model.js';
import { attachmentType } from './experience-data.js';
import { valid, exact } from './sandbox-contract.js';
import {
  chunk,
  MiB,
  part,
  hash,
  completed,
  transfer,
  durable,
  fileHash,
  checkedPart,
  checkHeadroom,
  privateHost,
  writeLease,
} from './sandbox-storage.js';
import { binary } from './sandbox-routes.js';

// V3 UTF-8, PDF and raster originals never begin with a NUL. The reserved
// marker is followed by the decimal length and SHA-256 of a private file.
function reference(original: Buffer) {
  if (original[0] !== 0) return;
  const match = /^\0v31:(\d{1,9}):([a-f0-9]{64})$/.exec(original.toString());
  if (!match) throw Error('Invalid reference');
  return { size: Number(match[1]), sha256: match[2] };
}
async function checkFile(path: string, size: number, name: unknown, type: unknown) {
  if (name === undefined && type === undefined) {
    const input = sharp(path, { limitInputPixels: 16000000, pages: 1 });
    if (!['png', 'jpeg', 'gif', 'webp'].includes((await input.metadata()).format ?? '')) throw Error();
    const thumb = await input
      .rotate()
      .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
      .webp()
      .toBuffer();
    return { thumb, mime: null };
  }
  const first = await part(path, 0, Math.min(32, size));
  const pdf = first.subarray(0, 5).toString() === '%PDF-';
  const sample = pdf
    ? Buffer.concat([first, await part(path, Math.max(0, size - 1024), Math.min(1024, size))])
    : Buffer.from('a');
  const mime = attachmentType(name, type, sample);
  if (!mime || pdf !== (mime === 'application/pdf')) throw Error();
  if (!pdf) {
    const decoder = new TextDecoder('utf8', { fatal: true });
    for await (const b of createReadStream(path)) {
      if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(decoder.decode(b, { stream: true }))) throw Error();
    }
    decoder.decode();
  }
  return { mime, thumb: null };
}
export async function fileOperation(
  db: Db,
  reply: FastifyReply,
  root: string,
  asset: string,
  preview: boolean,
  actor: string,
  owner: string,
  r: any,
) {
  const table = 'ice_' + asset.replaceAll('-', '') + '.files',
    dir = join(root, '.files');
  const where = ' WHERE preview=$1 AND actor=$2 AND id=$3';
  const args = [preview, actor, r.id];
  if (['begin', 'part', 'cancel'].includes(r.op)) {
    if (
      !(r.op === 'begin'
        ? exact(r, ['op', 'size'])
        : r.op === 'cancel'
          ? exact(r, ['op', 'upload'])
          : exact(r, ['op', 'upload', 'offset', 'data', 'sha256']))
    )
      throw Error();
    return transfer(root, owner, 'data', r, db);
  }
  if (r.op === 'finish' || r.op === 'upload') {
    let upload = r.upload;
    if (r.op === 'upload') {
      if (!valid(r) || r.op !== 'upload') throw Error();
      const bytes = Buffer.from(r.base64, 'base64');
      if (!bytes.length || bytes.toString('base64') !== r.base64) throw Error();
      upload = (await transfer(root, owner, 'data', { op: 'begin', size: bytes.length }, db)).upload;
      const sha256 = hash(bytes);
      try {
        await transfer(root, owner, 'data', { op: 'part', upload, offset: 0, data: r.base64, sha256 });
      } catch (e) {
        await transfer(root, owner, 'data', { op: 'cancel', upload }).catch(()=>{});
        throw e;
      }
      r = { op: 'finish', upload, parts: [sha256], name: r.name, type: r.type };
    }
    if (
      !Array.isArray(r.parts) ||
      Object.keys(r).some((k) => !['op', 'upload', 'parts', 'name', 'type'].includes(k))
    )
      throw Error();
    const u = completed(root, owner, 'data', upload);
    try {
      if (r.parts.length !== Math.ceil(u.size / chunk)) throw Error();
      for (let i = 0; i < r.parts.length; i++)
        if ((await fileHash(u.path, i * chunk, Math.min((i + 1) * chunk, u.size) - 1)) !== r.parts[i])
          throw Error();
      const sha256 = await fileHash(u.path);
      const { mime, thumb } = await checkFile(u.path, u.size, r.name, r.type || undefined);
      const id = randomUUID();
      if (!db.serialized) throw Error();
      const saved = await db.serialized('files:' + table + ':' + preview + ':' + actor, async (tx) => {
        const rows = (
          await tx.query<{ size: number; marker: Uint8Array; thumb: number }>(
            'SELECT octet_length(original) AS size,substring(original from 1 for 96) AS marker,coalesce(octet_length(thumb),0) AS thumb FROM ' +
              table +
              ' WHERE preview=$1 AND actor=$2',
            [preview, actor],
          )
        ).rows;
        const used = rows.reduce(
          (sum, row) => sum + (reference(Buffer.from(row.marker))?.size ?? Number(row.size)) + Number(row.thumb),
          0,
        );
        if (rows.length >= 500 || used + u.size + (thumb?.length ?? 0) > 512 * MiB) return false;
        await checkHeadroom(root);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await durable(u.path);
        privateHost(root);
        writeLease();
        await link(u.path, join(dir, id));
        await durable(dir);
        await durable(root);
        const ref = Buffer.from('\0v31:' + u.size + ':' + sha256);
        await tx.query(
          'INSERT INTO ' + table + ' (preview,actor,id,original,thumb,filename,mime) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [preview, actor, id, ref, thumb, r.name ?? null, mime],
        );
        return true;
      });
      if (!saved) return reply.code(413).send({ error: 'FILE_QUOTA_EXCEEDED' });
      return { id, size: u.size, sha256, ...(mime ? { type: mime, name: r.name } : {}) };
    } finally {
      await u.close();
    }
  }
  if (typeof r.id !== 'string' || !uuid.test(r.id)) throw Error();
  if (r.op === 'removeFile' && valid(r))
    return (
      (await db.query('DELETE FROM ' + table + where + ' RETURNING id', args)).rows[0] ?? reply.code(404).send()
    );
  const thumb = r.op === 'thumbnail',
    offset = thumb ? 0 : r.offset;
  if (
    thumb
      ? !valid(r)
      : r.op !== 'download' ||
        !exact(r, ['op', 'id', 'offset']) ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        offset % chunk
  )
    throw Error();
  const row = (
    await db.query<{ bytes: Uint8Array; filename: string }>(
      'SELECT ' + (thumb ? 'thumb' : 'original') + ' AS bytes,filename FROM ' + table + where,
      args,
    )
  ).rows[0];
  if (!row?.bytes) return reply.code(404).send();
  const bytes = Buffer.from(row.bytes);
  const ref = thumb ? undefined : reference(bytes);
  if (row.filename) reply.header('x-ice-name', encodeURIComponent(row.filename));
  if (!ref) {
    if (offset) throw Error();
    return binary(reply, bytes, false);
  }
  const path = join(dir, r.id);

  return binary(reply, await checkedPart(path, ref.sha256, ref.size, offset), offset + chunk < ref.size);
}
