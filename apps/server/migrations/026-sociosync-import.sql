BEGIN;
CREATE TABLE sociosync.imports (
 owner_id uuid PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
 digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
 manifest json NOT NULL,
 frozen_wechat json NOT NULL,
 imported_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE sociosync.imports FROM PUBLIC;
INSERT INTO public.ads_schema_migrations(filename) VALUES ('026-sociosync-import.sql');
COMMIT;
