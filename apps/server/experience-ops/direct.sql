-- DBA, once per database, after platform migrations. Both login roles must
-- already exist, without memberships, superuser or role management rights.
BEGIN;
DO $$
BEGIN
 IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('ice_executor','ice_runtime')
 AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
 AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=pg_roles.oid))<>2 THEN
 RAISE EXCEPTION 'dedicated login roles required'; END IF;
 EXECUTE format('GRANT CREATE ON DATABASE %I TO ice_executor',current_database());
END $$;
CREATE TABLE direct_grants(token_id uuid PRIMARY KEY REFERENCES machine_tokens ON DELETE CASCADE,
 files boolean NOT NULL DEFAULT false, revoked boolean NOT NULL DEFAULT false);
CREATE TABLE direct_apps(asset_id uuid PRIMARY KEY REFERENCES assets, owner_id uuid NOT NULL REFERENCES users,
 route text UNIQUE NOT NULL,active uuid,preview uuid,generation bigint NOT NULL DEFAULT 0,
 revoked boolean NOT NULL DEFAULT false,stopped boolean NOT NULL DEFAULT false,backup_until timestamptz NOT NULL);
CREATE TABLE direct_traffic(asset_id uuid REFERENCES direct_apps,subject text,minute timestamptz NOT NULL,
 hour timestamptz NOT NULL,requests integer NOT NULL,bytes bigint NOT NULL,PRIMARY KEY(asset_id,subject));
GRANT SELECT,INSERT,UPDATE ON direct_traffic TO ice_runtime;
CREATE TABLE direct_operations(id uuid PRIMARY KEY,owner_id uuid NOT NULL,asset_id uuid NOT NULL,
 fingerprint text NOT NULL,spec jsonb NOT NULL,received int NOT NULL DEFAULT 0,result jsonb,
 created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE direct_revisions(id uuid PRIMARY KEY REFERENCES asset_revisions,asset_id uuid NOT NULL REFERENCES direct_apps,
 spec jsonb NOT NULL,approved_by uuid NOT NULL,policy int NOT NULL,revoked boolean NOT NULL DEFAULT false,
 published boolean NOT NULL DEFAULT false);
GRANT USAGE ON SCHEMA public TO ice_executor,ice_runtime;
GRANT SELECT ON direct_apps,direct_revisions,assets TO ice_executor,ice_runtime;
GRANT SELECT(id,disabled_at) ON users TO ice_runtime,ice_executor;
CREATE FUNCTION direct_actor(h text) RETURNS uuid LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT u.id FROM public.sessions s JOIN public.users u ON u.id=s.user_id
 WHERE s.token_hash=h AND s.expires_at>clock_timestamp() AND u.disabled_at IS NULL
$$;
CREATE FUNCTION direct_auth(h text) RETURNS TABLE(owner_id uuid,token_id uuid,author text,can_publish boolean,files boolean)
 LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT u.id,t.id,coalesce(u.user_code,u.id::text),t.can_publish,g.files
 FROM public.machine_tokens t JOIN public.users u ON u.id=t.user_id JOIN public.direct_grants g ON g.token_id=t.id
 WHERE t.token_hash=h AND t.manage_assets AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp()
 AND u.disabled_at IS NULL AND NOT g.revoked
$$;
REVOKE ALL ON FUNCTION direct_auth(text),direct_actor(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION direct_auth(text) TO ice_executor;
GRANT EXECUTE ON FUNCTION direct_actor(text) TO ice_runtime;
GRANT SELECT ON topics,asset_revisions TO ice_executor;
GRANT SELECT,INSERT,UPDATE ON direct_operations TO ice_executor;
GRANT INSERT ON duplicate_pending,assets,asset_revisions,asset_events,direct_apps,direct_revisions TO ice_executor;
GRANT UPDATE(working_revision_id,published_revision_id,published_topic_id,updated_at,version) ON assets TO ice_executor;
CREATE FUNCTION direct_fence(app uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 UPDATE public.direct_apps SET backup_until='-infinity',generation=generation+1 WHERE asset_id=app
$$;
REVOKE ALL ON FUNCTION direct_fence(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION direct_fence(uuid) TO ice_executor;
GRANT UPDATE(active,preview,generation) ON direct_apps TO ice_executor;
GRANT UPDATE(published) ON direct_revisions TO ice_executor;
-- Old clients may withdraw/delete, never replace the program or republish.
CREATE FUNCTION direct_guard() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
 IF EXISTS(SELECT FROM public.direct_apps WHERE asset_id=OLD.id) AND
 (NEW.working_revision_id IS DISTINCT FROM OLD.working_revision_id OR
 (NEW.published_revision_id IS NOT NULL AND NEW.published_revision_id IS DISTINCT FROM OLD.published_revision_id))
 THEN RAISE EXCEPTION 'Upgrade to app deploy'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER direct_guard BEFORE UPDATE ON assets FOR EACH ROW WHEN(current_user <> 'ice_executor') EXECUTE FUNCTION direct_guard();
COMMIT;
