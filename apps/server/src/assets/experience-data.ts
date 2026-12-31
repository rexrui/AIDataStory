import type { FastifyRequest, FastifyReply } from 'fastify';
import type { Db } from '../db.js';
import type { Declaration } from './experience-package.js';
import { randomUUID } from 'node:crypto';
import { isUtf8 } from 'node:buffer';
import sharp from 'sharp';
import { uuid } from './model.js';

export const sdk = String.raw`
async function call(method,path,body) {
 const response=await fetch('/_data/'+path,{method,credentials:'same-origin',
  headers:{'x-ice-app':'1',...(body===undefined?{}:{'content-type':'application/json'})},
  body:body===undefined?undefined:JSON.stringify(body)});
 if(!response.ok)throw Error('IceBlue '+response.status);
 return response.json();
}
export const collection=name=>({
 list:(limit=20,after='')=>call('GET',name+'?limit='+limit+'&after='+encodeURIComponent(after)),
 get:id=>call('GET',name+'/'+id),
 create:value=>call('POST',name,value),
 update:(id,value)=>call('PATCH',name+'/'+id,value),
 remove:id=>call('DELETE',name+'/'+id)
});
export const files={
 upload:(base64,name,type)=>call('POST','~files',{base64,name,type}),
 url:(id,thumbnail=false)=>'/_data/~files/'+id+(thumbnail?'/thumb':''),
 remove:id=>call('DELETE','~files/'+id)
};
`;

const attachmentTypes = new Map([
  ['txt', 'text/plain'],
  ['md', 'text/markdown'],
  ['csv', 'text/csv'],
  ['pdf', 'application/pdf'],
]);

export function attachmentType(name: unknown, declared: unknown, bytes: Buffer) {
  if (typeof name !== 'string' || Buffer.byteLength(name) > 150 ||
      !/^[\p{L}\p{N}_-][\p{L}\p{N}_ .()-]*\.[a-z]+$/iu.test(name) ||
      /^(con|prn|aux|nul|com\d|lpt\d) *\./i.test(name)) return;
  const type = attachmentTypes.get(name.slice(name.lastIndexOf('.') + 1).toLowerCase());
  if (!type || (declared !== undefined && declared !== type)) return;
  const pdf = bytes.subarray(0, 5).toString() === '%PDF-';
  if (type === 'application/pdf') {
    if (!pdf || !/^%PDF-(1\.[0-7]|2\.0)[\r\n]/.test(bytes.subarray(0, 10).toString()) ||
        !/%%EOF[\t\r\n ]*$/.test(bytes.subarray(-1024).toString())) return;
  } else if (pdf || !isUtf8(bytes) || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(bytes.toString())) return;
  return type;
}

export async function data(
  db: Db,
  req: Pick<FastifyRequest, 'headers' | 'method' | 'body' | 'query'>,
  reply: FastifyReply,
  path: string,
  asset: string,
  actor: string,
  preview: boolean,
  schema: Declaration,
) {
  const bad = () => reply.code(400).send({ error: 'INVALID_ARGUMENT' });
  const missing = () => reply.code(404).send({ error: 'NOT_FOUND' });
  const { method, body } = req;
  if (
    method !== 'GET' &&
    (req.headers.origin !== 'https://' + req.headers.host || req.headers['x-ice-app'] !== '1')
  )
    return reply.code(403).send();
  const parts = path.split('/'),
    [collection, id, variant] = parts;
  if (!uuid.test(asset) || parts.length > 3 || (parts.length >= 2 && !uuid.test(id))) return bad();
  // Only database-issued UUIDs enter the identifier. User keys are parameters.
  const ns = 'ice_' + asset.replaceAll('-', '');
  if (collection === '~files') {
    const args = [preview, actor, id];
    if (method === 'POST' && !id) {
      const { base64: encoded, name, type } = (body ?? {}) as Record<string, unknown>;
      if (typeof encoded !== 'string' || encoded.length > 2800000) return bad();
      const bytes = Buffer.from(encoded, 'base64');
      if (!bytes.length || bytes.toString('base64') !== encoded) return bad();
      let thumb: Buffer | null = null;
      let mime: string | undefined;
      if (name !== undefined || type !== undefined) {
        mime = attachmentType(name, type, bytes);
        if (!mime) return bad();
      } else {
        try {
          const input = sharp(bytes, { limitInputPixels: 16000000, pages: 1 });
          if (!['png', 'jpeg', 'gif', 'webp'].includes((await input.metadata()).format ?? '')) return bad();
          thumb = await input.rotate().resize(320, 320, { fit: 'inside', withoutEnlargement: true }).webp().toBuffer();
        } catch {
          return bad();
        }
      }
      const key = randomUUID();
      if (!db.serialized) return reply.code(503).send();
      const saved = await db.serialized('files:' + ns + ':' + preview + ':' + actor, async tx => {
        const usage = await tx.query<{ count: number; size: number }>(
          'SELECT count(*) AS count, sum(octet_length(original)+coalesce(octet_length(thumb),0)) AS size FROM ' +
          ns + '.files WHERE preview=$1 AND actor=$2', [preview, actor],
        );
        const { count, size } = usage.rows[0];
        if (Number(count) >= 100 || Number(size) + bytes.length + (thumb?.length ?? 0) > 20 * 1024 * 1024)
          return false;
        await tx.query('INSERT INTO ' + ns +
          '.files(preview,actor,id,original,thumb,filename,mime) VALUES($1,$2,$3,$4,$5,$6,$7)',
          [preview, actor, key, bytes, thumb, name ?? null, mime ?? null]);
        return true;
      });
      if (!saved) return reply.code(413).send({ error: 'FILE_QUOTA_EXCEEDED' });
      return mime ? { id: key, name, type: mime, size: bytes.length } : { id: key };
    }
    const where = ' FROM ' + ns + '.files WHERE preview=$1 AND actor=$2 AND id=$3';
    if (method === 'DELETE' && id && !variant)
      return (await db.query('DELETE' + where + ' RETURNING id', args)).rows[0] ?? missing();
    if (method !== 'GET' || !id || (variant && variant !== 'thumb')) return bad();
    const file = (
      await db.query<{ bytes: Uint8Array | null; filename: string | null; mime: string | null }>(
        'SELECT ' + (variant ? 'thumb' : 'original') + ' AS bytes,filename,mime' + where,
        args,
      )
    ).rows[0];
    if (!file?.bytes) return missing();
    if (file.filename && file.mime) {
      const filename = encodeURIComponent(file.filename).replaceAll('(', '%28').replaceAll(')', '%29');
      return reply.header('content-disposition', "attachment; filename*=UTF-8''" + filename)
        .header('x-content-type-options', 'nosniff').type(file.mime).send(Buffer.from(file.bytes));
    }
    if (!variant) reply.header('content-disposition', 'attachment');
    return reply.type(variant ? 'image/webp' : 'application/octet-stream').send(Buffer.from(file.bytes));
  }
  if (!Object.hasOwn(schema, collection) || parts.length > 2) return bad();
  const fields = schema[collection];
  const table = ns + '.records',
    where = ' WHERE preview=$1 AND actor=$2 AND collection=$3';
  const args = [preview, actor, collection];
  const project = (r: { id: string; value: Record<string, unknown> }) => ({
    id: r.id,
    value: Object.fromEntries(Object.entries(r.value).filter(([key]) => Object.hasOwn(fields, key))),
  });
  type Row = Parameters<typeof project>[0];
  if (method === 'GET' && !id) {
    const { limit = '20', after = '' } = req.query as Record<string, string>;
    if (
      typeof limit !== 'string' ||
      typeof after !== 'string' ||
      !/^([1-9][0-9]?|100)$/.test(limit) ||
      (after && !uuid.test(after))
    )
      return bad();
    const { rows } = await db.query<Row>(
      'SELECT id,value FROM ' + table + where + ' AND id>$4 ORDER BY id LIMIT $5',
      [...args, after || '00000000-0000-0000-0000-000000000000', Number(limit) + 1],
    );
    const items = rows.slice(0, Number(limit)).map(project);
    return { items, next_cursor: rows.length > items.length ? items.at(-1)?.id : null };
  }
  const byId = where + ' AND id=$4';
  if (method === 'DELETE' && id)
    return (await db.query('DELETE FROM ' + table + byId + ' RETURNING id', [...args, id])).rows[0] ?? missing();
  if (method === 'GET' && id) {
    const row = (await db.query<Row>('SELECT id,value FROM ' + table + byId, [...args, id])).rows[0];
    return row ? project(row) : missing();
  }
  if (
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body) ||
    !Object.keys(body).length ||
    Buffer.byteLength(JSON.stringify(body)) > 32768 ||
    Object.entries(body).some(
      ([k, v]) =>
        !Object.hasOwn(fields, k) || typeof v !== fields[k] || (typeof v === 'number' && !Number.isFinite(v)),
    )
  )
    return bad();
  const sql =
    method === 'POST' && !id
      ? 'INSERT INTO ' + table + ' VALUES($1,$2,$3,$4,$5)'
      : method === 'PATCH' && id
        ? 'UPDATE ' + table + ' SET value=value || $5::jsonb' + byId
        : null;
  if (!sql) return bad();
  const row = (
    await db.query<Row>(sql + ' RETURNING id,value', [...args, id || randomUUID(), JSON.stringify(body)])
  ).rows[0];
  return row ? project(row) : missing();
}
