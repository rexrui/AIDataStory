import { migrationFiles, type Db } from '../db.js';

export type TagCheck = { name: string; ok: boolean; detail: string };
export type TagHealth = { ok: boolean; version: string | null; applied: string[]; checks: TagCheck[]; issues: string[] };

const requiredColumns: Record<string, string[]> = {
  tags: ['id', 'owner_id', 'origin', 'canonical', 'display_name', 'status', 'created_at', 'updated_at'],
  asset_revision_tags: ['revision_id', 'asset_id', 'tag_id', 'selected_id', 'owner_id', 'original', 'position', 'created_at'],
};
const requiredPrivileges = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];

// Read-only compatibility probe shared by the auto-migrate and skip-migrate
// startup paths. Any fatal issue rejects readiness instead of serving with a
// half-migrated or trigger-restored schema. This function never mutates the DB.
export async function verifyTagSchema(db: Db): Promise<TagHealth> {
  const checks: TagCheck[] = [];
  const issues: string[] = [];
  const add = (name: string, ok: boolean, detail: string) => {
    checks.push({ name, ok, detail });
    if (!ok) issues.push(name + ': ' + detail);
  };

  let applied: string[] = [];
  try {
    applied = (await db.query<{ filename: string }>(`SELECT filename FROM ads_schema_migrations ORDER BY filename`)).rows.map(r => r.filename);
  } catch { /* ledger absent on pre-IB-05 databases */ }
  const version = applied.length ? applied[applied.length - 1] : null;
  const complete = applied.length === migrationFiles.length && migrationFiles.every((f,i) => applied[i] === f);
  add('migration_ledger', complete, complete ? 'all registered migrations applied' : 'missing or unknown migration; check the ledger before startup');
  const relations = (await db.query<{ tags: string | null; bindings: string | null; legacy: string | null }>(
    `SELECT to_regclass('tags') AS tags,
            to_regclass('asset_revision_tags') AS bindings,
            to_regclass('editor_tags') AS legacy`,
  )).rows[0];
  add('tags_table', relations?.tags === 'tags', relations?.tags ? 'present' : 'missing tags table; apply migration 015-owner-tags.sql with the migration account');
  add('revision_tags_table', relations?.bindings === 'asset_revision_tags', relations?.bindings ? 'present' : 'missing asset_revision_tags table; apply migration 015-owner-tags.sql');
  add('legacy_editor_tags_retained', relations?.legacy === 'editor_tags', relations?.legacy ? 'editor_tags retained for rollback' : 'editor_tags missing (expected after 007)');

  if (relations?.tags === 'tags' && relations.bindings === 'asset_revision_tags') {
    const columns = (await db.query<{ table_name: string; column_name: string }>(
      `SELECT table_name, column_name FROM information_schema.columns
       WHERE table_schema = current_schema() AND table_name = ANY($1::text[])`,
      [Object.keys(requiredColumns)],
    )).rows;
    for (const [table, expected] of Object.entries(requiredColumns)) {
      const present = new Set(columns.filter(c => c.table_name === table).map(c => c.column_name));
      const missing = expected.filter(c => !present.has(c));
      add(table + '_columns', missing.length === 0, missing.length === 0 ? 'all required columns present' : 'missing columns: ' + missing.join(', '));
    }
    const constraints = new Set((await db.query<{ signature: string }>(
      `SELECT conrelid::regclass::text || ':' || pg_get_constraintdef(oid) AS signature
       FROM pg_constraint WHERE convalidated AND conrelid IN ('tags'::regclass, 'asset_revision_tags'::regclass)`)).rows.map(r => r.signature));
    const missing = [
      'tags:PRIMARY KEY (id)',
      'tags:FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE',
      'asset_revision_tags:PRIMARY KEY (revision_id, tag_id)',
      'asset_revision_tags:UNIQUE (revision_id, "position")',
      'asset_revision_tags:FOREIGN KEY (revision_id) REFERENCES asset_revisions(id) ON DELETE CASCADE',
      'asset_revision_tags:FOREIGN KEY (asset_id) REFERENCES assets(id) ON DELETE CASCADE',
      'asset_revision_tags:FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE RESTRICT',
      'asset_revision_tags:FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE',
    ].filter(sig => !constraints.has(sig) && !constraints.has(sig.replace('"position"', 'position')));
    add('primary_key_constraints', !missing.length, missing.length ? 'missing constraints: ' + missing.join(', ') : 'keys and references present');
    const indexes = (await db.query<{ definition: string }>(
      `SELECT pg_get_indexdef(indexrelid) AS definition FROM pg_index
       WHERE indrelid='tags'::regclass AND indisvalid AND indisunique AND indisready`)).rows;
    const unique = ['(owner_id, canonical)', '(canonical) WHERE (owner_id IS NULL)']
      .every(suffix => indexes.some(i => i.definition.endsWith(suffix)));
    add('namespace_indexes', unique, unique ? 'unique namespaces' : 'missing tag namespace uniqueness');

    // Runtime role privileges (read-only privilege inquiry; no grants are changed).
    for (const table of ['tags', 'asset_revision_tags']) {
      const missing: string[] = [];
      for (const priv of requiredPrivileges) {
        const ok = (await db.query<{ ok: boolean }>(
          `SELECT has_table_privilege(current_user, current_schema()||'.'||$1, $2) AS ok`, [table, priv])).rows[0]?.ok;
        if (!ok) missing.push(priv);
      }
      add(table + '_privileges', missing.length === 0,
        missing.length === 0 ? 'SELECT/INSERT/UPDATE/DELETE granted to runtime role' : 'runtime role lacks: ' + missing.join(', '));
    }
  }

  // Scope catalog lookups to the current schema so parallel disposable test schemas never cross-report.
  const trigger = (await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_trigger t
     JOIN pg_class c ON c.oid = t.tgrelid
     JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE t.tgname = 'ads_saved_tags' AND NOT t.tgisinternal AND n.nspname = current_schema()`,
  )).rows[0];
  add('old_trigger_removed', Number(trigger?.n ?? 1) === 0,
    Number(trigger?.n ?? 1) === 0 ? 'ads_saved_tags absent' : 'ads_saved_tags still exists; migration 015 must drop it and the ledger must skip replaying 007');

  const fn = (await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'ads_register_saved_tags'`,
  )).rows[0];
  add('old_trigger_function_removed', Number(fn?.n ?? 1) === 0,
    Number(fn?.n ?? 1) === 0 ? 'ads_register_saved_tags absent' : 'legacy tag trigger function still exists');

  // Every CURRENT working/published revision must have one binding per distinct tag
  // token. Old revision bindings are historical and must not block a restart.
  const drift = (await db.query<{ mismatches: number; orphan_tags: number }>(
    `WITH current_revisions AS (
       SELECT r.id, r.content, a.id AS asset_id, a.owner_id FROM assets a
       JOIN asset_revisions r ON r.id IN (a.working_revision_id, a.published_revision_id)
     ), tokens AS (
       SELECT r.id, r.asset_id, r.owner_id, ord - 1 AS pos,
              row_number() OVER (PARTITION BY r.id, lower(regexp_replace(trim(x), '[[:space:]]+', ' ', 'g')) ORDER BY ord) AS occurrence,
              regexp_replace(trim(x), '[[:space:]]+', ' ', 'g') AS original
       FROM current_revisions r
       CROSS JOIN LATERAL regexp_split_to_table(r.content->>'tags', '[,，、]') WITH ORDINALITY AS s(x,ord)
       WHERE btrim(x) <> ''
     ), bound AS (
       SELECT b.* FROM asset_revision_tags b JOIN current_revisions r ON r.id=b.revision_id
     )
     SELECT
       (SELECT count(*)::int FROM tokens t FULL JOIN bound b ON b.revision_id=t.id AND b.position=t.pos
        -- Legacy text can repeat the same word. Only its first slot was bound.
        WHERE (b.revision_id IS NOT NULL OR t.occurrence=1)
          AND (b.asset_id IS DISTINCT FROM t.asset_id OR b.owner_id IS DISTINCT FROM t.owner_id
           OR b.original IS DISTINCT FROM t.original OR b.tag_id IS DISTINCT FROM b.selected_id)) AS mismatches,
       (SELECT count(*)::int FROM asset_revision_tags art LEFT JOIN tags t ON t.id = art.tag_id WHERE t.id IS NULL) AS orphan_tags`,
  )).rows[0];
  add('revision_binding_consistency', Number(drift?.mismatches ?? 1) === 0,
    Number(drift?.mismatches ?? 1) === 0 ? 'current revisions match their tag bindings' : drift!.mismatches + ' revision(s) have mismatched tag bindings');
  add('no_orphan_bindings', Number(drift?.orphan_tags ?? 1) === 0,
    Number(drift?.orphan_tags ?? 1) === 0 ? 'all bindings resolve to tags' : drift!.orphan_tags + ' orphan binding(s)');

  return { ok: checks.every(c => c.ok), version, applied, checks, issues };
}

export function formatTagHealth(health: TagHealth): string {
  return 'Tag startup self-check ' + (health.ok ? 'passed' : 'FAILED')
    + (health.version ? ' · schema ' + health.version : '') + '\n'
    + health.checks.map(c => ` - [${c.ok ? 'OK' : 'XX'}] ${c.name}: ${c.detail}`).join('\n');
}
