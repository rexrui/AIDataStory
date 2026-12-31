import { fileTables } from './direct-files.js';
import { budget, canonical, check, mainPool, schemaOwner, schema, sha, type Tx } from './direct-core.js';

export async function migrate(
  c: Tx,
  id: string,
  m: any,
  preview: boolean,
  first: boolean,
  dry = false,
  rollback = false,
) {
  const s = schema(id),
    v = m.data.schemaVersion,
    model = { data: m.data, files: m.files ?? null },
    digest = sha(canonical(model));
  const ok = (x: unknown) => check(x, 'MIGRATION_BLOCKED');
  const changes: string[] = [];
  if (mainPool()) {
    // Equality filters still work via the primary key prefix. Never ignore uniqueness.
    for (const col of Object.values<any>(m.data.collections))
      check(!col.uniqueIndexes?.length, 'UNSUPPORTED_CAPABILITY');
  }
  const exists = (
    await c.query('SELECT nspowner::regrole::text AS owner FROM pg_namespace WHERE nspname=$1', [s])
  ).rows[0];
  if (first) {
    ok(!exists && v === 1);
    changes.push('create schema');
    if (!dry && mainPool()) await c.query('SELECT public.direct_provision($1)', [id]);
    if (!dry && !mainPool())
      await c.query(`CREATE SCHEMA ${s};
 CREATE TABLE ${s}.records(preview boolean,actor uuid,collection text,id uuid,value jsonb NOT NULL,row_version bigint NOT NULL DEFAULT 1,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),PRIMARY KEY(preview,actor,collection,id));
 CREATE TABLE ${s}.receipts(preview boolean,actor uuid,id uuid,digest text NOT NULL,result jsonb NOT NULL,created_at timestamptz DEFAULT now(),PRIMARY KEY(preview,actor,id));
 CREATE TABLE ${s}.migrations(preview boolean,version int,digest text NOT NULL,model jsonb NOT NULL,created_at timestamptz DEFAULT now(),PRIMARY KEY(preview,version));
 GRANT USAGE ON SCHEMA ${s} TO ice_runtime;
 GRANT SELECT,INSERT,UPDATE,DELETE ON ${s}.records TO ice_runtime;
 GRANT SELECT,INSERT ON ${s}.receipts TO ice_runtime`);
    if (!dry && !mainPool()) {
      if (m.files) await fileTables(c, s);
      await c.query(`GRANT USAGE ON SCHEMA ${s} TO ads_gate_dump;
 GRANT SELECT ON ${s}.records,${s}.receipts,${s}.migrations TO ads_gate_dump`);
      if (m.files) await c.query(`GRANT SELECT ON ${s}.files,${s}.refs TO ads_gate_dump`);
    }
  } else {
    ok(exists?.owner === schemaOwner());
    const shapes = (
      await c.query(
        `SELECT relname,array_agg(attname::text ORDER BY attnum) AS cols FROM pg_class r JOIN pg_attribute a ON a.attrelid=r.oid
 WHERE relnamespace=$1::regnamespace AND relkind='r' AND relowner=$2::text::regrole AND attnum>0 AND NOT attisdropped GROUP BY relname`,
        [s, schemaOwner()],
      )
    ).rows;
    const tables = Object.fromEntries(shapes.map((x) => [x.relname, x.cols.join()]));
    ok(
      tables.records === 'preview,actor,collection,id,value,row_version,created_at,updated_at' &&
        tables.receipts === 'preview,actor,id,digest,result,created_at' &&
        tables.migrations === 'preview,version,digest,model,created_at',
    );
    const history = (await c.query(`SELECT * FROM ${s}.migrations ORDER BY version DESC`)).rows;
    const prev = history[0];
    const latest = history.find((x) => x.preview === preview) ?? (preview ? prev : null);
    ok(rollback || v === (latest?.version ?? 0) + 1 || v === latest?.version);
    ok(prev && v <= prev.version + 1);
    if (v <= prev.version) {
      ok(history.some((x) => x.version === v && x.digest === digest));
    } else {
      ok(canonical(model.files) === canonical(prev.model.files));
      for (const [name, old] of Object.entries<any>(prev.model.data.collections)) {
        const next = m.data.collections[name];
        ok(next && canonical(old.uniqueIndexes ?? []) === canonical(next.uniqueIndexes ?? []));
        for (const [k, f] of Object.entries(old.fields)) ok(canonical(next.fields[k]) === canonical(f));
        for (const [k, f] of Object.entries<any>(next.fields))
          if (!old.fields[k]) {
            ok(!f.required);
            changes.push('add ' + name + '.' + k);
          }
        for (const index of old.indexes ?? [])
          ok(next.indexes?.some((i: string[]) => canonical(i) === canonical(index)));
      }
      for (const name of Object.keys(m.data.collections))
        if (!prev.model.data.collections[name]) changes.push('add ' + name);
      changes.push('schema ' + v);
    }
  }
  if (dry) return changes;
  await c.query(
    `INSERT INTO ${s}.migrations(preview,version,digest,model) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [preview, v, digest, model],
  );
  // Identifiers have already passed the strict manifest identifier grammar.
  if (!mainPool())
    for (const [name, col] of Object.entries<any>(m.data.collections))
      for (const kind of ['indexes', 'uniqueIndexes']) {
        for (const fields of col[kind] ?? []) {
          const key = sha(canonical([name, kind, fields])).slice(0, 24);
          const expr = fields.map((field: string) => `(value->'${field}')`).join(',');
          await c.query(
            `CREATE ${kind === 'uniqueIndexes' ? 'UNIQUE' : ''} INDEX IF NOT EXISTS idx_${key} ON ${s}.records(preview,actor,${expr}) WHERE collection='${name}'`,
          );
        }
      }
  await c.query('SAVEPOINT probe');
  await c.query(
    `INSERT INTO ${s}.records(preview,actor,collection,id,value) VALUES(false,gen_random_uuid(),'_probe',gen_random_uuid(),'{}') RETURNING id`,
  );
  await c.query('ROLLBACK TO probe');
  await budget(c, s);
  return changes;
}
