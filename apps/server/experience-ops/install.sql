-- One independently reviewed installation. Execute as a dedicated non-login
-- provisioner with CREATE on this database, never as the HTTP runtime.
BEGIN;
CREATE SCHEMA IF NOT EXISTS ice_apps;
REVOKE ALL ON SCHEMA ice_apps FROM PUBLIC;
CREATE TABLE IF NOT EXISTS ice_apps.registry (
 asset uuid PRIMARY KEY, path text UNIQUE NOT NULL, fields jsonb NOT NULL DEFAULT '{}'
);
-- Upgrade the image-only candidate while writes are stopped.
DO $upgrade$
DECLARE ns text;
BEGIN
 IF NOT EXISTS (SELECT FROM pg_namespace WHERE nspname='ice_apps' AND nspowner=current_user::regrole)
 THEN RAISE EXCEPTION 'Unexpected installer'; END IF;
 FOR ns IN SELECT 'ice_' || replace(asset::text,'-','') FROM ice_apps.registry LOOP
   IF to_regnamespace(ns) IS NULL THEN CONTINUE; END IF;
   IF NOT EXISTS (SELECT FROM pg_namespace WHERE nspname=ns AND nspowner=current_user::regrole)
   THEN RAISE EXCEPTION 'Namespace conflict'; END IF;
   EXECUTE format('ALTER TABLE %I.files ALTER COLUMN thumb DROP NOT NULL,
     ADD COLUMN IF NOT EXISTS filename text, ADD COLUMN IF NOT EXISTS mime text',ns);
 END LOOP;
END $upgrade$;
CREATE OR REPLACE FUNCTION ice_apps.provision(asset_id uuid) RETURNS void
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE
 ns text := 'ice_' || replace(asset_id::text,'-','');
BEGIN
 IF NOT EXISTS (SELECT FROM ice_apps.registry WHERE asset=asset_id) THEN RAISE EXCEPTION 'Unregistered'; END IF;
 IF to_regnamespace(ns) IS NOT NULL THEN
   IF NOT EXISTS(SELECT FROM pg_namespace WHERE nspname=ns AND nspowner=current_user::regrole) THEN RAISE EXCEPTION 'Namespace conflict'; END IF;
   RETURN;
 END IF;
 EXECUTE format('CREATE SCHEMA %I',ns);
 EXECUTE format('REVOKE ALL ON SCHEMA %I FROM PUBLIC',ns);
 EXECUTE format('CREATE TABLE %I.records (
   preview boolean NOT NULL, actor uuid NOT NULL, collection text NOT NULL,
   id uuid NOT NULL, value jsonb NOT NULL, PRIMARY KEY(preview,actor,collection,id))',ns);
 EXECUTE format('CREATE TABLE %I.files (
   preview boolean NOT NULL, actor uuid NOT NULL, id uuid NOT NULL,
   original bytea NOT NULL, thumb bytea, filename text, mime text, PRIMARY KEY(preview,actor,id))',ns);
 EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I',ns,session_user);
 EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA %I TO %I',ns,session_user);
END $$;
REVOKE ALL ON FUNCTION ice_apps.provision(uuid) FROM PUBLIC;
COMMIT;
