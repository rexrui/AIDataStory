BEGIN;
CREATE TABLE asset_usage (
  asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  viewed_at timestamptz,
  downloaded_at timestamptz,
  reused_at timestamptz,
  rating smallint CHECK (rating IS NULL OR (reused_at IS NOT NULL AND rating BETWEEN 1 AND 5)),
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  PRIMARY KEY (asset_id, user_id)
);
INSERT INTO ads_schema_migrations(filename) VALUES ('019-usage.sql') ON CONFLICT DO NOTHING;
COMMIT;
