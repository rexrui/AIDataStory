// Only used by the networkless synthetic Docker fixture in direct-smoke.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openDb } from '../dist/db.js';
import { schema } from '../dist/assets/direct-core.js';

export async function installPersonal(q, url) {
  await q(`CREATE ROLE aidatastory LOGIN CONNECTION LIMIT 8;
    CREATE ROLE ice_apps_owner NOLOGIN;
    CREATE SCHEMA ice_apps AUTHORIZATION ice_apps_owner;
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    GRANT USAGE ON SCHEMA public,sociosync TO aidatastory;
    GRANT CREATE ON DATABASE postgres TO ice_apps_owner;
    ALTER DEFAULT PRIVILEGES FOR ROLE ice_apps_owner GRANT USAGE ON SCHEMAS TO ads_gate_dump;
    ALTER DEFAULT PRIVILEGES FOR ROLE ice_apps_owner GRANT SELECT ON TABLES TO ads_gate_dump;
    GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO aidatastory;
    GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO aidatastory;
    GRANT SELECT ON ALL TABLES IN SCHEMA sociosync TO aidatastory;
    GRANT INSERT ON sociosync.history,sociosync.images,sociosync.grants,sociosync.imports TO aidatastory`);
  await q(await readFile(new URL('../experience-ops/direct-personal.sql', import.meta.url), 'utf8'));
  const site = await openDb({ databaseUrl: url, migrate: false });
  await assert.rejects(site.query('SELECT public.direct_provision(gen_random_uuid())'), { code: 'P0002' });
  await assert.rejects(site.query('CREATE SCHEMA forbidden'), { code: '42501' });
  await assert.rejects(site.query('UPDATE direct_grants SET files=true'), { code: '42501' });
  console.log('PASS personal installation with empty grant, unregistered DDL and control writes denied');
  return site;
}

export async function personalChecks(q, site, id, run, other, operation) {
  const s = schema(id);
  await assert.rejects(site.query('SELECT public.direct_provision($1)', [id]), { code: 'P0002' });
  await assert.rejects(site.query('CREATE TABLE ' + s + '.forbidden(id int)'), { code: '42501' });
  await assert.rejects(site.query('DELETE FROM ' + s + '.receipts'), { code: '42501' });
  await assert.rejects(
    site.query('UPDATE assets SET working_revision_id=gen_random_uuid() WHERE id=$1', [id]),
    /Upgrade to app deploy/,
  );
  await q(`REVOKE SELECT ON ${s}.migrations FROM ads_gate_dump`);
  await run('check --online', 5);
  await q(`GRANT SELECT ON ${s}.migrations TO ads_gate_dump`);
  await q('UPDATE assets SET owner_id=$1 WHERE id=$2', [other, id]);
  await run('status --operation ' + operation, 4);
  await q('UPDATE assets SET owner_id=d.owner_id FROM direct_apps d WHERE d.asset_id=assets.id');
  await q('UPDATE direct_grants SET owner_id=$1', [other]);
  await run('check --online', 3);
  await q('UPDATE direct_grants SET owner_id=(SELECT owner_id FROM direct_apps LIMIT 1)');
  await run('check --online');
  console.log('PASS personal control guard, receipt ACL, reader drift and mismatched grant');
}

import { personalTos } from '../dist/assets/direct-objects.js';
import { recoverFiles } from './direct-recovery.mjs';
import { join, dirname } from 'node:path';
import { createReadStream } from 'node:fs';
import { mkdir, writeFile, rm } from 'node:fs/promises';
import pg from 'pg';

export function syntheticStorage(root, owner) {
  const path = ({ bucket, key }) => {
    assert.equal(bucket, 'synthetic');
    assert.match(
      key,
      /^direct\/personal\/[a-f0-9]{64}\/[a-f0-9-]{36}\/(live|preview)\/[a-f0-9]{64}\/[a-f0-9-]{36}\/(original|thumb|display)$/,
    );
    return join(root, 'objects', key);
  };
  const client = {
    async putObject(input) {
      assert.equal(input.forbidOverwrite, true);
      assert.equal(input.acl, 'private');
      const file = path(input);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, input.body, { flag: 'wx' });
    },
    async getObjectV2(input) {
      return {
        data: { content: createReadStream(path(input), { start: input.rangeStart, end: input.rangeEnd }) },
      };
    },
    async deleteObject(input) {
      await rm(path(input), { force: true });
    },
  };
  const old=new Map();
  return { direct: personalTos(client, 'synthetic', owner),
    write:async(file,upload)=>old.set(file.id,upload.bytes),read:async file=>old.get(file.id),remove:async file=>old.delete(file.id) };
}

export async function dynamicIdentity(q, run, owner, withFiles) {
  const check = async (expected) => {
    const result = await run('whoami');
    assert.equal(result.user_id, owner);
    assert.equal(result.scopes.includes('can_provision_apps'), expected);
  };
  await q('DELETE FROM direct_grants');
  await check(false);
  const denied = await run('check --online', 3);
  assert.equal(denied.error.code, 'SCOPE_REQUIRED');
  assert.match(denied.error.message, /can_provision_apps/);
  await q('INSERT INTO direct_grants(owner_id,files) VALUES ($1,$2)', [owner, withFiles]);
  await check(true);
  for (const key of ['manage_assets', 'can_publish']) {
    await q('UPDATE machine_tokens SET ' + key + '=false');
    await check(false);
    await run('check --online', 3);
    await q('UPDATE machine_tokens SET ' + key + '=true');
  }
  await q('UPDATE direct_grants SET revoked=true');
  await check(false);
  await q('UPDATE direct_grants SET revoked=false');
  await check(true);
  console.log(
    'PASS same synthetic CLI login, dynamic whoami before/after approval, manage/publish and revocation',
  );
}

export async function restorePair({ docker, container, url, temp, root, id }) {
  const archive = join(temp, 'archive'),
    fresh = join(temp, 'fresh');
  await mkdir(archive);
  await mkdir(fresh);
  const source = new pg.Client({ connectionString: url });
  await source.connect();
  let report, rows;
  const sql = 'SELECT id,value,row_version FROM ' + schema(id) + '.records ORDER BY id';
  try {
    await source.query('BEGIN READ ONLY; SELECT pg_advisory_xact_lock(932711)');
    report = await recoverFiles(source, { root }, { root: archive });
    rows = (await source.query(sql)).rows;
    docker(
      'exec',
      container,
      'sh',
      '-ec',
      'pg_dump -U ads_gate_dump -Fc postgres -f /tmp/db && createdb -U postgres replay && pg_restore -U postgres -e -d replay /tmp/db',
    );
  } finally {
    await source.end();
  }
  const target = new pg.Client({ connectionString: new URL('/replay', url).href });
  await target.connect();
  try {
    assert.deepEqual(await recoverFiles(target, { root: archive }, { root: fresh }), report);
    assert.deepEqual((await target.query(sql)).rows, rows);
    assert.equal(rows.length, 2);
    console.log(
      'PASS paired database and private volume restore',
      report.apps.length,
      report.revisions,
      report.objects,
    );
  } finally {
    await target.end();
  }
}
