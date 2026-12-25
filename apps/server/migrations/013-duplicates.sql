BEGIN;
CREATE TABLE IF NOT EXISTS duplicate_index (
 revision uuid PRIMARY KEY REFERENCES asset_revisions(id) ON DELETE CASCADE,
 keys text[] NOT NULL
);
CREATE INDEX IF NOT EXISTS duplicate_keys ON duplicate_index USING gin(keys);
CREATE TABLE IF NOT EXISTS duplicate_decisions (
 id uuid PRIMARY KEY,
 actor uuid NOT NULL REFERENCES users(id),
 first_id uuid NOT NULL,
 second_id uuid NOT NULL,
 first_revision uuid NOT NULL,
 second_revision uuid NOT NULL,
 first_version integer NOT NULL,
 second_version integer NOT NULL,
 operation text NOT NULL CHECK(operation IN ('ignore','primary','hide','delete','restore')),
 target uuid NOT NULL,
 reason text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS duplicate_pair ON duplicate_decisions(first_id,second_id,first_version,second_version,created_at DESC);
COMMIT;
