-- Fresh database after platform migrations. Mutually exclusive with direct.sql.
-- Execute once as DBA with writers drained. No login or database grants.
BEGIN;
SET LOCAL search_path=pg_catalog,public;
SELECT pg_advisory_xact_lock(932711);
DO $check$
BEGIN
 IF (SELECT count(*) FROM pg_roles r WHERE rolname IN ('aidatastory','ice_apps_owner','ads_gate_dump')
   AND rolcanlogin=(rolname<>'ice_apps_owner')
   AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
   AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=r.oid OR roleid=r.oid)
   AND has_database_privilege(r.oid,current_database(),'CREATE')=(rolname='ice_apps_owner')
   AND (rolname='ice_apps_owner' OR NOT has_database_privilege(r.oid,current_database(),'TEMP'))
   AND has_schema_privilege(r.oid,'public','USAGE')=(rolname<>'ice_apps_owner')
   AND NOT has_schema_privilege(r.oid,'public','CREATE'))<>3
   OR EXISTS (SELECT FROM pg_default_acl WHERE defaclrole=current_user::regrole)
   OR has_schema_privilege('aidatastory','ice_apps','USAGE,CREATE')
   OR NOT has_schema_privilege('ice_apps_owner','ice_apps','USAGE')
   OR NOT (SELECT count(*)=2 AND bool_and(defaclnamespace=0 AND defaclobjtype IN ('n','r')
     AND cardinality(defaclacl)=2 AND defaclacl @> acldefault(defaclobjtype,defaclrole)
     AND defaclacl @> ARRAY[makeaclitem('ads_gate_dump'::regrole,defaclrole,
       CASE WHEN defaclobjtype='n' THEN 'USAGE' ELSE 'SELECT' END,false)])
     FROM pg_default_acl WHERE defaclrole='ice_apps_owner'::regrole)
   OR has_schema_privilege('aidatastory','sociosync','CREATE')
 THEN RAISE EXCEPTION 'unexpected personal role or ACL'; END IF;
END $check$;
SET LOCAL search_path=public;
CREATE TABLE direct_grants(owner_id uuid PRIMARY KEY REFERENCES users, files boolean NOT NULL DEFAULT false, revoked boolean NOT NULL DEFAULT false);
CREATE TABLE direct_apps(asset_id uuid PRIMARY KEY REFERENCES assets, owner_id uuid NOT NULL REFERENCES users,
 route text UNIQUE NOT NULL,active uuid,preview uuid,generation bigint NOT NULL DEFAULT 0,
 revoked boolean NOT NULL DEFAULT false,stopped boolean NOT NULL DEFAULT false,backup_until timestamptz NOT NULL);
CREATE TABLE direct_traffic(asset_id uuid REFERENCES direct_apps,subject text,minute timestamptz NOT NULL,
 hour timestamptz NOT NULL,requests integer NOT NULL,bytes bigint NOT NULL,PRIMARY KEY(asset_id,subject));

CREATE TABLE direct_operations(id uuid PRIMARY KEY,owner_id uuid NOT NULL,asset_id uuid NOT NULL,
 fingerprint text NOT NULL,spec jsonb NOT NULL,received int NOT NULL DEFAULT 0,result jsonb,
 created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE direct_revisions(id uuid PRIMARY KEY REFERENCES asset_revisions,asset_id uuid NOT NULL REFERENCES direct_apps,
 spec jsonb NOT NULL,approved_by uuid NOT NULL,policy int NOT NULL,revoked boolean NOT NULL DEFAULT false,
 published boolean NOT NULL DEFAULT false);

CREATE UNIQUE INDEX direct_one_grant ON direct_grants ((true)) WHERE NOT revoked;
REVOKE ALL ON direct_grants,direct_apps,direct_traffic,direct_operations,direct_revisions FROM PUBLIC;
GRANT SELECT ON direct_grants,direct_apps,direct_traffic,direct_operations,direct_revisions TO aidatastory,ads_gate_dump;
GRANT INSERT,UPDATE(minute,hour,requests,bytes) ON direct_traffic TO aidatastory;
GRANT INSERT,UPDATE(received,result) ON direct_operations TO aidatastory;
GRANT INSERT(asset_id,owner_id,route,backup_until),UPDATE(active,preview,generation,backup_until)
 ON direct_apps TO aidatastory;
GRANT INSERT(id,asset_id,spec,approved_by,policy),UPDATE(published) ON direct_revisions TO aidatastory;
CREATE FUNCTION direct_actor(h text) RETURNS uuid LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT u.id FROM public.sessions s JOIN public.users u ON u.id=s.user_id
 WHERE s.token_hash=h AND s.expires_at>clock_timestamp() AND u.disabled_at IS NULL
$$;
CREATE FUNCTION direct_auth(h text) RETURNS TABLE(owner_id uuid,token_id uuid,author text,can_publish boolean,files boolean)
 LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $$
 SELECT u.id,t.id,coalesce(u.user_code,u.id::text),t.can_publish,g.files
 FROM public.machine_tokens t JOIN public.users u ON u.id=t.user_id JOIN public.direct_grants g ON g.owner_id=u.id
 WHERE t.token_hash=h AND t.manage_assets AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp()
 AND u.disabled_at IS NULL AND NOT g.revoked AND t.can_publish
$$;
REVOKE ALL ON FUNCTION direct_auth(text),direct_actor(text) FROM PUBLIC;

CREATE FUNCTION direct_fence(app uuid) RETURNS void LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog AS $$
 UPDATE public.direct_apps SET backup_until='-infinity',generation=generation+1 WHERE asset_id=app
$$;

-- Expose only the pending UUID and file flag to the existing NOLOGIN owner.
CREATE VIEW ice_apps.direct_pending AS
 SELECT d.asset_id, r.spec->'manifest' ? 'files' AS with_files
 FROM public.direct_apps d
 JOIN public.assets a ON a.id=d.asset_id AND a.owner_id=d.owner_id
 JOIN public.direct_revisions r ON r.asset_id=d.asset_id AND r.id=a.working_revision_id
 JOIN public.asset_revisions v ON v.id=r.id AND v.asset_id=a.id
 JOIN public.direct_grants g ON g.owner_id=d.owner_id
 JOIN public.machine_tokens t ON t.id=r.approved_by AND t.user_id=d.owner_id
 JOIN public.users u ON u.id=d.owner_id
 JOIN public.direct_operations o ON o.asset_id=d.asset_id AND o.owner_id=d.owner_id AND o.spec=r.spec
 WHERE o.spec->>'action'='create' AND o.result IS NULL AND o.received=(o.spec->>'bytes')::int
 AND o.spec->>'mode' IN ('preview','publish') AND t.can_publish
 AND (g.files OR NOT (r.spec->'manifest' ? 'files'))
 AND t.manage_assets AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp()
 AND u.disabled_at IS NULL AND NOT g.revoked AND NOT r.revoked AND r.policy=1
 AND a.type='ai_app' AND a.deleted_at IS NULL AND a.hidden_at IS NULL
 AND d.generation=0 AND d.active IS NULL AND d.preview IS NULL AND NOT d.revoked AND NOT d.stopped
 AND d.backup_until='9999-12-31T00:00:00Z';
REVOKE ALL ON ice_apps.direct_pending FROM PUBLIC;
GRANT SELECT ON ice_apps.direct_pending TO ice_apps_owner;

CREATE FUNCTION direct_provision(app uuid) RETURNS void LANGUAGE plpgsql STRICT SECURITY DEFINER
 SET search_path=pg_catalog AS $provision$
DECLARE
 s text := 'ice_' || replace(app::text,'-','');
 use_files boolean;
BEGIN
 IF session_user<>'aidatastory' OR current_user<>'ice_apps_owner'
 OR EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND rolcanlogin)
 OR NOT (SELECT count(*)=2 AND bool_and(defaclnamespace=0 AND defaclobjtype IN ('n','r')
     AND cardinality(defaclacl)=2 AND defaclacl @> acldefault(defaclobjtype,defaclrole)
     AND defaclacl @> ARRAY[makeaclitem('ads_gate_dump'::regrole,defaclrole,
       CASE WHEN defaclobjtype='n' THEN 'USAGE' ELSE 'SELECT' END,false)])
     FROM pg_default_acl WHERE defaclrole='ice_apps_owner'::regrole)
 THEN RAISE EXCEPTION 'invalid provisioning context'; END IF;
 PERFORM pg_advisory_xact_lock(932711);
 SELECT with_files INTO STRICT use_files FROM ice_apps.direct_pending WHERE asset_id=app;
 -- Never adopt an existing namespace. No caller-supplied identifiers or SQL.
 EXECUTE format('CREATE SCHEMA %I',s);
 EXECUTE format($ddl$
 CREATE TABLE %1$I.records(preview boolean,actor uuid,collection text,id uuid,value jsonb NOT NULL,row_version bigint NOT NULL DEFAULT 1,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now(),PRIMARY KEY(preview,actor,collection,id));
 
 CREATE TABLE %1$I.receipts(preview boolean,actor uuid,id uuid,digest text NOT NULL,result jsonb NOT NULL,created_at timestamptz DEFAULT now(),PRIMARY KEY(preview,actor,id));
 
 CREATE TABLE %1$I.migrations(preview boolean,version int,digest text NOT NULL,model jsonb NOT NULL,created_at timestamptz DEFAULT now(),PRIMARY KEY(preview,version));

 GRANT USAGE ON SCHEMA %1$I TO aidatastory,ads_gate_dump;
 GRANT SELECT,INSERT,DELETE,UPDATE(value,row_version,updated_at) ON %1$I.records TO aidatastory;
 GRANT SELECT,INSERT ON %1$I.receipts,%1$I.migrations TO aidatastory;
 GRANT SELECT ON %1$I.records,%1$I.receipts,%1$I.migrations TO ads_gate_dump;
 $ddl$,s);
 IF use_files THEN
 EXECUTE format($ddl$
 CREATE TABLE %1$I.files(preview boolean,actor uuid,id uuid,policy text NOT NULL,name text NOT NULL,mime text NOT NULL,bytes int NOT NULL,reserved int NOT NULL,received int NOT NULL DEFAULT 0,state text NOT NULL DEFAULT 'uploading',objects jsonb NOT NULL DEFAULT '[]',version int NOT NULL DEFAULT 1,expires_at timestamptz NOT NULL DEFAULT now()+interval '24 hours',protected_until timestamptz,operation_id uuid NOT NULL,parts jsonb NOT NULL DEFAULT '[]',PRIMARY KEY(preview,actor,id),UNIQUE(preview,actor,operation_id));
 
 CREATE TABLE %1$I.refs(preview boolean,actor uuid,collection text,id uuid,file_id uuid,field text,PRIMARY KEY(preview,actor,collection,id,file_id,field),FOREIGN KEY(preview,actor,file_id) REFERENCES %1$I.files(preview,actor,id),FOREIGN KEY(preview,actor,collection,id) REFERENCES %1$I.records(preview,actor,collection,id) ON DELETE CASCADE);

 GRANT SELECT,INSERT,DELETE ON %1$I.refs TO aidatastory;
 GRANT SELECT,INSERT,DELETE,UPDATE(received,state,objects,version,expires_at,reserved,parts)
 ON %1$I.files TO aidatastory;
 GRANT SELECT ON %1$I.files,%1$I.refs TO ads_gate_dump;
 $ddl$,s);
 END IF;
END $provision$;
ALTER FUNCTION direct_provision(uuid) OWNER TO ice_apps_owner;
REVOKE ALL ON FUNCTION direct_provision(uuid),direct_fence(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION direct_auth(text),direct_actor(text),direct_provision(uuid),direct_fence(uuid) TO aidatastory;

-- A legacy editor has no pending operation bound to the current transaction.
CREATE FUNCTION direct_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF EXISTS(SELECT FROM public.direct_apps WHERE asset_id=OLD.id) AND
 (NEW.working_revision_id IS DISTINCT FROM OLD.working_revision_id OR
 (NEW.published_revision_id IS NOT NULL AND NEW.published_revision_id IS DISTINCT FROM OLD.published_revision_id))
 AND NOT EXISTS (
   SELECT FROM public.direct_apps d JOIN public.direct_operations o USING(asset_id,owner_id)
   JOIN public.direct_revisions r ON r.asset_id=d.asset_id AND r.id=NEW.working_revision_id
   WHERE d.asset_id=OLD.id AND d.owner_id=OLD.owner_id AND d.owner_id=NEW.owner_id
   AND NOT d.stopped AND NOT d.revoked AND NOT r.revoked AND r.policy=1
   AND o.id::text=current_setting('ice_direct.operation',true) AND o.result IS NULL
   AND (o.spec=r.spec OR o.spec->>'revision_id'=r.id::text)
   AND CASE WHEN o.spec->>'mode'='preview' THEN NEW.published_revision_id IS NOT DISTINCT FROM OLD.published_revision_id
     ELSE NEW.published_revision_id=r.id END)
 THEN RAISE EXCEPTION 'Upgrade to app deploy'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION direct_guard() FROM PUBLIC;
CREATE TRIGGER direct_guard BEFORE UPDATE ON assets FOR EACH ROW EXECUTE FUNCTION direct_guard();
COMMIT;
