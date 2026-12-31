// Called only inside direct-smoke's disposable test container.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { migrate } from '../dist/assets/direct-schema.js';
import { schema } from '../dist/assets/direct-core.js';

export async function missingReader(databaseUrl) {
  const c = new pg.Client({ connectionString: databaseUrl });
  await c.connect();
  try {
    for (const files of [undefined, {}]) {
      const id = randomUUID();
      await c.query(`BEGIN; ALTER ROLE ads_gate_dump RENAME TO unapproved;
        SET LOCAL ROLE ice_executor`);
      const model = { data: { schemaVersion: 1, collections: {} }, files };
      await assert.rejects(migrate(c, id, model, false, true), { code: '42704' });
      await c.query('ROLLBACK');
      assert.equal((await c.query('SELECT FROM pg_namespace WHERE nspname=$1', [schema(id)])).rowCount, 0);
    }
    console.log('PASS missing fixed reader rolls back core and file DDL');
  } finally {
    await c.end();
  }
}

export async function existingReader(q, id, run, failWrite) {
  const s = schema(id);
  await q('REVOKE SELECT ON public.direct_traffic FROM ads_gate_dump');
  await run('check --online', 5);
  assert.equal(await failWrite(), 'BACKUP_STALE');
  await q('GRANT SELECT ON public.direct_traffic TO ads_gate_dump');
  await q(`SET ROLE ice_executor; REVOKE SELECT ON ${s}.migrations FROM ads_gate_dump; RESET ROLE`);
  assert.equal(await failWrite(), 'BACKUP_STALE');
  await q(`SET ROLE ice_executor; GRANT SELECT ON ${s}.migrations TO ads_gate_dump;
    REVOKE USAGE ON SCHEMA ${s} FROM ads_gate_dump; RESET ROLE`);
  assert.equal(await failWrite(), 'BACKUP_STALE');
  await q(`SET ROLE ice_executor; GRANT USAGE ON SCHEMA ${s} TO ads_gate_dump;
    GRANT UPDATE(value) ON ${s}.records TO ads_gate_dump; RESET ROLE`);
  assert.equal(await failWrite(), 'BACKUP_STALE');
  await q(`SET ROLE ice_executor; REVOKE UPDATE(value) ON ${s}.records FROM ads_gate_dump;
    CREATE TABLE ${s}.extra(id int); CREATE SCHEMA unrelated; RESET ROLE`);
  const [scope] = await q(`SELECT has_table_privilege('ads_gate_dump','${s}.extra','SELECT')
    OR has_schema_privilege('ads_gate_dump','unrelated','USAGE')
    OR has_schema_privilege('site_fixture','${s}','USAGE')
    OR has_table_privilege('ice_runtime','${s}.migrations','SELECT')
    OR has_schema_privilege('ice_runtime','${s}','CREATE') AS leak`);
  assert.equal(scope.leak, false);
  await q(`DROP TABLE ${s}.extra; DROP SCHEMA unrelated`);
  await run('check --online');
  console.log('PASS control and app ACL drift, manual regrant, no ambient grants');
}

export async function checkReaders(q, count) {
  const apps = await q(`SELECT a.asset_id,r.spec->'manifest' ? 'files' AS files
    FROM direct_apps a JOIN direct_revisions r ON a.active=r.id`);
  assert.equal(apps.length, count);
  for (const app of apps) {
    const s = schema(app.asset_id);
    const rows = await q(`SELECT relname,
      has_table_privilege('ads_gate_dump',oid,'SELECT') AS readable,
      has_any_column_privilege('ads_gate_dump',oid,'INSERT,UPDATE,REFERENCES,SELECT WITH GRANT OPTION')
      OR has_table_privilege('ads_gate_dump',oid,'DELETE,TRUNCATE,TRIGGER')
      OR has_schema_privilege('ads_gate_dump',relnamespace,'CREATE,USAGE WITH GRANT OPTION')
      OR has_schema_privilege('site_fixture',relnamespace,'USAGE') AS leak
      FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind='r' ORDER BY relname`, [s]);
    assert.deepEqual(rows.map((r) => r.relname), app.files
      ? ['files', 'migrations', 'receipts', 'records', 'refs'] : ['migrations', 'receipts', 'records']);
    assert(rows.every((r) => r.readable && !r.leak));
    await q(`SET ROLE ads_gate_dump; ${rows.map((r) => `SELECT * FROM ${s}.${r.relname} LIMIT 0;`).join(' ')} RESET ROLE`);
  }
  console.log('PASS backup reader exact table sets', count);
}

// Only the self-created, networkless test cluster uses this Linux filesystem fixture.
// All lease parsing and time comparisons still run through the production writeLease.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
export function syntheticLease(owner) {
  const parent = '/etc/aidatastory-direct', marker = parent + '/backup-ready';
  let ready = 'direct-backup-v1 ' + owner + '\n';
  const file = '/run/aidatastory-html-guard/lease',
    boot = randomUUID();
  const { realpathSync, lstatSync, readFileSync } = fs;
  let ttl = 10000;
  const now = () => Math.floor(process.uptime() * 1000);
  fs.realpathSync = Object.assign(
    (p, ...args) => (p === file || p === marker ? p : realpathSync(p, ...args)),
    realpathSync,
  );
  fs.lstatSync = (p, ...args) =>
    p === marker ? {isFile:()=>true,uid:0,gid:0,mode:0o444,nlink:1,size:ready.length} :
    p === parent ? {isDirectory:()=>true,uid:0,gid:0,mode:0o755} :
    p === file
      ? { isFile: () => true, uid: 0, mode: 0o644, nlink: 1, size: 50 }
      : p === file.slice(0, -6)
        ? { isDirectory: () => true, uid: 0, mode: 0o755 }
        : lstatSync(p, ...args);
  fs.readFileSync = (p, ...args) =>
    p === marker ? ready : p === file
      ? boot + ' ' + (now() + ttl) + '\n'
      : p === '/proc/uptime'
        ? String(now() / 1000)
        : p === '/proc/sys/kernel/random/boot_id'
          ? boot
          : readFileSync(p, ...args);
  syncBuiltinESMExports();
  process.env.ICE_APP_WRITE_LEASE = file;
  return {
    setOwner(id) { ready = 'direct-backup-v1 ' + id + '\n'; },
    expire() {
      ttl = -1;
    },
    renew() {
      ttl = 10000;
      process.env.ICE_APP_WRITE_LEASE = file;
    },
    restore() {
      Object.assign(fs, { realpathSync, lstatSync, readFileSync });
      syncBuiltinESMExports();
      delete process.env.ICE_APP_WRITE_LEASE;
    },
  };
}
