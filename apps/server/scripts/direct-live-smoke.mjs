import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { randomToken, digest } from '../dist/identity/security.js';

export function liveSchema(m) {
  const fields = {};
  for (const [type, names] of Object.entries({
    string: 'work_id title summary tags excerpt updated_at request_hash',
    number: 'master_v post_v seq',
    boolean: 'archived is_final',
  }))
    for (const k of names.split(' ')) fields[k] = { type, required: true };
  const image = { type: 'file', policy: 'images' };
  Object.assign(fields, {
    body_file: { type: 'file', policy: 'docs', required: true },
    images: { type: 'files', policy: 'images', maxItems: 100 },
    cover: image,
  });
  Object.assign(m.data.collections, {
    articles: { fields, uniqueIndexes: [['work_id']] },
    revisions: { fields, uniqueIndexes: [['work_id', 'seq']] },
    media: { fields: { hash: { type: 'string' }, file: image }, uniqueIndexes: [['hash']] },
  });
  m.files = {
    docs: { accept: ['text/plain'], maxBytes: 4194304, variants: [] },
    images: { accept: ['image/png'], maxBytes: 16777216, variants: ['thumb', 'display'] },
  };
}
export async function testBridge({ origin, q, temp, owner, token, before, asset }) {
  const keys = { manage: token };
  for (const scope of ['read', 'write', 'import']) {
    keys[scope] = 'ads_' + randomToken();
    await q(
      `WITH t AS (INSERT INTO machine_tokens(id,user_id,label,token_hash,expires_at)
   VALUES(gen_random_uuid(),$1,'synthetic',$2,now()+interval '1 hour') RETURNING id)
   INSERT INTO sociosync.grants(token_id,scope) SELECT id,$3 FROM t`,
      [owner, digest(keys[scope]), scope],
    );
  }
  const cli =
    process.env.DIRECT_TEST_LEGACY_CLI ??
    fileURLToPath(new URL('../../cli/aidatastory.mjs', import.meta.url));
  async function call(action, body, scope = 'write', code = 0) {
    const path = join(temp, 'sample.' + (Buffer.isBuffer(body) ? 'png' : 'json'));
    if (body) await writeFile(path, Buffer.isBuffer(body) ? body : JSON.stringify(body));
    const r = await promisify(execFile)(
      process.execPath,
      [cli, 'sociosync', action, '--json', ...(body ? ['--file', path] : [])],
      { cwd: temp, env: { AIDATASTORY_TOKEN: keys[scope], AIDATASTORY_URL: origin, ADS_NO_KEYCHAIN: '1' } },
    ).catch((e) => e);
    assert.equal(r.code ?? 0, code, action + ' ' + r.stderr);
    if (!code) return JSON.parse(r.stdout);
  }
  const id = randomUUID(),
    key = randomUUID(),
    draft = { title: 'Original' };
  const original = await call('create', { id, key, base: 0, draft });
  assert.equal(original.seq, 1);
  const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#0044cc' } })
    .png()
    .toBuffer();
  const snap = () => IceBlue.migration.snapshot();
  before.page.once('dialog', (d) => d.dismiss());
  await assert.rejects(before.call(snap));
  before.page.once('dialog', (d) => d.accept());
  const stale = await before.call(snap);
  assert.equal(stale.assetId, asset);
  assert.equal(stale.ownerId, owner);
  assert.equal(stale.preview, false);
  assert.equal(stale.historyCount, 1);
  const { hash } = await call('upload', png);
  assert.equal(
    await before.call((d) => IceBlue.migration.images(d).catch((e) => e.code), stale.digest),
    'SNAPSHOT_CHANGED',
  );
  return {
    id,
    async migrate(view) {
      await call('create', { id: randomUUID(), key: randomUUID(), base: 0, draft }, 'write', 7);
      await call('upload', png, 'write', 7);
      view.page.once('dialog', (d) => d.accept());
      const now = await view.call(snap);
      assert.equal(now.imageCount, 1);
      const images = await view.call((d) => IceBlue.migration.images(d, ''), now.digest);
      assert.deepEqual(images, { items: [{ hash, bytes: png.length, mime: 'image/png' }], after: '' });
      const image = await view.call(
        async ({ digest, hash }) =>
          Array.from(new Uint8Array(await (await IceBlue.migration.image(digest, hash)).arrayBuffer())),
        { digest: now.digest, hash },
      );
      assert.deepEqual(Buffer.from(image), png);
      const {
        items: [entry],
        after,
      } = await view.call((d) => IceBlue.migration.history(d, ''), now.digest);
      assert.equal(after, '');
      assert.equal(
        entry.state,
        (await q('SELECT state::text FROM sociosync.history WHERE owner_id=$1 AND id=$2', [owner, id]))[0]
          .state,
      );
      if (process.env.DIRECT_TEST_FIRST) {
        await view.f.getByRole('button', { name: '导入旧作品' }).click();
        await view.f.getByRole('button', { name: '确认导入' }).click();
        await view.f.getByText(/已核对导入摘要/).waitFor({ timeout: 30000 });
        console.log('PASS supplied first bundle and verified import');
        return;
      }
      await view.call(async (entry) => {
        const { command, signature, label, at, state, id, seq } = entry;
        const doc = { format: 'ow4-v1', command, signature, label, at, state, assets: {} };
        const file = await IceBlue.files.upload(new Blob([JSON.stringify(doc)], { type: 'text/plain' }), {
          name: 'body.txt',
          policy: 'docs',
        });
        await IceBlue.collection('articles').create({
          work_id: id,
          seq,
          request_hash: signature,
          updated_at: at,
          body_file: file.id,
          title: 'Original',
          summary: '',
          tags: '[]',
          excerpt: '',
          images: [],
          master_v: 1,
          post_v: 0,
          archived: false,
          is_final: false,
        });
      }, entry);
    },
    async verify(view) {
      assert.equal(await view.call(() => typeof IceBlue.migration), 'undefined');
      await call('list', null, 'manage', 3);
      await call('list', null, 'import', 3);
      const current = await call('get', { id }, 'read');
      assert.equal(current.seq, 1);
      assert.equal((await call('resolve', { key, id })).id, id);
      const update = { id, key: randomUUID(), base: 1, draft: { ...current.master, title: 'Updated' } };
      await call('update', update, 'read', 3);
      const result = await call('update', update);
      assert.equal(result.seq, 2);
      assert.deepEqual(await call('update', update), result);
      await call('update', { ...update, key: randomUUID() }, 'write', 7);
      assert.equal((await call('resolve', { id, key: update.key })).seq, 2);
      assert.equal((await call('history', { id })).length, 2);
      assert.equal((await call('upload', png)).hash, hash);
      const check = await view.call(async () => {
        const row = (await IceBlue.collection('articles').list()).items[0];
        const rev = (await IceBlue.collection('revisions').list()).items[0];
        const media = (await IceBlue.collection('media').list()).items[0];
        const doc = JSON.parse(await (await IceBlue.files.read(row.value.body_file)).text());
        return [
          row.version,
          row.value.seq,
          rev.value.seq,
          JSON.parse(doc.state).master.title,
          media.value.hash,
          (await IceBlue.files.read(media.value.file)).size,
        ];
      });
      assert.deepEqual(check, [2, 2, 1, 'Updated', hash, png.length]);
      // Reuse an SDK operation ID with a distinct business request. Reject after fileFinish
      // and verify the failed request leaves neither a pending file nor an orphan object.
      const duplicate = randomUUID();
      await view.call(async (key) => {
        const media = IceBlue.collection('media'),
          r = (await media.list()).items[0];
        await media.update(r.id, r.value, r.version, key);
      }, duplicate);
      await call(
        'update',
        { id, key: duplicate, base: 2, draft: { ...result.master, title: 'Conflict' } },
        'write',
        7,
      );
      const ns = 'ice_' + asset.replaceAll('-', '');
      assert.equal((await q('SELECT count(*)::int n FROM ' + ns + ".files WHERE state<>'active'"))[0].n, 0);
      assert.equal((await call('get', { id }, 'read')).seq, 2);
      console.log('PASS failed commit removes prepared file and preserves current revision');
      assert.equal(
        (await q('SELECT count(*)::int n FROM sociosync.history WHERE owner_id=$1', [owner]))[0].n,
        1,
      );
      console.log(
        'PASS host consent, stale snapshot, exact history and images, isolated scope, SDK to legacy CLI and back, replay and archive',
      );
    },
    async drift() {
      await call('create', { id: randomUUID(), key: randomUUID(), base: 0, draft: { title: 'Additional' } });
    },
    async frozen() {
      await call('upload', png, 'write', 7);
      assert.equal((await call('get', { id }, 'read')).seq, 2);
    },
  };
}
