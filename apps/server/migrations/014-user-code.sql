BEGIN;
ALTER TABLE users ADD COLUMN IF NOT EXISTS user_code text
  CONSTRAINT users_user_code_valid CHECK (
    user_code COLLATE "C" ~ '^[A-Za-z][A-Za-z0-9_-]{2,31}$'
    AND lower(user_code) NOT IN ('admin','administrator','api','assets','auth','cli','discover','help','iceblueai','aidatastory','login','logout','me','recover','register','root','settings','skills','static','support','system','workspace','www')
  );
CREATE UNIQUE INDEX IF NOT EXISTS users_user_code_lower_idx ON users (lower(user_code));

CREATE OR REPLACE FUNCTION protect_user_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.user_code IS NOT NULL AND NEW.user_code IS DISTINCT FROM OLD.user_code THEN
    RAISE EXCEPTION 'Account code cannot be changed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS users_user_code_immutable ON users;
CREATE TRIGGER users_user_code_immutable BEFORE UPDATE OF user_code ON users
  FOR EACH ROW EXECUTE FUNCTION protect_user_code();
COMMIT;
