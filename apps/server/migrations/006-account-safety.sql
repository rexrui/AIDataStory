BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS disabled_at timestamptz;
CREATE TABLE IF NOT EXISTS account_recovery (
 user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 code_hash text UNIQUE NOT NULL,
 issued_at timestamptz NOT NULL DEFAULT now()
);
COMMIT;
