BEGIN;
CREATE SCHEMA sociosync;
REVOKE ALL ON SCHEMA sociosync FROM PUBLIC;
-- JSON preserves key order for OW4 draft comparisons and content signatures.
CREATE TABLE sociosync.history (
 owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 id uuid NOT NULL, seq integer NOT NULL CHECK (seq>0),
 command uuid NOT NULL, signature text NOT NULL,
 state json NOT NULL, label text NOT NULL, at text NOT NULL,
 PRIMARY KEY(owner_id,id,seq), UNIQUE(owner_id,command)
);
CREATE VIEW sociosync.current_items AS
 SELECT DISTINCT ON (owner_id,id) owner_id,id,seq,state,at
 FROM sociosync.history ORDER BY owner_id,id,seq DESC;
CREATE TABLE sociosync.images (
 owner_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 hash text NOT NULL, file json NOT NULL, PRIMARY KEY(owner_id,hash)
);
-- No row for legacy credentials. Existing revocation and expiry remain authoritative.
CREATE TABLE sociosync.grants (
 token_id uuid PRIMARY KEY REFERENCES public.machine_tokens(id) ON DELETE CASCADE,
 scope text NOT NULL CHECK (scope IN ('read','write','import'))
);
REVOKE ALL ON TABLE sociosync.history, sociosync.images, sociosync.grants, sociosync.current_items FROM PUBLIC;
INSERT INTO public.ads_schema_migrations(filename) VALUES ('025-sociosync.sql');
COMMIT;
