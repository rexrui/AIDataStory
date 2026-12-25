import { migrationFiles, type Db } from '../db.js';

export type TagCheck = { name: string; ok: boolean; detail: string };
export type TagHealth = { ok: boolean; version: string | null; applied: string[]; checks: TagCheck[]; issues: string[] };

const requiredColumns: Record<string, string[]> = {
  // IB-21 (016): tags no longer carry owner_id; words are platform-global.
  tags: ['id', 'origin', 'canonical', 'display_name', 'status', 'created_at', 'updated_at'],
  asset_revision_tags: ['revision_id', 'asset_id', 'tag_id', 'selected_id', 'owner_id', 'original', 'position', 'created_at'],
  tag_id_aliases: ['old_id', 'tag_id', 'reason', 'created_at'],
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
  const relations = (await db.query<{ tags: string | null; bindings: string | null; aliases: string | null; legacy: string | null }>(
    `SELECT to_regclass('tags') AS tags,
            to_regclass('asset_revision_tags') AS bindings,
            to_regclass('tag_id_aliases') AS aliases,
            to_regclass('editor_tags') AS legacy`,
  )).rows[0];
  add('tags_table', relations?.tags === 'tags', relations?.tags ? 'present' : 'missing tags table; apply migrations 015/016 with the migration account');
  add('revision_tags_table', relations?.bindings === 'asset_revision_tags', relations?.bindings ? 'present' : 'missing asset_revision_tags table; apply migrations 015/016');
  add('tag_aliases_table', relations?.aliases === 'tag_id_aliases', relations?.aliases ? 'old-id alias mapping present' : 'missing tag_id_aliases table; apply migration 016-platform-tags.sql');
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
       FROM pg_constraint WHERE convalidated AND conrelid IN (to_regclass('tags'), to_regclass('asset_revision_tags'), to_regclass('tag_id_aliases'))`)).rows.map(r => r.signature));
    const missing = [
      'tags:PRIMARY KEY (id)',
      'tag_id_aliases:PRIMARY KEY (old_id)',
      'tag_id_aliases:FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE',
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
    // IB-21: one platform-global canonical namespace for non-isolated tags after the 016 merge.
    const unique = indexes.some(i => i.definition.includes('(canonical)'));
    add('namespace_indexes', unique, unique ? 'global canonical uniqueness present (isolated excluded)' : 'missing tags_canonical_uniq global unique index');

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

  // IB-21 consistency is binding-centric because the 016 merge can collapse several
  // legacy same-name positions into one primary binding. We reject:
  //  * bindings whose tag_id is not the primary resolved from selected_id via aliases;
  //  * bindings whose asset/owner/original diverge from the current revision owner;
  //  * current revisions that carry tag text but lost every binding (e.g. bad manual delete).
  // Old revisions are historical and never block a restart.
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
     ), slots AS (
       SELECT revision_id,position,asset_id,owner_id,original,selected_id,tag_id FROM asset_revision_tags
       UNION ALL
       SELECT b.revision_id,x.position,b.asset_id,b.owner_id,x.original,x.selected_id,b.tag_id
       FROM asset_revision_tags b CROSS JOIN LATERAL jsonb_to_recordset(b.merged_slots)
         AS x(position integer,original text,selected_id uuid)
     ), bound AS (
       SELECT b.*, count(*) OVER (PARTITION BY b.revision_id,b.position) AS multiplicity, COALESCE(al.tag_id,b.selected_id) AS expected_tag_id
       FROM slots b JOIN current_revisions r ON r.id=b.revision_id
       LEFT JOIN tag_id_aliases al ON al.old_id=b.selected_id
     )
     SELECT
       ((SELECT count(*)::int FROM asset_revision_tags b
          WHERE (b.merged_ids IS NOT NULL OR b.merged_slots <> '[]'::jsonb)
            AND b.merged_ids IS DISTINCT FROM array_prepend(b.selected_id,
              ARRAY(SELECT x.selected_id FROM jsonb_to_recordset(b.merged_slots)
                AS x(position integer,selected_id uuid) ORDER BY x.position)))
        + (SELECT count(*)::int FROM tokens t FULL JOIN bound b ON b.revision_id=t.id AND b.position=t.pos
        WHERE (b.revision_id IS NOT NULL OR t.occurrence=1)
          AND (b.asset_id IS DISTINCT FROM t.asset_id OR b.owner_id IS DISTINCT FROM t.owner_id
           OR b.original IS DISTINCT FROM t.original OR b.multiplicity<>1 OR b.tag_id IS DISTINCT FROM b.expected_tag_id))) AS mismatches,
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
