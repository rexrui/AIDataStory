-- Separate, one-time maintenance transaction. Never part of a release or migration.
BEGIN;
SET LOCAL search_path = pg_catalog, pg_temp;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT FROM public.ads_schema_migrations
                 WHERE filename = '023-ads-ext-visit-events.sql')
     OR (SELECT count(*) FROM pg_roles r
         WHERE rolname IN ('ads_visit_pruner','ads_visit_gc')
           AND rolcanlogin = (rolname = 'ads_visit_gc')
           AND NOT (rolsuper OR rolinherit OR rolcreatedb OR rolcreaterole
                    OR rolreplication OR rolbypassrls)
           AND NOT EXISTS (SELECT FROM pg_auth_members
                           WHERE member = r.oid OR roleid = r.oid)) <> 2
  THEN RAISE EXCEPTION 'retention prerequisites missing'; END IF;
END;
$guard$;

CREATE SCHEMA ads_retention;
REVOKE ALL ON SCHEMA ads_retention FROM PUBLIC;
GRANT USAGE ON SCHEMA ads_retention TO ads_visit_gc;
GRANT USAGE, CREATE ON SCHEMA ads_retention TO ads_visit_pruner;
GRANT USAGE ON SCHEMA public TO ads_visit_pruner;
GRANT SELECT (id,created_at), DELETE ON public.ads_ext_visit_events TO ads_visit_pruner;

CREATE FUNCTION ads_retention.prune() RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $body$
DECLARE
  t CONSTANT timestamptz := statement_timestamp();
  cutoff CONSTANT timestamptz := t - interval '720 hours';
  target CONSTANT oid := 'public.ads_ext_visit_events'::regclass;
BEGIN
  IF session_user <> 'ads_visit_gc' OR current_user <> 'ads_visit_pruner'
     OR NOT pg_try_advisory_xact_lock(23993001)
     OR EXISTS (SELECT FROM pg_roles r WHERE rolname IN (session_user,current_user)
                AND (rolsuper OR rolinherit OR rolcreatedb OR rolcreaterole
                     OR rolreplication OR rolbypassrls
                     OR rolcanlogin <> (rolname = session_user)
                     OR EXISTS (SELECT FROM pg_auth_members
                                WHERE member = r.oid OR roleid = r.oid)))
     OR EXISTS (SELECT FROM pg_roles r CROSS JOIN pg_class c
                WHERE r.rolname IN (current_user,session_user)
                  AND c.relnamespace = 'public'::regnamespace AND c.oid <> target
                  AND c.relkind IN ('r','v','p','m','f')
                  AND (has_any_column_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,REFERENCES')
                       OR has_table_privilege(r.oid,c.oid,'DELETE,TRUNCATE,TRIGGER')))
     OR EXISTS (SELECT FROM pg_proc f, LATERAL aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a
                WHERE f.oid = 'ads_retention.prune()'::regprocedure
                  AND (a.grantee NOT IN (f.proowner,session_user::regrole)
                       OR (a.grantee = session_user::regrole AND a.is_grantable)))
     OR has_any_column_privilege(session_user,target,'SELECT,INSERT,UPDATE,REFERENCES')
     OR has_table_privilege(session_user,target,'DELETE,TRUNCATE,TRIGGER')
     OR has_any_column_privilege(current_user,target,'INSERT,UPDATE,REFERENCES')
     OR has_table_privilege(current_user,target,'TRUNCATE,TRIGGER')
     OR has_column_privilege(current_user,target,'subject','SELECT')
     OR has_column_privilege(current_user,target,'kind','SELECT')
     OR has_column_privilege(current_user,target,'page','SELECT')
     OR NOT EXISTS (SELECT FROM pg_class WHERE oid = target AND relkind = 'r'
                    AND NOT (relrowsecurity OR relhasrules OR relhastriggers
                             OR relhassubclass OR relispartition))
     OR EXISTS (SELECT FROM pg_constraint WHERE confrelid = target)
     OR EXISTS (SELECT FROM ONLY public.ads_ext_visit_events
                WHERE created_at IS NULL OR created_at = '-infinity'::timestamptz
                   OR created_at > t + interval '2 seconds')
  THEN RAISE EXCEPTION 'retention guard'; END IF;

  WITH expired AS (
    SELECT id FROM ONLY public.ads_ext_visit_events
    WHERE created_at < cutoff ORDER BY created_at, id LIMIT 1000
  )
  DELETE FROM ONLY public.ads_ext_visit_events AS e USING expired
    WHERE e.id = expired.id AND e.created_at < cutoff;

  IF EXISTS (SELECT FROM ONLY public.ads_ext_visit_events WHERE created_at < cutoff)
  THEN RETURN 0; END IF;
  RETURN floor(extract(epoch FROM t))::bigint;
END;
$body$;
ALTER FUNCTION ads_retention.prune() OWNER TO ads_visit_pruner;
REVOKE CREATE ON SCHEMA ads_retention FROM ads_visit_pruner;
REVOKE ALL ON FUNCTION ads_retention.prune() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION ads_retention.prune() TO ads_visit_gc;
COMMIT;
