import type { Db } from '../db.js';

export type TagCheck = { name: string; ok: boolean; detail: string };
export type TagHealth = { ok: boolean; version: string | null; applied: string[]; checks: TagCheck[]; issues: string[] };

const requiredColumns: Record<string, string[]> = {
  tags: ['id', 'owner_id', 'origin', 'canonical', 'display_name', 'status', 'created_at', 'updated_at'],
  asset_revision_tags: ['revision_id', 'asset_id', 'tag_id', 'owner_id', 'original', 'position', 'created_at'],
};
const requiredConstraints = ['tags_pkey', 'asset_revision_tags_pkey'];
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
  add('migration_ledger', applied.includes('015-owner-tags.sql'),
    applied.includes('015-owner-tags.sql') ? '015-owner-tags applied (' + applied.length + ' registered files)' : '015-owner-tags.sql not registered; run the migration or check the ledger');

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
    const constraints = new Set((await db.query<{ conname: string }>(
      `SELECT conname FROM pg_constraint
       WHERE connamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())
         AND conname = ANY($1::text[])`, [requiredConstraints])).rows.map(r => r.conname));
    const missingConstraints = requiredConstraints.filter(c => !constraints.has(c));
    add('primary_key_constraints', missingConstraints.length === 0,
      missingConstraints.length === 0 ? 'primary keys present in current schema' : 'missing constraints: ' + missingConstraints.join(', '));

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
       SELECT r.id FROM assets a JOIN asset_revisions r
       ON r.id IN (a.working_revision_id, a.published_revision_id)
     ), tokens AS (
       SELECT r.id AS rid, count(DISTINCT lower(regexp_replace(trim(x), '[[:space:]]+', ' ', 'g')))::int AS c
       FROM current_revisions r
       JOIN asset_revisions ar ON ar.id = r.id
       CROSS JOIN LATERAL regexp_split_to_table(ar.content->>'tags', '[,，、]') AS x
       WHERE btrim(x) <> '' GROUP BY r.id
     ), bound AS (
       SELECT art.revision_id AS rid, count(*)::int AS c
       FROM asset_revision_tags art JOIN current_revisions cr ON cr.id = art.revision_id
       GROUP BY art.revision_id
     )
     SELECT
       (SELECT count(*)::int FROM tokens FULL OUTER JOIN bound ON bound.rid = tokens.rid
        WHERE coalesce(tokens.c, 0) <> coalesce(bound.c, 0)) AS mismatches,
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
