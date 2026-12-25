-- IB-04/05 · owner-scoped tags, stable revision bindings, isolated legacy words.
-- Sequence note: 009-knowledge.sql is a retired knowledge-tree migration that is
-- intentionally absent from src/db.ts; the applied sequence is 001-008,010-014.
-- 015 is the next free number on main and on every in-flight branch at cut time.
-- This migration is idempotent and safe to replay on every startup.
BEGIN;

CREATE TABLE IF NOT EXISTS tags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- NULL only for legacy rows that cannot be attributed to an owner.
  owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
  origin text NOT NULL DEFAULT 'owner' CHECK (origin IN ('owner','legacy')),
  -- Whitespace-collapsed, lower-cased identity inside the owner namespace.
  canonical text NOT NULL,
  -- Owner spelling or the admin-controlled public display name.
  display_name text NOT NULL,
  -- active: usable for new bindings; disabled: existing bindings stay, new ones rejected;
  -- isolated: unattributable old word, excluded from every candidate and governance list.
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled','isolated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
-- Full composite unique so application upserts can infer ON CONFLICT(owner_id,canonical).
-- NULL owners (legacy rows) are distinct under a plain unique, hence the second index.
CREATE UNIQUE INDEX IF NOT EXISTS tags_owner_canonical_uniq ON tags(owner_id, canonical);
CREATE UNIQUE INDEX IF NOT EXISTS tags_legacy_canonical_uniq ON tags(canonical) WHERE owner_id IS NULL;
CREATE INDEX IF NOT EXISTS tags_owner_idx ON tags(owner_id);
CREATE INDEX IF NOT EXISTS tags_disabled_idx ON tags(canonical) WHERE status='disabled';

-- Stable binding of a tag id to a concrete revision. content->>'tags' keeps the
-- original author text forever; this table supplies identity and public governance.
CREATE TABLE IF NOT EXISTS asset_revision_tags (
  revision_id uuid NOT NULL REFERENCES asset_revisions(id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  -- Original selection survives display renames and detects accidental re-binding.
  selected_id uuid NOT NULL,
  tag_id uuid NOT NULL REFERENCES tags(id) ON DELETE RESTRICT,
  -- Asset owner at bind time; denormalized so visibility checks stay single-table.
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  original text NOT NULL,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (revision_id, tag_id),
  UNIQUE (revision_id, position)
);
CREATE INDEX IF NOT EXISTS art_tag_idx ON asset_revision_tags(tag_id);
CREATE INDEX IF NOT EXISTS art_asset_idx ON asset_revision_tags(asset_id);
CREATE INDEX IF NOT EXISTS art_revision_idx ON asset_revision_tags(revision_id);

-- The old global trigger re-registered global names on every revision insert.
-- Drop the trigger here for databases that ran
-- the old 007, so restart replay can never restore the legacy behavior.
DROP TRIGGER IF EXISTS ads_saved_tags ON asset_revisions;
DROP FUNCTION IF EXISTS ads_register_saved_tags();

-- Rebuild owner-scoped words from current working and published revisions only.
CREATE TEMP TABLE _tag_tokens ON COMMIT DROP AS
SELECT a.owner_id,
       lower(regexp_replace(trim(tok), '[[:space:]]+', ' ', 'g')) AS canonical,
       min(regexp_replace(trim(tok), '[[:space:]]+', ' ', 'g')) AS original
FROM assets a
JOIN asset_revisions r ON r.id IN (a.working_revision_id, a.published_revision_id)
CROSS JOIN LATERAL regexp_split_to_table(r.content->>'tags', '[,，、]') AS tok
WHERE btrim(tok) <> ''
GROUP BY a.owner_id, 2;

INSERT INTO tags (owner_id, origin, canonical, display_name, status)
SELECT owner_id, 'owner', canonical, original, 'active'
FROM _tag_tokens
ON CONFLICT DO NOTHING;

-- Bind every current revision position to its owner-scoped tag id.
INSERT INTO asset_revision_tags (revision_id, asset_id, tag_id, selected_id, owner_id, original, position)
SELECT r.id, a.id, t.id, t.id, a.owner_id,
       regexp_replace(trim(s.x), '[[:space:]]+', ' ', 'g'),
       s.ord - 1
FROM assets a
JOIN asset_revisions r ON r.id IN (a.working_revision_id, a.published_revision_id)
CROSS JOIN LATERAL regexp_split_to_table(r.content->>'tags', '[,，、]') WITH ORDINALITY AS s(x, ord)
JOIN tags t ON t.owner_id = a.owner_id
           AND t.canonical = lower(regexp_replace(trim(s.x), '[[:space:]]+', ' ', 'g'))
WHERE btrim(s.x) <> ''
ON CONFLICT DO NOTHING;

-- Preserve legacy global disable state on the rebuilt owner words (a disabled
-- global name was disabled for everyone).
UPDATE tags t SET status='disabled', updated_at=now()
WHERE t.origin='owner'
  AND t.canonical IN (SELECT e.key FROM editor_tags e WHERE e.active = false)
  AND t.status='active';

-- Disabled legacy names without any current owner word stay as disabled tombstones.
INSERT INTO tags (owner_id, origin, canonical, display_name, status)
SELECT NULL, 'legacy', e.key, e.name, 'disabled'
FROM editor_tags e
WHERE e.active = false
  AND NOT EXISTS (SELECT 1 FROM tags t WHERE t.owner_id IS NOT NULL AND t.canonical = e.key)
ON CONFLICT DO NOTHING;

-- Remaining active global words have no attributable current revision: isolate
-- them so they are preserved but never enter personal candidates or public governance.
INSERT INTO tags (owner_id, origin, canonical, display_name, status)
SELECT NULL, 'legacy', e.key, e.name, 'isolated'
FROM editor_tags e
WHERE e.active = true
  AND NOT EXISTS (SELECT 1 FROM tags t WHERE t.owner_id IS NOT NULL AND t.canonical = e.key)
ON CONFLICT DO NOTHING;

-- Record the cutover in the same transaction as the backfill.
CREATE TABLE IF NOT EXISTS ads_schema_migrations(filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
INSERT INTO ads_schema_migrations(filename) VALUES ('015-owner-tags.sql') ON CONFLICT DO NOTHING;
COMMIT;
