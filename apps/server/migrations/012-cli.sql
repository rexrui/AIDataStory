BEGIN;
ALTER TABLE machine_tokens
 ADD COLUMN IF NOT EXISTS manage_assets boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS can_publish boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS can_withdraw boolean NOT NULL DEFAULT false,
 ADD COLUMN IF NOT EXISTS can_delete boolean NOT NULL DEFAULT false;
COMMIT;
