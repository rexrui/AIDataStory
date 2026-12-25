BEGIN;
CREATE TABLE IF NOT EXISTS assistant_requests(
 owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 op text NOT NULL CHECK(op IN ('turn','save-draft','consent')),
 request_id uuid NOT NULL, chat_id uuid NOT NULL, digest text NOT NULL,
 result jsonb, expires_at timestamptz NOT NULL,
 PRIMARY KEY(owner_id,op,request_id)
);
CREATE INDEX IF NOT EXISTS assistant_expiry ON assistant_requests(expires_at);
CREATE INDEX IF NOT EXISTS assistant_chat ON assistant_requests(owner_id,chat_id);
INSERT INTO ads_schema_migrations(filename) VALUES ('017-assistant.sql') ON CONFLICT DO NOTHING;
COMMIT;
