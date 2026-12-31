import { reconcile as inspect } from '../dist/assets/direct-maintenance.js';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import sharp from 'sharp';

export async function fileSmoke({
  temp,
  run,
  open,
  q,
  origin,
  second,
  verify,
  root,
  mode,
  ownerOnly,
  site,
  direct,
}) {
  const reconcile = (collect) => inspect(collect, site, direct);
  const dir = join(temp, 'with-files');
  let url, id;
  if (!verify) {
    await mkdir(dir);
    await run('init --template checklist --topic office --files images', 0, dir);
    const path = join(dir, 'iceblue.app.json'),
      m = JSON.parse(await readFile(path));
    m.title = '附件 | Files';
    m.files.docs = {
      accept: ['text/plain', 'text/markdown', 'text/csv', 'application/pdf'],
      maxBytes: 134217728,
      variants: [],
    };
    m.data.collections.tasks.fields.body = { type: 'file', policy: 'docs' };
    await writeFile(path, JSON.stringify(m));
    await run('check --online', 0, dir);
    const pub = await run('create --publish --confirm', 0, dir);
    assert.equal(pub.files, 'ready');
    url = pub.url;
    id = pub.asset_id;
  } else {
    const row = (
      await q(
        "SELECT a.asset_id,a.route FROM direct_apps a JOIN direct_revisions r ON r.id=a.active WHERE r.spec->'manifest' ? 'files' AND NOT a.revoked",
      )
    )[0];
    assert(row, 'Missing active file application');
    url = origin + row.route;
    id = row.asset_id;
  }
  const v = await open(url),
    s = 'ice_' + id.replaceAll('-', '');
  if (!verify) {
    const gif = await sharp(Buffer.from([255, 0, 0, 0, 255, 0]), {
      raw: { width: 1, height: 2, channels: 3, pageHeight: 1 },
    })
      .gif({ delay: [100, 100] })
      .toBuffer();
    assert.equal((await sharp(gif).metadata()).pages, 2);
    const sample = gif.toString('base64');
    const saved = await v.call(async (sample) => {
      const f = IceBlue.files,
        blob = new Blob([Uint8Array.from(atob(sample), (c) => c.charCodeAt(0))], { type: 'image/gif' });
      const key = crypto.randomUUID();
      const first = await f.upload(blob, { name: 'a.gif', operationId: key });
      const replay = await f.upload(blob, { name: 'a.gif', operationId: key });
      const second = await f.upload(blob, { name: 'b.gif' });
      const body = await f.upload(new Blob(['合成正文'], { type: 'text/markdown' }), {
        name: 'body.md',
        policy: 'docs',
      });
      const row = await IceBlue.collection('tasks').create({
        title: 'synthetic',
        photos: [first.id, second.id],
        body: body.id,
      });
      const conflict = await f.remove(first.id, first.version).catch((e) => e.code);
      const invalid = await IceBlue.collection('tasks')
        .update(row.id, { photos: [second.id, crypto.randomUUID()] }, row.version)
        .catch((e) => e.code);
      return { first, replay, second, body, row, conflict, invalid };
    }, sample);
    assert.equal(saved.first.id, saved.replay.id);
    assert.equal(saved.conflict, 'FILE_IN_USE');
    assert.equal(saved.invalid, 'INVALID_REFERENCE');
    assert.equal(saved.first.sha256, createHash('sha256').update(gif).digest('hex'));
    assert.equal((await q('SELECT count(*) n FROM ' + s + '.refs'))[0].n, '3');
    const configured = process.env.ICE_DIRECT_OWNER_ID;
    if (!site) {
      if (ownerOnly) delete process.env.ICE_DIRECT_OWNER_ID;
      const peer = await open(url, second);
      assert.equal(
        await peer.call((id) => IceBlue.files.stat(id).catch((e) => e.code), saved.first.id),
        'NOT_FOUND',
      );
      if (ownerOnly) {
        process.env.ICE_DIRECT_OWNER_ID = configured;
        assert.equal(
          await peer.call(() =>
            IceBlue.collection('tasks')
              .list()
              .catch((e) => e.code),
          ),
          'NOT_FOUND',
        );
        assert.equal(
          await peer.call((id) => IceBlue.files.read(id).catch((e) => e.code), saved.first.id),
          'NOT_FOUND',
        );
      }
    } else {
      assert.throws(() => direct({ actor: randomUUID(), owner: configured }), /NOT_FOUND/);
    }
    const download = v.page.waitForEvent('download');
    await v.call((id) => IceBlue.files.download(id), saved.first.id);
    const downloaded = await download;
    assert.deepEqual(await readFile(await downloaded.path()), gif);
    console.log('PASS GIF 2 frames / download / idempotent upload / multi-ref / cross-actor denial');
    if (mode === 'test') {
      // A restored row must never point into another actor, app or environment.
      const row = (await q('SELECT objects FROM ' + s + '.files WHERE id=$1', [saved.first.id]))[0];
      const restore = (objects) =>
        q('UPDATE ' + s + '.files SET objects=$2 WHERE id=$1', [saved.first.id, JSON.stringify(objects)]);
      try {
        for (const [position, value] of [
          [1, randomUUID()],
          [2, 'preview'],
          [3, '0'.repeat(64)],
          [4, saved.second.id],
        ]) {
          const changed = structuredClone(row.objects);
          const parts = changed[0].key.split('/');
          parts[position] = value;
          changed[0].key = parts.join('/');
          await restore(changed);
          assert.equal(
            await v.call((id) => IceBlue.files.read(id).catch((e) => e.code), saved.first.id),
            'OBJECT_DAMAGED',
          );
          await assert.rejects(reconcile(false), /OBJECT_DAMAGED/);
        }
      } finally {
        await restore(row.objects);
      }
      assert.equal((await reconcile(false)).damaged, 0);
      assert.equal(
        await v.call(async (id) => (await IceBlue.files.read(id)).size, saved.first.id),
        gif.length,
      );
      console.log('PASS restored object scope mismatch denied and repaired');
      if (ownerOnly) {
        const outsider = randomUUID();
        // The foreign row deliberately points at a different scope. Never open or collect it.
        await q(
          `INSERT INTO ${s}.files(preview,actor,id,policy,name,mime,bytes,reserved,operation_id,objects,state,expires_at)
          SELECT preview,$1,gen_random_uuid(),policy,name,mime,bytes,reserved,gen_random_uuid(),objects,'deleted',now()-interval '1 day'
          FROM ${s}.files LIMIT 1`,
          [outsider],
        );
        try {
          const report = await reconcile(true);
          assert.equal(report.checked, 7);
          assert.equal(report.unknownObjectsChecked, false);
          assert.equal((await q(`SELECT FROM ${s}.files WHERE actor=$1`, [outsider])).length, 1);
          process.env.ICE_DIRECT_OWNER_ID = outsider;
          assert.equal((await reconcile(false)).checked, 0);
          assert.equal((await reconcile(true)).removed, 0);
          delete process.env.ICE_DIRECT_OWNER_ID;
          await assert.rejects(
            reconcile(false),
            site ? /SERVICE_NOT_READY|INVALID_ARGUMENT/ : /OBJECT_DAMAGED/,
          );
        } finally {
          process.env.ICE_DIRECT_OWNER_ID = configured;
          await q(`DELETE FROM ${s}.files WHERE actor=$1`, [outsider]);
        }
        console.log('PASS maintenance skips foreign assets and actors, shared audit still sees both');
      }
      const checks = await v.call(async () => {
        const f = IceBlue.files,
          ac = new AbortController();
        const put = (bytes, opts) =>
          f.upload(new Blob([bytes], { type: 'text/plain' }), { policy: 'docs', name: 'a.txt', ...opts });
        const cancelled = await put('x', { signal: ac.signal, onProgress: () => ac.abort() }).catch(
          (e) => e.name,
        );
        const bad = await put(new Uint8Array([0])).catch((e) => e.code);
        const file = await put('x'.repeat(3145729));
        const same = (await f.read(file.id)).size;
        await f.remove(file.id, file.version);
        return [cancelled, bad, same, await f.stat(file.id).catch((e) => e.code)];
      });
      assert.deepEqual(checks, ['AbortError', 'INVALID_FILE', 3145729, 'NOT_FOUND']);
      await q(
        'UPDATE ' +
          s +
          ".files SET expires_at=now()-interval '1 day',protected_until=now()+interval '1 hour' WHERE state='deleted'",
      );
      assert.equal((await reconcile(true)).removed, 0);
      await q('UPDATE ' + s + ".files SET protected_until=null WHERE state='deleted'");
      const collected = await reconcile(true);
      assert.equal(collected.removed, 3);
      assert.equal(collected.damaged + collected.unknown, 0);
      console.log('PASS retention and physical collection', collected);
      const actor = (await q('SELECT owner_id FROM direct_apps WHERE asset_id=$1', [id]))[0].owner_id;
      const subject = await v.call(() =>
        IceBlue.files.upload(new Blob(['a,b'], { type: 'text/csv' }), { policy: 'docs', name: 'quota.csv' }),
      );
      const request = () =>
        v.call(
          (id) =>
            IceBlue.files.stat(id).then(
              () => true,
              (e) => e.code,
            ),
          subject.id,
        );
      for (const [scope, requests, bytes] of [
        ['app', 1200, 2147483648],
        [actor, 360, 805306368],
      ]) {
        const set = (n, b) =>
          q(
            "UPDATE direct_traffic SET minute=date_trunc('minute',now()),hour=date_trunc('hour',now()),requests=$3,bytes=$4 WHERE asset_id=$1 AND subject=$2",
            [id, scope, n, b],
          );
        await set(requests - 1, 0);
        assert.equal(await request(), true);
        assert.equal(await request(), 'QUOTA_EXCEEDED');
        await set(0, bytes - 1);
        assert.equal(await request(), 'QUOTA_EXCEEDED');
        await set(0, Math.floor(bytes * 0.8) - 1);
        assert.equal(await request(), true);
        await set(0, 0);
      }
      await q(
        "UPDATE direct_traffic SET requests=1200,minute=date_trunc('minute',now()) WHERE asset_id=$1 AND subject='app'",
        [id],
      );
      assert.equal(await v.call((x) => IceBlue.files.remove(x.id, x.version), subject), true);
      await q(
        "UPDATE direct_traffic SET minute=now()-interval '2 minutes',hour=now()-interval '2 hours' WHERE asset_id=$1",
        [id],
      );
      assert.equal(
        await v.call(
          (id) =>
            IceBlue.files.stat(id).then(
              () => true,
              (e) => e.code,
            ),
          saved.first.id,
        ),
        true,
      );
      console.log('PASS app and actor limits, alerts, window reset and cleanup exemption');
      if (process.env.DIRECT_LARGE === '1') {
        for (const mb of [101, 128]) {
          const got = await v.call(async (mb) => {
            const block = new Uint8Array(1048576).fill(97);
            const f = await IceBlue.files.upload(new Blob(Array(mb).fill(block), { type: 'text/plain' }), {
              policy: 'docs',
              name: 'large.txt',
            });
            return [f.bytes, f.sha256];
          }, mb);
          const hash = createHash('sha256');
          for (let n = 0; n < mb; n++) hash.update(Buffer.alloc(1048576, 97));
          assert.deepEqual(got, [mb * 1048576, hash.digest('hex')]);
          console.log('PASS SDK TXT MiB', mb);
        }
        const over = await v.call(async () => {
          const block = new Uint8Array(1048576).fill(97);
          return IceBlue.files
            .upload(new Blob([...Array(128).fill(block), 'a'], { type: 'text/plain' }), {
              policy: 'docs',
              name: 'large.txt',
            })
            .catch((e) => e.code);
        });
        assert.equal(over, 'QUOTA_EXCEEDED');
        const at = await v.call(async (sample) => {
          const blob = Uint8Array.from(atob(sample), (c) => c.charCodeAt(0));
          const exact = new Blob([blob, new Uint8Array(16777216 - blob.length)], { type: 'image/gif' });
          const f = await IceBlue.files.upload(exact, { name: 'big.gif' });
          const over = await IceBlue.files
            .upload(new Blob([exact, '0'], { type: 'image/gif' }), { name: 'big.gif' })
            .catch((e) => e.code);
          return [f.bytes, over];
        }, sample);
        assert.deepEqual(at, [16777216, 'QUOTA_EXCEEDED']);
        console.log('PASS GIF 16 MiB / GIF and TXT +1');
      }
      const op = randomUUID();
      await q(`CREATE FUNCTION synthetic_fail() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN IF NEW.state='pending' THEN RAISE EXCEPTION 'synthetic'; END IF; RETURN NEW; END$$;
 CREATE TRIGGER fail BEFORE UPDATE ON ${s}.files FOR EACH ROW EXECUTE FUNCTION synthetic_fail()`);
      const replay = () =>
        v.call(
          async (operationId) =>
            IceBlue.files
              .upload(new Blob(['abc'], { type: 'text/plain' }), {
                operationId,
                policy: 'docs',
                name: 'abc.txt',
              })
              .catch((e) => e.code),
          op,
        );
      assert.equal(await replay(), 'SERVICE_NOT_READY');
      const prepared = (await q('SELECT * FROM ' + s + '.files WHERE operation_id=$1', [op]))[0];
      assert.equal(prepared.state, 'prepared');
      assert.equal((await stat(join(root, 'objects', prepared.objects[0].key))).size, 3);
      await q('DROP TRIGGER fail ON ' + s + '.files');
      assert.equal((await replay()).id, prepared.id);
      console.log('PASS object written, PG rejected, immutable retry');
      console.log('PASS abort / invalid UTF-8 controls / chunk boundary / logical deletion');
    }
  }
  const refs = await q('SELECT field,file_id FROM ' + s + '.refs WHERE NOT preview ORDER BY field,file_id');
  assert.equal(refs.length, 3);
  const expected = await q('SELECT id,objects FROM ' + s + ".files WHERE state='active' AND NOT preview");
  assert.equal(expected.length, 3);
  const actual = await v.call(async () => {
    const { value } = (await IceBlue.collection('tasks').list()).items[0];
    const digest = async (b) =>
      Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer())), (x) =>
        x.toString(16).padStart(2, '0'),
      ).join('');
    return Promise.all(
      [...value.photos, value.body].map(async (id) => {
        const meta = await IceBlue.files.stat(id);
        return { id, meta: meta.sha256, digest: await digest(await IceBlue.files.read(id)) };
      }),
    );
  });
  const stored = (await q('SELECT value FROM ' + s + '.records WHERE NOT preview'))[0].value;
  assert.deepEqual(
    actual.map((x) => x.id),
    [...stored.photos, stored.body],
  );
  assert.deepEqual(refs.map((x) => x.file_id).sort(), actual.map((x) => x.id).sort());
  for (const item of actual) {
    const original = expected.find((x) => x.id === item.id).objects.find((x) => x.variant === 'original');
    assert.equal(item.meta, original.sha256);
    assert.equal(item.digest, original.sha256);
  }
  const read = await v.call(async () => {
    const { value } = (await IceBlue.collection('tasks').list()).items[0],
      f = IceBlue.files;
    const id = value.photos[0],
      stat = await f.stat(id);
    const b = await f.read(id),
      thumb = await f.read(id, { variant: 'thumb' }),
      display = await f.read(id, { variant: 'display' });
    return [
      stat.mime,
      b.type,
      b.size === stat.bytes,
      thumb.type,
      display.type,
      await (await f.read(value.body)).text(),
      value.photos.length,
    ];
  });
  assert.deepEqual(read, ['image/gif', 'image/gif', true, 'image/webp', 'image/webp', '合成正文', 2]);
  if (mode === 'test') {
    const active = (
      await q(
        'SELECT r.id,r.spec FROM direct_revisions r JOIN direct_apps a ON a.active=r.id WHERE a.asset_id=$1',
        [id],
      )
    )[0];
    const altered = structuredClone(active.spec);
    altered.files.find((f) => f.path === 'index.html').sha256 = '0'.repeat(64);
    await q('UPDATE direct_revisions SET spec=$2 WHERE id=$1', [active.id, altered]);
    const denied = v.page.waitForResponse((res) => res.url() === origin + '/_sandbox/open');
    await v.page.reload();
    assert.equal((await denied).status(), 503);
    await q('UPDATE direct_revisions SET spec=$2 WHERE id=$1', [active.id, active.spec]);
    console.log('PASS frozen entry digest mismatch refused even with intact volume');
  }
  console.log('PASS SDK original / thumb / display / Markdown / ordered photos');
}
