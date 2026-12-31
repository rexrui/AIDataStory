import pg from 'pg';
import type { Db } from '../db.js';
import type { Declaration } from './experience-package.js';
import { uuid } from './model.js';
import { checkHeadroom, checkPool, MiB, pgBytes, reserve, privateHost, privateUrl } from './sandbox-storage.js';

// One short lived connection per operation. Never share the site's pool or run migrations.
let active = 0;
export async function withPrivateData<T>(
  root: string, id: string, sha: string, path: string, schema: Declaration, work: (db: Db) => Promise<T>,
) {
  function check() {
    if (!privateHost(root) || !uuid.test(id) || !process.env.ICE_APP_APPROVED?.split(',').includes(id + ':' + sha))
      throw Error('Unapproved application');
  }
  check();
  if (active >= 4) throw Error('Data service busy');
  const client = new pg.Client({connectionString:privateUrl(),connectionTimeoutMillis:3000,
    statement_timeout:5000, idle_in_transaction_session_timeout:10000});
  active++;
  client.on('error', () => {}); // disconnected clients fail their next query
  try {
    await client.connect();
    const ns = 'ice_' + id.replaceAll('-','');
    const {rows} = await client.query(`SELECT fields FROM ice_apps.registry WHERE asset=$1 AND path=$2
      AND current_user=session_user AND session_user='ice_apps_runtime'
      AND NOT EXISTS(SELECT FROM pg_roles WHERE rolname=current_user AND
        (rolsuper OR rolcreaterole OR rolcreatedb OR rolreplication OR rolbypassrls))
      AND NOT EXISTS(SELECT FROM pg_auth_members WHERE member=current_user::regrole)
      AND NOT has_database_privilege(current_database(),'CREATE,TEMP')
      AND NOT has_schema_privilege('ice_apps','CREATE') AND NOT has_schema_privilege($3::text,'CREATE')
      AND NOT has_function_privilege('ice_apps.provision(uuid)','EXECUTE')
      AND NOT has_any_column_privilege('ice_apps.registry','INSERT,UPDATE,REFERENCES')
      AND NOT has_table_privilege('ice_apps.registry','DELETE,TRUNCATE,TRIGGER')
      AND (SELECT count(*)=3 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind='r' AND c.relowner='ice_apps_owner'::regrole AND n.nspowner=c.relowner AND
        ((n.nspname='ice_apps' AND c.relname='registry') OR
         (n.nspname=$3 AND c.relname IN ('records','files') AND has_schema_privilege(n.oid,'USAGE')
          AND NOT has_table_privilege(c.oid,'TRUNCATE,TRIGGER,REFERENCES')
          AND has_table_privilege(c.oid,'SELECT') AND has_table_privilege(c.oid,'INSERT')
          AND has_table_privilege(c.oid,'UPDATE') AND has_table_privilege(c.oid,'DELETE'))))`,[id,path,ns]);
    const fields = rows[0]?.fields;
    if (!fields || !schema || Object.keys(fields).length > 64 ||
        Object.values(fields).some(v => !v || typeof v !== 'object' || Object.keys(v).length > 64))
      throw Error('Missing registration or invalid privileges');
    for (const [name, columns] of Object.entries(schema))
      for (const [key, type] of Object.entries(columns))
        if (fields[name]?.[key] !== type) throw Error('Unregistered field');
    const tx: Db = {
      query: async <R>(sql:string, args?:unknown[]) => ({rows:(await client.query(sql,args)).rows as R[]}),
      close: async () => {},
    };
    async function write<R>(run:(db:Db)=>Promise<R>, deleting=false) {
      check();
      const release = deleting ? await reserve(root,'data',0,tx) : undefined;
      try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock(896431)');
        await checkHeadroom(root);
        if (!deleting && await pgBytes(tx) > 31 * MiB) throw Error('Relation budget exhausted');
        const result = await run(tx);
        if (!deleting) {
          if (await pgBytes(tx) > 32 * MiB) throw Error('Relation budget exhausted');
          await checkPool(root);
        }
        check();
        await checkHeadroom(root);
        await client.query('COMMIT');
        return result;
      } catch (e) {
        await client.query('ROLLBACK').catch(()=>{});
        throw e;
      } finally {
        release?.();
      }
    }
    return await work({
      ...tx,
      serialized: (_key,run) => write(run),
      query: <R>(sql:string,args?:unknown[]) => /^SELECT /.test(sql)
        ? tx.query<R>(sql,args)
        : write(conn => conn.query<R>(sql,args),sql.startsWith('DELETE ')),
    });
  } finally {
    await client.end().catch(()=>{});
    active--;
  }
}
