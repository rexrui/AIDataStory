// Offline only. The caller holds the write fence across all queries and storage reads.
import { canonical, schema, sha } from '../dist/assets/direct-core.js';
import { ownedKey } from '../dist/assets/direct-objects.js';
import { metadata } from '../dist/assets/direct-packages.js';
import { chunk, MiB } from '../dist/assets/sandbox-storage.js';
import { uuid } from '../dist/assets/model.js';

export function requireMatch(ok, reason) {
  if (!ok) throw Error('Recovery rejected: ' + reason);
}
const same = (a, b) => canonical(a) === canonical(b);
const hash = (x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x);
const fileKey = (row, id) => canonical([row.preview, row.actor, id]);
const refKey = (row, field, id) => canonical([row.preview, row.actor, row.collection, row.id, field, id]);

export function inspectRows(asset, models, files, records, refs, owner) {
  const objects = new Map(),
    active = new Map(),
    expected = new Set();
  for (const row of files) {
    const { preview, actor, id, policy, state } = row;
    const policies = models.get(preview)?.files;
    requireMatch(policies && Object.hasOwn(policies, policy), 'policy');
    const { accept, maxBytes, variants } = policies[policy];
    requireMatch(accept.includes(row.mime) && row.bytes > 0 && row.bytes <= maxBytes, 'file metadata');
    requireMatch(['active', 'deleted'].includes(state) && Array.isArray(row.objects), 'unsettled file');
    if (state === 'deleted' && !row.objects.length) continue; // cancelled before preparation
    requireMatch(
      row.received === row.bytes &&
        same(
          row.objects.map((o) => o.variant),
          ['original', ...variants],
        ),
      'variants',
    );
    const original = row.objects[0];
    requireMatch(original.bytes === row.bytes && same(original.chunks, row.parts), 'original');
    const scope = { owner, asset, preview, actor, id };
    for (const item of row.objects) {
      const key = ownedKey(scope, item);
      requireMatch(
        !objects.has(key) &&
          Number.isSafeInteger(item.bytes) &&
          item.bytes > 0 &&
          (item.variant === 'original' || item.bytes <= 4 * MiB) &&
          hash(item.sha256) &&
          Array.isArray(item.chunks) &&
          item.chunks.length === Math.ceil(item.bytes / chunk) &&
          item.chunks.every(hash),
        'object metadata',
      );
      objects.set(key, { scope, item });
    }
    if (state === 'active') active.set(fileKey(row, id), policy);
  }
  for (const row of records) {
    const collections = models.get(row.preview)?.data.collections;
    requireMatch(collections && Object.hasOwn(collections, row.collection), 'collection');
    const fields = collections[row.collection].fields;
    requireMatch(
      row.value &&
        typeof row.value === 'object' &&
        !Array.isArray(row.value) &&
        Object.keys(row.value).every((k) => Object.hasOwn(fields, k)),
      'record',
    );
    for (const [key, field] of Object.entries(fields)) {
      if (!['file', 'files'].includes(field.type)) continue;
      if (!Object.hasOwn(row.value, key) && !field.required) continue;
      const ids = field.type === 'file' ? [row.value[key]] : row.value[key];
      requireMatch(
        Array.isArray(ids) &&
          (!field.required || ids.length) &&
          ids.length <= (field.maxItems ?? 1) &&
          new Set(ids).size === ids.length,
        'cardinality',
      );
      for (const id of ids) {
        requireMatch(
          typeof id === 'string' && uuid.test(id) && active.get(fileKey(row, id)) === field.policy,
          'reference target',
        );
        expected.add(refKey(row, key, id));
      }
    }
  }
  for (const row of refs)
    requireMatch(expected.delete(refKey(row, row.field, row.file_id)), 'extra reference');
  requireMatch(!expected.size, 'missing reference');
  return objects;
}

export async function planRecovery(client) {
  const rows = async (sql, args) => (await client.query(sql, args)).rows;
  requireMatch(
    !(
      await rows(
        "SELECT 1 FROM public.direct_operations WHERE coalesce(result->>'state','') NOT IN ('published','preview','private','routed','rejected') LIMIT 1",
      )
    ).length,
    'operation',
  );
  const apps = await rows(
    "SELECT d.*, a.owner_id AS owner, to_regprocedure('public.direct_provision(uuid)') IS NOT NULL AS personal FROM public.direct_apps d LEFT JOIN public.assets a ON a.id=d.asset_id ORDER BY d.asset_id",
  );
  const revisions = await rows(
    "SELECT d.*, r.content->'experience' AS experience FROM public.direct_revisions d LEFT JOIN public.asset_revisions r ON (r.id,r.asset_id)=(d.id,d.asset_id) ORDER BY d.id",
  );
  const packages = new Map(),
    objects = new Map();
  const namespaces = await rows(
    "SELECT nspname FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema','public','sociosync','ads_retention','ice_apps')",
  );
  requireMatch(
    same(namespaces.map((x) => x.nspname).sort(), apps.map((a) => schema(a.asset_id)).sort()),
    'schemas',
  );
  requireMatch(
    revisions.every((r) => apps.some((a) => a.asset_id === r.asset_id)),
    'orphan revision',
  );
  for (const app of apps) {
    const asset = app.asset_id,
      ns = schema(asset),
      history = revisions.filter((r) => r.asset_id === asset);
    requireMatch(
      app.owner === app.owner_id &&
        history.length &&
        [app.active, app.preview].every(
          (id) =>
            id === null ||
            history.some(
              (r) =>
                r.id === id &&
                (app.stopped || app.revoked || !r.revoked) &&
                (id !== app.active || r.published || r.spec.privateLive === true),
            ),
        ),
      'app',
    );
    const migrations = await rows('SELECT * FROM ' + ns + '.migrations ORDER BY version,preview');
    const models = new Map(),
      versions = new Map();
    for (const m of migrations) {
      const digest = sha(canonical(m.model));
      requireMatch(
        m.version === m.model.data.schemaVersion &&
          m.digest === digest &&
          (versions.get(m.version) ?? digest) === digest &&
          m.version <= versions.size + 1,
        'migration',
      );
      versions.set(m.version, digest);
      models.set(m.preview, m.model);
    }
    const known = new Set();
    for (const { spec, experience, policy } of history) {
      metadata(structuredClone(spec));
      const { manifest, files, bundle_sha256: sum, bytes } = spec;
      const model = { data: manifest.data, files: manifest.files ?? null };
      requireMatch(
        policy === 1 &&
          versions.get(model.data.schemaVersion) === sha(canonical(model)) &&
          same(model.files, migrations[0].model.files) &&
          same(experience, { data: 'postgres', path: app.route, sha256: sum, bytes, files: files.length }),
        'revision',
      );
      known.add(model.data.schemaVersion);
      const prefix = asset + '/' + sum + '/';
      const raw = Buffer.from(JSON.stringify(Object.fromEntries(files.map((f) => [f.path, f.sha256]))));
      for (const file of [...files, { path: '.manifest', size: raw.length, sha256: sha(raw) }]) {
        const key = prefix + file.path,
          info = { bytes: file.size, sha256: file.sha256 };
        requireMatch(!packages.has(key) || same(packages.get(key), info), 'package collision');
        packages.set(key, info);
      }
    }
    requireMatch(versions.size === known.size, 'unbound migration');
    const hasFiles = !!migrations[0].model.files;
    const tables = await rows('SELECT tablename FROM pg_tables WHERE schemaname=$1', [ns]);
    requireMatch(
      same(
        tables.map((t) => t.tablename).sort(),
        hasFiles
          ? ['files', 'migrations', 'receipts', 'records', 'refs']
          : ['migrations', 'receipts', 'records'],
      ),
      'tables',
    );
    const read = (table) => rows('SELECT * FROM ' + ns + '.' + table);
    const items = inspectRows(
      asset,
      models,
      hasFiles ? await read('files') : [],
      await read('records'),
      hasFiles ? await read('refs') : [],
      app.personal ? app.owner_id : undefined,
    );
    for (const [key, value] of items) objects.set(key, value);
  }
  return {
    packages,
    objects,
    apps: apps.map(({ asset_id, generation, active, preview, revoked, stopped }) => ({
      asset_id,
      generation,
      active,
      preview,
      revoked,
      stopped,
    })),
    revisions: revisions.length,
  };
}
