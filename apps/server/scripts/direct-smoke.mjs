import {
  installPersonal,
  personalChecks,
  syntheticStorage,
  dynamicIdentity,
  restorePair,
} from './direct-personal-smoke.mjs';
const personal = process.env.DIRECT_TEST_MAIN_POOL === '1';
let site, attachmentStorage;
import { syntheticLease } from './direct-backup-smoke.mjs';
import { missingReader, existingReader, checkReaders } from './direct-backup-smoke.mjs';
import { fileSmoke } from './direct-file-smoke.mjs';
// Synthetic, loopback only. No production configuration, Docker mounts or published ports.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { promisify } from 'node:util';
import { mkdtemp, realpath, readFile, writeFile, rm, mkdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createRequire } from 'node:module';
import assert from 'node:assert/strict';
import pg from 'pg';
import { openDb, migrationFiles } from '../dist/db.js';
import { createApp } from '../dist/app.js';
import { randomToken, digest } from '../dist/identity/security.js';
const { chromium } = createRequire(import.meta.url)('playwright');
const docker = (...args) => execFileSync('docker', args, { stdio: 'pipe', timeout: 30000 }).toString().trim();
const temp = await realpath(await mkdtemp(join(tmpdir(), 'direct-test-'))),
  name = 'direct-' + randomUUID();
const listen = async (server) => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return server.address().port;
};
const noFiles = process.env.DIRECT_TEST_NO_FILES === '1';
const mode = process.env.DIRECT_TEST_MODE ?? 'test';
const root = process.env.DIRECT_TEST_ROOT ?? join(temp, 'volume');
let browser, app, db, container, proxy, guard;
try {
  let databaseUrl = process.env.DIRECT_TEST_URL;
  if (!databaseUrl) {
    assert.equal(mode, 'test');
    container = docker(
      'run',
      '--pull=never',
      '--network=none',
      '--rm',
      '-d',
      '--name',
      name,
      '--tmpfs',
      '/var/lib/postgresql/data:rw',
      '-e',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      'postgres:16.15-alpine',
    );
    for (let i = 0; i < 90; i++) {
      try {
        docker('exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres');
        break;
      } catch {
        await delay(200);
      }
    }
    proxy = createServer((socket) => {
      const child = spawn('docker', ['exec', '-i', container, 'nc', '127.0.0.1', '5432']);
      socket.on('error', () => {});
      child.stdin.on('error', () => {});
      socket.pipe(child.stdin);
      child.stdout.pipe(socket);
      socket.on('close', () => child.kill());
    });
    databaseUrl = 'postgres://postgres@127.0.0.1:' + (await listen(proxy)) + '/postgres';
  }
  if (personal) assert(container, 'Personal smoke requires its own disposable container');
  const u = new URL(databaseUrl);
  assert.equal(u.hostname, '127.0.0.1');
  assert(!u.search);
  if (!container) assert(/^\/synthetic[a-z0-9_]*$/.test(u.pathname));
  const role = (name) => {
    const copy = new URL(u);
    copy.username = name;
    return copy.href;
  };
  const probe = createServer(),
    port = await listen(probe);
  await new Promise((r) => probe.close(r));
  const origin = 'http://127.0.0.1:' + port;
  assert(['test', 'seed', 'verify', 'stopped', 'exit', 'pg-only'].includes(mode));
  const verify = !['test', 'seed'].includes(mode);
  Object.assign(process.env, {
    ICE_DIRECT_ENABLED: '1',
    ICE_DIRECT_STORE: 'local',
    ICE_DIRECT_ROOT: root,
    ICE_DIRECT_ORIGIN: origin,
    ICE_DIRECT_DATABASE_URL: role('ice_runtime'),
    ICE_DIRECT_EXECUTOR_URL: role('ice_executor'),
  });
  // This fixture uses the synthetic migration account, never a production runtime identity.
  // On restore require a full ledger first. A missing migration must not be silently applied.
  if (verify) {
    const audit = new pg.Client({ connectionString: databaseUrl });
    await audit.connect();
    try {
      const rows = (await audit.query('SELECT filename FROM ads_schema_migrations ORDER BY filename')).rows;
      assert.deepEqual(
        rows.map((x) => x.filename),
        [...migrationFiles],
      );
    } finally {
      await audit.end();
    }
  }
  db = await openDb({ databaseUrl });
  const q = async (sql, args) => (await db.query(sql, args)).rows;
  console.log('PostgreSQL', (await q('show server_version'))[0].server_version);
  const author = container && personal && mode === 'test' ? 'RexHua' : 'LocalUser';
  const owner = '10101010-1111-4111-8111-111111111111',
    other = randomUUID(),
    token = 'ads_' + randomToken(),
    session = randomToken(),
    second = randomToken();
  async function start() {
    app = createApp(site ?? db, { origin, attachmentStorage });
    await app.listen({ host: '127.0.0.1', port });
  }
  if (mode === 'exit') {
    assert.equal(
      (
        await q(
          'SELECT * FROM direct_apps WHERE NOT revoked OR NOT stopped OR active IS NOT NULL OR preview IS NOT NULL',
        )
      ).length,
      0,
    );
    assert.equal((await q('SELECT * FROM direct_grants WHERE NOT revoked')).length, 0);
    assert.equal((await q('SELECT * FROM direct_revisions WHERE NOT revoked')).length, 0);
    process.env.ICE_DIRECT_ENABLED = '0';
    await start();
    for (const path of ['/healthz', '/cli/README.md', '/cli/aidatastory.mjs'])
      assert.equal((await app.inject(path)).statusCode, 200);
    assert.equal((await app.inject('/_sandbox/host.js')).statusCode, 404);
    console.log('PASS zero approval restart, no direct route, static CLI and health');
  } else {
    if (!verify) {
      await mkdir(root, { mode: 0o700, recursive: true });
      await writeFile(join(root, 'backup-until'), new Date(Date.now() + 3600000).toISOString());
      if (!personal)
        await q(
          "DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='ice_executor') THEN CREATE ROLE ice_executor LOGIN NOINHERIT; CREATE ROLE ice_runtime LOGIN NOINHERIT; END IF; END $$",
        );
      // Fresh disposable fixture only. Never run this bootstrap on an installed database.
      await q(`CREATE ROLE ads_gate_dump LOGIN NOINHERIT;
        CREATE ROLE site_fixture LOGIN NOINHERIT;
        DO $$ BEGIN EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC',current_database()); END $$;
        GRANT USAGE ON SCHEMA public,sociosync TO ads_gate_dump;
        GRANT SELECT ON ALL TABLES IN SCHEMA public,sociosync TO ads_gate_dump;
        GRANT SELECT ON ALL SEQUENCES IN SCHEMA public,sociosync TO ads_gate_dump`);
      if (personal) {
        delete process.env.ICE_DIRECT_ENABLED;
        delete process.env.ICE_DIRECT_DATABASE_URL;
        delete process.env.ICE_DIRECT_EXECUTOR_URL;
        process.env.ICE_DIRECT_MAIN_POOL = '1';
        process.env.ICE_DIRECT_OWNER_ID = owner;
        if (!noFiles) attachmentStorage = syntheticStorage(root, owner);
        site = await installPersonal(q, role('aidatastory'));
      } else await q(await readFile(new URL('../experience-ops/direct.sql', import.meta.url), 'utf8'));
      await q(`GRANT SELECT ON public.direct_grants,public.direct_apps,public.direct_traffic,
        public.direct_operations,public.direct_revisions TO ads_gate_dump`);
      await q(
        "INSERT INTO users(id,email,password_hash,nickname,user_code) VALUES($1,'one@example.invalid','disabled','one',$3),($2,'two@example.invalid','disabled','two','OtherUser')",
        [owner, other, author],
      );
      await q(
        `WITH t AS (INSERT INTO machine_tokens(id,user_id,token_hash,label,expires_at,manage_assets,can_publish) VALUES(gen_random_uuid(),$1,$2,'synthetic',now()+interval '1 hour',true,true) RETURNING id) INSERT INTO direct_grants(${personal ? 'owner_id' : 'token_id'},files) SELECT ${personal ? '$1' : 'id'},$3 FROM t`,
        [owner, digest(token), !noFiles],
      );
      await q("INSERT INTO sessions VALUES($1,$2,now()+interval '1 hour')", [digest(second), other]);
    }
    await q("INSERT INTO sessions VALUES($1,$2,now()+interval '1 hour')", [digest(session), owner]);

    await start();
    const cli = fileURLToPath(new URL('../../cli/aidatastory.mjs', import.meta.url));
    async function run(command, code = 0, cwd = temp) {
      const result = await promisify(execFile)(
        process.execPath,
        [cli, ...(command === 'whoami' || command.startsWith('asset ') ? [] : ['app']), ...command.split(' '), '--json'],
        { cwd, env: { AIDATASTORY_TOKEN: token, AIDATASTORY_URL: origin, ADS_NO_KEYCHAIN: '1' } },
      ).catch((e) => e);
      assert.equal(result.code ?? 0, code, command + ' ' + result.stderr);
      return JSON.parse(code ? result.stderr : result.stdout);
    }
    let pub;
    if (!verify) {
      await run('init --template checklist --topic office');
      if (container) {
        if (!personal) await missingReader(databaseUrl);
        guard = syntheticLease(owner);
        await rm(join(root, 'backup-until'));
        process.env.ICE_DIRECT_OWNER_ID = owner;
      }
      if (personal) {
        await dynamicIdentity(q, run, owner, !noFiles);
        const path = join(temp, 'iceblue.app.json'),
          raw = await readFile(path),
          m = JSON.parse(raw);
        m.data.collections.tasks.uniqueIndexes = [['title']];
        await writeFile(path, JSON.stringify(m));
        assert.equal((await run('check --online', 2)).error.code, 'UNSUPPORTED_CAPABILITY');
        await writeFile(path, raw);
        const invalid = await app.inject({
          method: 'POST',
          url: '/api/v1/manage/apps',
          headers: { authorization: 'Bearer ' + token },
          payload: { op: 'check', schema: 'client', table: 'records' },
        });
        assert.equal(invalid.json().error.code, 'INVALID_ARGUMENT');
      }
      await run('check --online');
      pub = await run('create --publish --confirm');
      const manifest=JSON.parse(await readFile(join(temp,'iceblue.app.json'),'utf8'));
      assert.equal(pub.url,origin+'/APP/'+author+'/'+encodeURIComponent(manifest.title.split(' | ')[1])+'/');
      const v1=await app.inject({url:'/api/v1/manage/apps/operations/'+pub.operation_id,
        headers:{authorization:'Bearer '+token,'x-ads-address':'title-v1'}});
      assert.equal(v1.json().url,origin+'/APP/'+author+'/'+encodeURIComponent(manifest.title)+'/');
      const legacy=await app.inject({url:'/api/v1/manage/apps/operations/'+pub.operation_id,
        headers:{authorization:'Bearer '+token}});
      assert.equal(legacy.json().url,origin+'/APP/'+author+'/app-'+pub.asset_id+'/');
      const duplicate=join(temp,'duplicate');
      await mkdir(duplicate);
      await run('init --template checklist --topic office',0,duplicate);
      const conflict=(await run('create --publish --confirm',7,duplicate)).error;
      assert.equal(conflict.code,'PATH_CONFLICT');
      assert.equal(conflict.state,'rejected');
      console.log('PASS title URL, legacy receipt and same-kind conflict');
      assert.equal(pub.state, 'published');
      assert.deepEqual(await run('status --operation ' + pub.operation_id), pub);
      await run('create --publish --confirm', 7);
      console.log('CLI create/status/binding', pub.asset_id);
    } else
      pub = (
        await q(
          "SELECT a.asset_id,a.route FROM direct_apps a JOIN direct_revisions r ON r.id=a.active WHERE NOT (r.spec->'manifest' ? 'files') AND NOT a.revoked ORDER BY a.route LIMIT 1",
        )
      )[0];
    browser = await chromium.launch({ headless: true, args: ['--disable-background-networking'] });
    async function open(url, cookie = session) {
      const context = await browser.newContext();
      await context.route('**/*', (route) =>
        route
          .request()
          .url()
          .startsWith(origin + '/')
          ? route.continue()
          : route.abort(),
      );
      await context.addCookies([{ name: 'ads_session', value: cookie, url: origin }]);
      const page = await context.newPage();
      page.setDefaultTimeout(8000);
      page.on('pageerror', (e) => console.error(e.message));
      page.on('response', async (res) => {
        if (res.status() >= 400)
          console.log(res.status(), new URL(res.url()).pathname, await res.text().catch(() => ''));
      });
      await page.goto(url);
      const f = page.frameLocator('iframe');
      await f.locator('input').waitFor();
      return { page, f, call: (fn, arg) => page.frames()[1].evaluate(fn, arg) };
    }
    const url = pub.url ?? origin + pub.route;
    let view = await open(url);
    if (!verify) {
      await view.f.locator('input').fill('synthetic');
      await view.f.getByRole('button', { name: '写入' }).click();
      await view.f.getByText('synthetic', { exact: true }).waitFor();
      await app.close();
      await start();
      view = await open(url);
    }
    const rows = await view.call(() => IceBlue.collection('tasks').list());
    assert.equal(rows.items[0].value.title, 'synthetic');
    console.log('Chromium', browser.version(), 'SDK read OK');
    if (mode === 'stopped')
      assert.equal(
        await view.call(() =>
          IceBlue.collection('tasks')
            .create({ title: 'blocked' })
            .then(
              () => false,
              () => true,
            ),
        ),
        true,
      );
    if (!verify) {
      const row = rows.items[0];
      const checks = await view.call(async (row) => {
        const t = IceBlue.collection('tasks'),
          key = crypto.randomUUID();
        const updated = await t.update(row.id, { title: 'synthetic' }, 1, key);
        const receipt = await IceBlue.resolve(key);
        const conflict = await t.remove(row.id, 1).catch((e) => e.code);
        const failed = await IceBlue.commit([
          { op: 'create', collection: 'tasks', value: { title: 'rollback' } },
          { op: 'remove', collection: 'tasks', id: row.id, ifVersion: 1 },
        ]).catch((e) => e.code);
        return [updated.version, receipt.version, conflict, failed, (await t.list()).items.length];
      }, row);
      assert.deepEqual(checks, [2, 2, 'VERSION_CONFLICT', 'VERSION_CONFLICT', 1]);
      if (container) {
        assert.equal(
          (await q("SELECT backup_until='9999-12-31T00:00:00Z' AS ready FROM direct_apps"))[0].ready,
          true,
        );
        guard.setOwner(other);
        await run('check --online', 5);
        guard.setOwner(owner);
        guard.expire();
        await run('check --online', 5);
        assert.deepEqual(await run('status --operation ' + pub.operation_id), pub);
        assert.equal(
          await view.call(() =>
            IceBlue.collection('tasks')
              .create({ title: 'blocked' })
              .catch((e) => e.code),
          ),
          'BACKUP_STALE',
        );
        assert.equal(await view.call(async () => (await IceBlue.collection('tasks').list()).items.length), 1);
        delete process.env.ICE_APP_WRITE_LEASE;
        await run('check --online', 5);
        guard.renew();
        await run('check --online');
        console.log('PASS synthetic guard expired / absent / renewed, status and reads preserved');
        for (const setting of [other, '', 'invalid']) {
          process.env.ICE_DIRECT_OWNER_ID = setting;
          await run('check --online', 3);
          await run('status --operation ' + pub.operation_id, 3);
          assert.equal(
            await view.call(() =>
              IceBlue.collection('tasks')
                .list()
                .catch((e) => e.code),
            ),
            'NOT_FOUND',
          );
        }
        process.env.ICE_DIRECT_OWNER_ID = owner;
        for (const preview of [false, true]) {
          const denied = await app.inject({
            method: 'POST',
            url: '/_sandbox/open',
            headers: {
              origin,
              host: new URL(origin).host,
              'sec-fetch-mode': 'same-origin',
              'sec-fetch-site': 'same-origin',
              'x-ice-app': '1',
              cookie: 'ads_session=' + second,
            },
            payload: { path: new URL(url).pathname, preview },
          });
          assert.equal(denied.statusCode, 404);
          assert.equal(denied.json().code, 'NOT_FOUND');
        }
        console.log('PASS owner-only CLI / live session / binding / malformed setting');
        if (!personal) delete process.env.ICE_DIRECT_OWNER_ID;
      }
      if (!personal) {
        const peer = await open(url, second);
        assert.equal((await peer.call(() => IceBlue.collection('tasks').list())).items.length, 0);
        if (container) {
          process.env.ICE_DIRECT_OWNER_ID = owner;
          assert.equal(
            await peer.call(() =>
              IceBlue.collection('tasks')
                .list()
                .catch((e) => e.code),
            ),
            'NOT_FOUND',
          );
        }
      }
      const path = join(temp, 'iceblue.app.json'),
        m = JSON.parse(await readFile(path));
      m.data.schemaVersion = 2;
      m.data.collections.tasks.fields.priority = { type: 'number', default: 0 };
      m.data.collections.tasks.indexes = [['priority']];
      await writeFile(path, JSON.stringify(m));
      const id = pub.asset_id;
      const v2 = await run('deploy ' + id + ' --version 1 --publish --confirm');
      assert.equal(v2.url, url);
      assert.equal(
        await view.call(() =>
          IceBlue.collection('tasks')
            .list()
            .catch((e) => e.code),
        ),
        'NOT_FOUND',
      );
      view = await open(url);
      await view.call((id) => IceBlue.collection('tasks').update(id, { priority: 4 }, 2), row.id);
      await run('rollback ' + id + ' --version 2 --to ' + pub.revision_id + ' --confirm');
      view = await open(url);
      await view.call((id) => IceBlue.collection('tasks').update(id, { title: 'synthetic' }, 3), row.id);
      await run('deploy ' + id + ' --version 3 --publish --confirm');
      view = await open(url);
      assert.equal(
        (await view.call(() => IceBlue.collection('tasks').list(1, '', { priority: 4 }))).items.length,
        1,
      );
      m.title='预览演示 | Case A/B';
      await writeFile(path,JSON.stringify(m));
      const renamed=origin+'/APP/'+author+'/'+encodeURIComponent(m.title.split(' | ')[1])+'/';
      const preview = await run('deploy ' + id + ' --version 4 --preview');
      assert.equal(preview.url,renamed+'?preview=1');
      assert.equal((await app.inject(new URL(renamed).pathname)).statusCode,404);
      const live=await open(url);
      assert.equal((await live.call(() => IceBlue.collection('tasks').list())).items.length,1);
      const draft = await open(preview.url);
      assert.equal((await draft.call(() => IceBlue.collection('tasks').list())).items.length, 0);
      await draft.call(() => IceBlue.collection('tasks').create({ title: 'preview' }));
      const promoted=await run('publish ' + id + ' --revision ' + preview.revision_id + ' --version 5 --confirm');
      assert.equal(promoted.url,renamed);
      assert.equal((await app.inject(new URL(url).pathname)).statusCode,404);
      view = await open(promoted.url);
      const failWrite = () =>
        view.call(() =>
          IceBlue.collection('tasks')
            .create({ title: 'denied' })
            .then(
              () => false,
              (e) => e.code,
            ),
        );
      if (personal) await personalChecks(q, site, id, run, other, preview.operation_id);
      else if (container) {
        await existingReader(q, id, run, async () => {
          assert.equal((await view.call(() => IceBlue.collection('tasks').list())).items.length, 1);
          return failWrite();
        });
      }
      await q("UPDATE direct_apps SET backup_until=now()-interval '1 minute' WHERE asset_id=$1", [id]);
      assert.equal(await failWrite(), 'BACKUP_STALE');
      if (container) {
        await q("UPDATE direct_apps SET backup_until='-infinity' WHERE asset_id=$1", [id]);
        assert.equal(await failWrite(), 'BACKUP_STALE');
        await q("UPDATE direct_apps SET backup_until='9999-12-31T00:00:00Z' WHERE asset_id=$1", [id]);
      } else await q("UPDATE direct_apps SET backup_until=now()+interval '1 hour' WHERE asset_id=$1", [id]);
      await q('UPDATE direct_revisions SET revoked=true WHERE id=$1', [preview.revision_id]);
      assert.equal(await failWrite(), 'NOT_FOUND');
      await q('UPDATE direct_revisions SET revoked=false WHERE id=$1', [preview.revision_id]);
      await q('UPDATE direct_grants SET revoked=true');
      if (personal) assert.equal(await failWrite(), 'NOT_FOUND');
      await run('check --online', 3);
      await q('UPDATE direct_grants SET revoked=false');
      console.log(
        'PASS transaction rollback / actor / migration / stale binding / rollback / preview / promote',
      );
    }
    if (mode === 'test') {
      const asset = pub.asset_id,
        schema = 'ice_' + asset.replaceAll('-', '');
      const html = join(temp, 'dist', 'index.html'),
        original = await readFile(html);
      const dirs = () => import('node:fs/promises').then((fs) => fs.readdir(join(root, 'packages', asset)));
      const previous = await dirs();
      await q(
        'CREATE TABLE ' + schema + '.pressure AS SELECT gen_random_uuid() FROM generate_series(1,250000)',
      );
      await writeFile(html, Buffer.concat([original, Buffer.from('<!-- candidate -->')]));
      await run('deploy ' + asset + ' --version 6 --publish --confirm', 2);
      assert.deepEqual(await dirs(), previous);
      await writeFile(html, original);
      await run('deploy ' + asset + ' --version 6 --publish --confirm', 2);
      assert.deepEqual(await dirs(), previous);
      await q('DROP TABLE ' + schema + '.pressure');
      console.log('PASS post-freeze quota rollback / candidate removed / old package retained');
      if (process.env.DIRECT_LARGE === '1') {
        const media = join(temp, 'dist', 'pad.mp4');
        let version = 6;
        for (const n of [101, 128]) {
          await writeFile(media, Buffer.alloc(n * 1048576 - original.length, 1));
          const response = await run('deploy ' + asset + ' --version ' + version + ' --publish --confirm');
          assert.equal(response.version, ++version);
          console.log('PASS CLI package MiB', n);
        }
        await writeFile(media, Buffer.alloc(128 * 1048576 - original.length + 1, 1));
        await run('check', 2);
        console.log('PASS CLI package +1');
      }
    }
    if (verify) {
      const draft = await open(url + '?preview=1');
      assert.equal(
        (await draft.call(() => IceBlue.collection('tasks').list())).items[0].value.title,
        'preview',
      );
    }
    if (!noFiles && mode !== 'pg-only')
      await fileSmoke({
        temp,
        run,
        open,
        q,
        origin,
        second,
        verify,
        root,
        mode: personal && process.env.DIRECT_TEST_PAIR === '1' ? 'seed' : mode,
        ownerOnly: !!container,
        site,
        direct: attachmentStorage?.direct,
      });
    if (container) await checkReaders(q, noFiles ? 1 : 2);
    if (personal && (noFiles || process.env.DIRECT_TEST_PAIR === '1'))
      await restorePair({ docker, container, url: role('ads_gate_dump'), temp, root, id: pub.asset_id });
    if (container && personal && mode === 'test') {
      // Disposable container, generated IDs and synthetic checklist only.
      const home='/APP/RexHua/SocioSync/', preview=home+'?preview=1';
      const get=(url,cookie=session)=>app.inject({url,headers:{cookie:'ads_session='+cookie}});
      const before=await get(home);
      assert.equal(before.statusCode,404);
      assert.ok(!before.body.includes('/_sandbox/host.js'));
      const cwd=join(temp,'standard-preview');
      await mkdir(cwd);
      await run('init --template checklist --topic office',0,cwd);
      const file=join(cwd,'iceblue.app.json');
      const m=JSON.parse(await readFile(file,'utf8'));
      m.title='隔离清单 | SocioSync';
      await writeFile(file,JSON.stringify(m));
      await run('check --online',0,cwd);
      const created=await run('create --preview',0,cwd);
      const oldTitle='/APP/RexHua/'+encodeURIComponent(m.title)+'/?preview=1';
      assert.equal(created.url,origin+preview);
      assert.equal((await app.inject(home)).statusCode,404);
      const login='/login?sandbox='+encodeURIComponent(preview);
      assert.equal((await app.inject(preview)).headers.location,login);
      assert.equal((await get(login)).headers.location,preview);
      assert.equal((await get(preview)).statusCode,200);
      assert.equal((await get(preview,second)).statusCode,404);
      for(const path of [home,home+'?preview=0',home+'?work=synthetic']){
        assert.equal((await get(path)).statusCode,404);
        assert.equal((await get(path,second)).statusCode,404);
      }
      for(const flag of [true,false])for(const cookie of [session,second,'']){
        if(flag && cookie===session) continue;
        const denied=await app.inject({method:'POST',url:'/_sandbox/open',
          headers:{origin,host:new URL(origin).host,'sec-fetch-mode':'same-origin',
            'sec-fetch-site':'same-origin','x-ice-app':'1',cookie:'ads_session='+cookie},
          payload:{path:home,preview:flag}});
        assert.equal(denied.statusCode,404);
        assert.equal(denied.json().code,'NOT_FOUND');
      }
      assert.equal((await get(preview+'&preview=0')).statusCode,404);
      const draft=await open(created.url);
      await draft.call(()=>IceBlue.collection('tasks').create({title:'owner-marker'}));
      const updated=await run('deploy '+created.asset_id+' --version 1 --preview',0,cwd);
      assert.equal(updated.url,created.url);
      assert.equal(updated.asset_id,created.asset_id);
      await run('check --online',0,cwd);
      const queried=await run('asset get '+updated.asset_id,0,cwd);
      const listed=(await run('asset list --type ai_app',0,cwd)).items.find(x=>x.asset_id===created.asset_id);
      for(const item of [queried,listed]){
        assert.equal(item.title,m.title);
        assert.equal(item.open_url,updated.url);
      }
      assert.ok((await get('/workspace')).body.includes(preview));
      assert.deepEqual(await run('status --operation '+updated.operation_id,0,cwd),updated);
      for (const alias of [oldTitle,'/APP/RexHua/app-'+created.asset_id+'/?preview=1']) {
        const page=await open(origin+alias);
        assert.equal((await page.call(()=>IceBlue.collection('tasks').list())).items[0].value.title,'owner-marker');
      }
      const live=await run('publish '+created.asset_id+' --revision '+updated.revision_id+' --version 2 --confirm',0,cwd);
      assert.equal(live.url,origin+home);
      assert.equal((await app.inject(home)).statusCode,200);
      const published=await open(live.url);
      assert.equal((await published.call(()=>IceBlue.collection('tasks').list())).items.length,0);
      const remove='asset delete '+created.asset_id+' --version 3 --confirm';
      await run(remove,3,cwd);
      await q('UPDATE machine_tokens SET can_delete=true WHERE user_id=$1',[owner]);
      assert.equal((await run(remove,0,cwd)).status,'deleted');
      await run('check --online',4,cwd);
      const fresh=join(temp,'fresh-preview');
      await mkdir(fresh);
      await run('init --template checklist --topic office',0,fresh);
      await writeFile(join(fresh,'iceblue.app.json'),JSON.stringify(m));
      await run('check --online',0,fresh);
      assert.equal((await get(home)).body,before.body);
      assert.equal((await get(home+'?work=synthetic')).body,before.body);
      assert.equal((await get(preview)).statusCode,404);
      assert.equal((await run('create --preview',0,fresh)).url,origin+preview);
      console.log('PASS standard English route, scoped preview, publication, aliases, delete and reuse');
    }
    await q('DELETE FROM sessions WHERE token_hash=ANY($1)', [[digest(session), digest(second)]]);
  }
} catch (error) {
  console.error(error.message);
  throw error;
} finally {
  guard?.restore();
  await browser?.close();
  await app?.close();
  await site?.close();
  await db?.close();
  proxy?.close();
  if (container) docker('stop', '-t', '1', container);
  await rm(temp, { force: true, recursive: true });
}
