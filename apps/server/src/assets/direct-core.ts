import pg from 'pg';
import type { Db } from '../db.js';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { writeLease } from './sandbox-storage.js';
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { uuid } from './model.js';
export type Tx = pg.PoolClient;
export const sha = (v: string | Buffer) => createHash('sha256').update(v).digest('hex');
export const canonical = (value: any) =>
  JSON.stringify(value, (_, item) =>
    item && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
export class Denied extends Error {
  constructor(
    public code: string,
    public status = 422,
    public extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}
export function check(
  ok: unknown,
  code = 'INVALID_ARGUMENT',
  status = 422,
  extra?: Record<string, unknown>,
): asserts ok {
  if (!ok) throw new Denied(code, status, extra);
}
// Only the separate-role deployment supports anonymous owner configuration.
export function directOwnerAllowed(
  owner: string,
  actor: string,
  configured = process.env.ICE_DIRECT_OWNER_ID,
) {
  if (configured === undefined) return !mainPool();
  return uuid.test(configured) && configured === owner && actor === owner;
}
export const mainPool = () => process.env.ICE_DIRECT_MAIN_POOL === '1';
export const schemaOwner = () => (mainPool() ? 'ice_apps_owner' : 'ice_executor');
export const enabled = () =>
  mainPool()
    ? uuid.test(process.env.ICE_DIRECT_OWNER_ID ?? '') && process.env.ICE_DIRECT_ENABLED !== '1'
    : process.env.ICE_DIRECT_ENABLED === '1';
export const root = () => process.env.ICE_DIRECT_ROOT!;
export const site = () => process.env.ICE_DIRECT_ORIGIN!;
export function schema(id: string) {
  check(uuid.test(id));
  return 'ice_' + id.replaceAll('-', '');
}
// Remember transactions that entered the owner write path for a final check before commit.
const writing = new WeakSet<Tx>();
export function ownerWriteLease(c: Tx) {
  const owner = process.env.ICE_DIRECT_OWNER_ID;
  if (owner === undefined && !mainPool()) return;
  check(owner, 'BACKUP_STALE', 503);
  check(uuid.test(owner) && process.env.ICE_APP_WRITE_LEASE !== undefined, 'BACKUP_STALE', 503);
  try {
    writeLease();
    const dir = '/etc/aidatastory-direct',
      path = dir + '/backup-ready';
    const expected = 'direct-backup-v1 ' + owner + '\n';
    const parent = lstatSync(dir),
      file = lstatSync(path);
    check(
      realpathSync(path) === path &&
        parent.isDirectory() &&
        parent.uid === 0 &&
        parent.gid === 0 &&
        (parent.mode & 0o7777) === 0o755 &&
        file.isFile() &&
        file.uid === 0 &&
        file.gid === 0 &&
        (file.mode & 0o7777) === 0o444 &&
        file.nlink === 1 &&
        file.size === expected.length &&
        readFileSync(path, 'utf8') === expected,
      'BACKUP_STALE',
      503,
    );
  } catch {
    throw new Denied('BACKUP_STALE', 503);
  }
  writing.add(c);
}
// Run under the same advisory lock as the write. Never repair old ACLs here.
export async function lease(c: Tx, until?: Date, app?: string, files = false) {
  ownerWriteLease(c);
  const tables = app ? ['records', 'receipts', 'migrations'] : [];
  if (files) tables.push('files', 'refs');
  const reader = await c.query(
    `WITH required(ns, tbl) AS (
       SELECT 'public', unnest(ARRAY['direct_grants','direct_apps','direct_traffic','direct_operations','direct_revisions'])
       UNION ALL SELECT $1::text, unnest($2::text[])
     )
     SELECT FROM pg_roles b WHERE b.rolname='ads_gate_dump' AND b.rolcanlogin
       AND NOT (b.rolsuper OR b.rolcreatedb OR b.rolcreaterole OR b.rolreplication OR b.rolbypassrls)
       AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member=b.oid OR roleid=b.oid)
       AND has_database_privilege(b.oid,current_database(),'CONNECT')
       AND NOT has_database_privilege(b.oid,current_database(),'CREATE,TEMPORARY')
       AND ${
         mainPool()
           ? `(SELECT count(*)=2 AND bool_and(defaclnamespace=0 AND defaclobjtype IN ('n','r')
     AND cardinality(defaclacl)=2 AND defaclacl @> acldefault(defaclobjtype,defaclrole)
     AND defaclacl @> ARRAY[makeaclitem('ads_gate_dump'::regrole,defaclrole,
       CASE WHEN defaclobjtype='n' THEN 'USAGE' ELSE 'SELECT' END,false)])
     FROM pg_default_acl WHERE defaclrole='ice_apps_owner'::regrole)`
           : 'NOT EXISTS (SELECT FROM pg_default_acl WHERE defaclrole=$3::text::regrole)'
       }
       AND NOT EXISTS (
         SELECT FROM required x
         LEFT JOIN pg_namespace n ON n.nspname=x.ns
         LEFT JOIN pg_class t ON t.relnamespace=n.oid AND t.relname=x.tbl AND t.relkind='r'
         WHERE t.oid IS NULL OR (x.ns<>'public' AND
           (n.nspowner<>$3::text::regrole OR t.relowner<>$3::text::regrole))
           OR NOT has_schema_privilege(b.oid,n.oid,'USAGE')
           OR has_schema_privilege(b.oid,n.oid,'CREATE,USAGE WITH GRANT OPTION')
           OR NOT has_table_privilege(b.oid,t.oid,'SELECT')
           OR has_table_privilege(b.oid,t.oid,'DELETE,TRUNCATE,TRIGGER')
           OR has_any_column_privilege(b.oid,t.oid,'INSERT,UPDATE,REFERENCES,SELECT WITH GRANT OPTION')
       )`,
    [app, tables, schemaOwner()],
  );
  check(reader.rowCount === 1, 'BACKUP_STALE', 503);
  if (process.env.ICE_DIRECT_OWNER_ID !== undefined) {
    // Only new owner-mode apps receive this sentinel. Never renew or unfreeze old rows.
    const ready = new Date('9999-12-31T00:00:00Z');
    check(
      until === undefined || (until instanceof Date && until.getTime() === ready.getTime()),
      'BACKUP_STALE',
      503,
    );
    return ready;
  }
  const time = new Date((await readFile(join(root(), 'backup-until'), 'utf8')).trim());
  check(
    time.getTime() <= Date.now() + 86400000 &&
      time.getTime() > Date.now() &&
      (until === undefined ||
        (until instanceof Date && until.getTime() > Date.now() && until.getTime() <= Date.now() + 86400000)),
    'BACKUP_STALE',
    503,
  );
  return time;
}
export function connections(executor: boolean, db?: Db) {
  const shared = mainPool();
  const connectionString = executor
    ? process.env.ICE_DIRECT_EXECUTOR_URL
    : process.env.ICE_DIRECT_DATABASE_URL;
  check(
    (shared
      ? db?.connectPg &&
        uuid.test(process.env.ICE_DIRECT_OWNER_ID ?? '') &&
        !process.env.ICE_DIRECT_EXECUTOR_URL &&
        !process.env.ICE_DIRECT_DATABASE_URL
      : connectionString) &&
      isAbsolute(root()) &&
      root() !== '/' &&
      /^(https:\/\/iceblueai\.com|http:\/\/127\.0\.0\.1:\d+)$/.test(site()),
    'SERVICE_NOT_READY',
    503,
  );
  const pool = shared ? undefined : new pg.Pool({ connectionString, max: 4, connectionTimeoutMillis: 5000 });
  pool?.on('error', () => console.error('Direct database connection lost'));
  return {
    close: async () => {
      await pool?.end();
    },
    async run<T>(work: (c: Tx) => Promise<T>) {
      const c = await (pool ? pool.connect() : db!.connectPg!());
      let discard = false;
      try {
        const info = await stat(root());
        check(
          info.isDirectory() &&
            !(info.mode & 0o077) &&
            info.uid === process.getuid?.() &&
            (await realpath(root())) === root(),
          'SERVICE_NOT_READY',
          503,
        );
        await c.query(
          "BEGIN; SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='15s'; SET LOCAL search_path=pg_catalog,public",
        );
        if (shared) {
          const allowed = await c.query(`SELECT pg_advisory_xact_lock(932711)
 FROM pg_roles r WHERE r.rolname=current_user AND current_user=session_user AND current_user='aidatastory'
 AND NOT (rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
 AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=r.oid OR roleid=r.oid)
 AND NOT has_database_privilege(current_database(),'CREATE,TEMP')
 AND NOT has_schema_privilege('public','CREATE')
 AND NOT has_schema_privilege('sociosync','CREATE')
 AND NOT EXISTS(SELECT FROM pg_namespace WHERE nspname='ice_apps' AND has_schema_privilege(oid,'USAGE,CREATE'))
 AND NOT has_any_column_privilege('public.direct_grants','INSERT,UPDATE,REFERENCES')
 AND NOT has_table_privilege('public.direct_grants','DELETE,TRUNCATE,TRIGGER')
 AND EXISTS(SELECT FROM pg_proc p JOIN pg_roles o ON o.oid=p.proowner
   WHERE p.oid='public.direct_provision(uuid)'::regprocedure AND p.prosecdef
   AND o.rolname='ice_apps_owner' AND NOT (o.rolcanlogin OR o.rolsuper OR o.rolcreaterole OR o.rolcreatedb OR o.rolbypassrls OR o.rolreplication)
   AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=o.oid OR roleid=o.oid)
   AND NOT has_schema_privilege(o.oid,'public','CREATE,USAGE')
   AND has_database_privilege(o.oid,current_database(),'CREATE')
   AND NOT has_function_privilege('ads_gate_dump',p.oid,'EXECUTE')
   AND p.proconfig=ARRAY['search_path=pg_catalog'] AND has_function_privilege(p.oid,'EXECUTE'))`);
          check(allowed.rowCount === 1, 'SERVICE_NOT_READY', 503);
        } else {
          const role = (
            await c.query(
              `SELECT current_user,pg_advisory_xact_lock(932711),
 NOT(rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls OR rolreplication)
 AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=pg_roles.oid)
 AND NOT has_schema_privilege(current_user,'public','CREATE')
 AND NOT has_column_privilege(current_user,'users','password_hash','SELECT')
 AND NOT has_column_privilege(current_user,'machine_tokens','token_hash','SELECT')
 AND NOT has_column_privilege(current_user,'sessions','token_hash','SELECT')
 AND NOT has_table_privilege(current_user,'direct_grants','UPDATE')
 AND has_database_privilege(current_user,current_database(),'CREATE')=$1 AS restricted
 FROM pg_roles WHERE rolname=current_user`,
              [executor],
            )
          ).rows[0];
          check(role?.restricted, 'SERVICE_NOT_READY', 503);
          check(role.current_user === (executor ? 'ice_executor' : 'ice_runtime'), 'SERVICE_NOT_READY', 503);
        }
        const value = await work(c);
        if (writing.has(c)) ownerWriteLease(c);
        await c.query('COMMIT');
        return value;
      } catch (e) {
        await c.query('ROLLBACK').catch(() => {
          discard = true;
        });
        throw e;
      } finally {
        writing.delete(c);
        c.release(discard);
      }
    },
  };
}
export async function budget(c: Tx, s: string) {
  const {
    rows: [r],
  } = await c.query(
    `SELECT sum(pg_total_relation_size(oid)) total,
 sum(pg_total_relation_size(oid)) FILTER (WHERE relnamespace=$1::regnamespace) used
 FROM pg_class WHERE relkind='r' AND relnamespace::regnamespace::text ~ '^ice_[a-f0-9]{32}$'`,
    [s],
  );
  check(+r.used <= 8388608 && +r.total <= 33554432, 'QUOTA_EXCEEDED');
}
