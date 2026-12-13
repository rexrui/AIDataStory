BEGIN;
CREATE TABLE IF NOT EXISTS follows (user_id uuid REFERENCES users(id) ON DELETE CASCADE, author_id uuid REFERENCES users(id) ON DELETE CASCADE, PRIMARY KEY(user_id,author_id), CHECK(user_id<>author_id));
CREATE TABLE IF NOT EXISTS favorites (user_id uuid REFERENCES users(id) ON DELETE CASCADE, asset_id uuid REFERENCES assets(id) ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(user_id,asset_id));
CREATE TABLE IF NOT EXISTS comments (id uuid PRIMARY KEY, asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS comments_asset ON comments(asset_id,created_at DESC);
CREATE TABLE IF NOT EXISTS reports (id uuid PRIMARY KEY, asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE, reporter_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, reason text NOT NULL, note text NOT NULL, status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','hidden','dismissed')), decision text, decided_by uuid REFERENCES users(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE UNIQUE INDEX IF NOT EXISTS reports_one_open ON reports(asset_id,reporter_id) WHERE status='open';
CREATE TABLE IF NOT EXISTS usage_events (id uuid PRIMARY KEY, asset_id uuid NOT NULL REFERENCES assets(id) ON DELETE CASCADE, kind text NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
COMMIT;
