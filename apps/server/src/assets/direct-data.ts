import { references } from './direct-files.js';
import { randomUUID } from 'node:crypto';
import { uuid } from './model.js';
import { mainPool, budget, canonical, check, lease, schema, sha, type Tx } from './direct-core.js';
const object = (v: any) => v && typeof v === 'object' && !Array.isArray(v);
function project(row: any, fields: any) {
  if (!row) return null;
  const value: Record<string, unknown> = {};
  for (const [k, f] of Object.entries<any>(fields))
    if (Object.hasOwn(row.value, k) || f.default !== undefined) value[k] = row.value[k] ?? f.default;
  return { id: row.id, version: Number(row.row_version), value };
}
function validate(fields: any, input: any, old: any) {
  check(object(input) && Object.keys(input).every((k) => Object.hasOwn(fields, k)));
  const value = { ...old, ...input };
  for (const [k, f] of Object.entries<any>(fields)) {
    if (!Object.hasOwn(value, k) && f.default !== undefined) value[k] = f.default;
    const v = value[k];
    if (v === undefined && !f.required) continue;
    if (['file', 'files'].includes(f.type)) {
      if (v === null && !f.required) {
        delete value[k];
        continue;
      }
      const ids = f.type === 'file' ? [v] : v;
      check(
        Array.isArray(ids) &&
          (!f.required || ids.length > 0) &&
          ids.length <= (f.maxItems ?? 1) &&
          new Set(ids).size === ids.length &&
          ids.every((id) => typeof id === 'string' && uuid.test(id)),
        'INVALID_REFERENCE',
      );
      continue;
    }
    check(
      typeof v === f.type &&
        (f.type !== 'number' || Number.isFinite(v)) &&
        (f.type !== 'string' || v.length <= (f.maxLength ?? 32768)),
    );
  }
  check(Buffer.byteLength(JSON.stringify(value)) <= 32768, 'QUOTA_EXCEEDED');
  return value;
}
export async function data(c: Tx, a: any, actor: string, preview: boolean, r: any) {
  const s = schema(a.asset_id),
    collections = a.spec.manifest.data.collections;
  const base = [preview, actor];
  const locate = (name: string) => {
    check(typeof name === 'string' && Object.hasOwn(collections, name));
    return collections[name];
  };
  const cond = 'preview=$1 AND actor=$2 AND collection=$3';
  if (r.op === 'list' || r.op === 'get') {
    const col = locate(r.collection),
      args: any[] = [...base, r.collection];
    if (r.op === 'get') {
      check(uuid.test(r.id));
      return project(
        (await c.query(`SELECT * FROM ${s}.records WHERE ${cond} AND id=$4`, [...args, r.id])).rows[0],
        col.fields,
      );
    }
    check(Number.isInteger(r.limit) && r.limit > 0 && r.limit <= 100);
    const where = r.where ?? {},
      keys = Object.keys(where).sort();
    check(
      object(where) &&
        (!keys.length ||
          [...(col.indexes ?? []), ...(col.uniqueIndexes ?? [])].some(
            (x: string[]) => canonical([...x].sort()) === canonical(keys),
          )),
    );
    let filter = '';
    for (const k of keys) {
      const f = col.fields[k];
      check(typeof where[k] === f.type);
      args.push(JSON.stringify(where[k]));
      filter += ` AND (value->'${k}'=$${args.length}::jsonb${f.default === where[k] ? ` OR NOT(value ? '${k}')` : ''})`;
    }
    const token = (id: string) => id + '.' + sha(canonical([s, ...base, r.collection, where, id]));
    if (r.after) {
      const id = String(r.after).slice(0, 36);
      check(uuid.test(id) && token(id) === r.after);
      filter += ' AND id>$' + args.push(id);
    }
    const rows = (
      await c.query(
        `SELECT * FROM ${s}.records WHERE ${cond}${filter} ORDER BY id LIMIT ${r.limit + 1}`,
        args,
      )
    ).rows;
    return {
      items: rows.slice(0, r.limit).map((row) => project(row, col.fields)),
      after: rows.length > r.limit ? token(rows[r.limit - 1].id) : '',
    };
  }
  check(uuid.test(r.operationId));
  const receipt = [...base, r.operationId],
    digest = sha(canonical(r));
  const prev = (
    await c.query(
      `SELECT *,created_at>now()-interval '7 days' fresh FROM ${s}.receipts WHERE preview=$1 AND actor=$2 AND id=$3`,
      receipt,
    )
  ).rows[0];
  if (prev) {
    check(prev.fresh, 'RESULT_EXPIRED');
    check(r.op === 'resolve' || prev.digest === digest, 'OPERATION_CONFLICT', 409);
    return prev.result;
  }
  if (r.op === 'resolve') return null;
  await lease(c, a.backup_until, s, !!a.spec.manifest.files);
  const ops = r.op === 'commit' ? r.operations : [r];
  check(
    Array.isArray(ops) && ops.length > 0 && ops.length <= 10 && Buffer.byteLength(canonical(ops)) <= 131072,
  );
  const items = [];
  for (const op of ops) {
    check(object(op) && ['create', 'update', 'remove'].includes(op.op));
    const col = locate(op.collection),
      create = op.op === 'create',
      id = create ? randomUUID() : op.id;
    check(uuid.test(id));
    const args = [...base, op.collection, id];
    const old = create
      ? null
      : (await c.query(`SELECT * FROM ${s}.records WHERE ${cond} AND id=$4 FOR UPDATE`, args)).rows[0];
    if (!create) {
      check(old, 'NOT_FOUND', 404);
      check(op.ifVersion === Number(old.row_version), 'VERSION_CONFLICT', 409, {
        version: Number(old.row_version),
      });
    }
    if (op.op === 'remove') {
      await c.query(`DELETE FROM ${s}.records WHERE ${cond} AND id=$4`, args);
      items.push({ id, removed: true });
      continue;
    }
    const value = validate(col.fields, op.value, old?.value);
    // All personal writers hold transaction lock 932711. Include earlier writes of this batch.
    // As with PostgreSQL UNIQUE, an omitted optional component without a default is distinct.
    if (mainPool())
      for (const keys of col.uniqueIndexes ?? []) {
        if (keys.some((k: string) => value[k] === undefined)) continue;
        const params: unknown[] = [...args];
        const match = keys.map((k: string) => {
          params.push(k, JSON.stringify(value[k]));
          const key = '$' + (params.length - 1) + '::text';
          return `(value->${key}=$${params.length}::jsonb${col.fields[k].default === value[k] ? ' OR NOT (value ? ' + key + ')' : ''})`;
        });
        check(
          !(
            await c.query(
              `SELECT FROM ${s}.records WHERE ${cond} AND id<>$4 AND ${match.join(' AND ')} LIMIT 1`,
              params,
            )
          ).rowCount,
          'UNIQUE_CONFLICT',
          409,
        );
      }
    const stmt = create
      ? `INSERT INTO ${s}.records(preview,actor,collection,id,value) VALUES($1,$2,$3,$4,$5)`
      : `UPDATE ${s}.records SET value=$5,row_version=row_version+1,updated_at=now() WHERE ${cond} AND id=$4`;
    items.push(project((await c.query(stmt + ' RETURNING *', [...args, value])).rows[0], col.fields));
    if (a.spec.manifest.files) await references(c, s, args, value);
  }
  const result = r.op === 'commit' ? { items } : items[0];
  await c.query(`INSERT INTO ${s}.receipts(preview,actor,id,digest,result) VALUES($1,$2,$3,$4,$5)`, [
    ...receipt,
    digest,
    result,
  ]);
  await budget(c, s);
  await lease(c, a.backup_until, s, !!a.spec.manifest.files);
  return result;
}
