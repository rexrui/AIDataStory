BEGIN;
CREATE TABLE asset_stars (
  asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (asset_id, user_id)
);
INSERT INTO ads_schema_migrations(filename) VALUES ('020-asset-stars.sql') ON CONFLICT DO NOTHING;
COMMIT;
