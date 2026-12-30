import type { FastifyRequest, FastifyReply } from 'fastify';
import type { Db } from '../db.js';
import type { Declaration } from './experience-package.js';
import { randomUUID } from 'node:crypto';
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
 upload:base64=>call('POST','~files',{base64}),
 url:(id,thumbnail=false)=>'/_data/~files/'+id+(thumbnail?'/thumb':''),
 remove:id=>call('DELETE','~files/'+id)
};
`;

export async function data(
  db: Db,
  req: FastifyRequest,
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
      const encoded = (body as { base64?: string })?.base64;
      if (typeof encoded !== 'string' || encoded.length > 2800000) return bad();
      const bytes = Buffer.from(encoded, 'base64');
      if (!bytes.length || bytes.toString('base64') !== encoded) return bad();
      let thumb: Buffer;
      try {
        const input = sharp(bytes, { limitInputPixels: 16000000, pages: 1 });
        if (!['png', 'jpeg', 'gif', 'webp'].includes((await input.metadata()).format ?? '')) return bad();
        thumb = await input
          .rotate()
          .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
          .webp()
          .toBuffer();
      } catch {
        return bad();
      }
      const key = randomUUID();
      await db.query('INSERT INTO ' + ns + '.files VALUES($1,$2,$3,$4,$5)', [preview, actor, key, bytes, thumb]);
      return { id: key };
    }
    const where = ' FROM ' + ns + '.files WHERE preview=$1 AND actor=$2 AND id=$3';
    if (method === 'DELETE' && id && !variant)
      return (await db.query('DELETE' + where + ' RETURNING id', args)).rows[0] ?? missing();
    if (method !== 'GET' || !id || (variant && variant !== 'thumb')) return bad();
    const file = (
      await db.query<{ bytes: Uint8Array }>(
        'SELECT ' + (variant ? 'thumb' : 'original') + ' AS bytes' + where,
        args,
      )
    ).rows[0];
    if (!file) return missing();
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
