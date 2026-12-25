BEGIN;
CREATE TABLE IF NOT EXISTS relationship_settings(
 owner_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false
);
-- Only the current preview and job for an author, asset and scope are needed.
-- Never persist a request, model response, attachment excerpt or quoted text.
CREATE TABLE IF NOT EXISTS relationship_previews(
 owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
 asset_id uuid REFERENCES assets(id) ON DELETE CASCADE,
 scope text, token uuid NOT NULL, fingerprint text NOT NULL, expires timestamptz NOT NULL,
 PRIMARY KEY(owner_id,asset_id,scope)
);
CREATE TABLE IF NOT EXISTS relationship_jobs(
 owner_id uuid REFERENCES users(id) ON DELETE CASCADE,
 asset_id uuid REFERENCES assets(id) ON DELETE CASCADE,
 scope text, id uuid NOT NULL UNIQUE, revision text NOT NULL,
 fingerprint text NOT NULL, automatic boolean NOT NULL,
 state text NOT NULL CHECK(state IN ('queued','running','done','failed','cancelled','skipped')),
 queued_at timestamptz NOT NULL DEFAULT now(), lease_until timestamptz,
 PRIMARY KEY(owner_id,asset_id,scope)
);
CREATE INDEX IF NOT EXISTS relationship_ready ON relationship_jobs(queued_at) WHERE state='queued';
CREATE UNIQUE INDEX IF NOT EXISTS relationship_single_worker ON relationship_jobs(state) WHERE state='running';
CREATE TABLE IF NOT EXISTS relationship_suggestions(
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
 target uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
 scope text NOT NULL, revision text NOT NULL, target_revision uuid NOT NULL,
 kind text NOT NULL, fingerprint text NOT NULL,
 state text NOT NULL CHECK(state IN ('pending','ignored','confirmed')),
 chosen_kind text, reviewed text,
 UNIQUE(owner_id,asset_id,target,kind,fingerprint), CHECK(asset_id<>target)
);
COMMIT;
