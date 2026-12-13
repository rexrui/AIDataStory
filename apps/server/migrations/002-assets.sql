BEGIN;
CREATE TABLE IF NOT EXISTS assets (
  id uuid PRIMARY KEY,
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type text NOT NULL CHECK(type IN ('prompt','skill','tool','agent','ai_app')),
  working_revision_id uuid NOT NULL,
  published_revision_id uuid,
  working_status text NOT NULL CHECK(working_status IN ('draft','private')),
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  hidden_at timestamptz,
  deleted_at timestamptz
);
CREATE TABLE IF NOT EXISTS asset_revisions (
  id uuid PRIMARY KEY,
  asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  content jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS asset_events (
  id uuid PRIMARY KEY,
  asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  revision_id uuid NOT NULL REFERENCES asset_revisions(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK(kind IN ('publish','withdraw','delete')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS assets_owner_idx ON assets(owner_id,updated_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS assets_public_idx ON assets(updated_at DESC,id) WHERE deleted_at IS NULL AND hidden_at IS NULL AND published_revision_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS asset_revisions_asset_idx ON asset_revisions(asset_id);
COMMIT;
