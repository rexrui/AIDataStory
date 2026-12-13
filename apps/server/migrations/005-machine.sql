BEGIN;
CREATE TABLE IF NOT EXISTS machine_tokens (
 id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 token_hash text UNIQUE NOT NULL, private_read boolean NOT NULL DEFAULT false,
 label text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
 revoked_at timestamptz, last_used_at timestamptz
);
CREATE INDEX IF NOT EXISTS machine_tokens_owner ON machine_tokens(user_id,created_at DESC);
COMMIT;
