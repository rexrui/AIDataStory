import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { unzipSync } from 'fflate'
import sharp from 'sharp'
import { createApp } from '../dist/app.js'
import { openDb } from '../dist/db.js'
import { csrfFor } from '../dist/identity/security.js'

const origin = 'http://127.0.0.1:60999',
  root = '/APP/RexHua/SocioSync/api/'
const ok = (r) => {
  assert.equal(r.statusCode, 200, r.body)
  return r.json()
}
async function setup(t) {
  const db = await openDb({ dataDir: 'memory://' }),
    files = new Map()
  const app = createApp(db, {
    origin,
    attachmentStorage: {
      async write(file, { bytes }) {
        assert.equal(file.access, 'private')
        files.set(file.id, bytes)
      },
      async read(file) {
        return files.get(file.id)
      },
      async remove(file) {
        files.delete(file.id)
      },
    },
  })
  t.after(async () => {
    await app.close()
    await db.close()
  })
  async function account(n, login = false) {
    const payload = { user_code: 'Test_' + n, nickname: n, email: n + '@example.test', password: 'test-only' }
    const r = await app.inject({
      method: 'POST',
      url: login ? '/login' : '/register',
      headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams(payload).toString(),
    })
    assert.equal(r.statusCode, 303)
    const cookie = r.headers['set-cookie'].split(';')[0],
      csrf = csrfFor(cookie.split('=')[1])
    const post = (path, payload = {}, extra = {}) =>
      app.inject({
        method: 'POST',
        url: root + path,
        headers: { origin, cookie, 'x-csrf-token': csrf, ...extra },
        payload,
      })
    const image = (hash) => app.inject({ url: root + 'asset/' + hash, headers: { cookie } })
    return { post, image, csrf, cookie }
  }
  return { app, db, account }
}
test('owner scope, original GIF, session concurrency, history, snapshots and manual observations', async (t) => {
  const { account } = await setup(t),
    a = await account('Alpha'),
    b = await account('Beta'),
    other = await account('Alpha', true)
  const id = uuid(),
    key = uuid()
  assert.equal((await a.post('list', {}, { 'x-csrf-token': 'bad' })).statusCode, 403)
  assert.equal((await a.post('list', {}, { origin: 'https://invalid.example' })).statusCode, 403)
  assert.equal((await a.post('wechat')).statusCode, 503)
  const bytes = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'blue' } })
    .gif()
    .toBuffer()
  const headers = { 'content-type': 'application/octet-stream' }
  assert.equal((await a.post('upload', Buffer.from('GIF89a'), headers)).statusCode, 409)
  const { hash } = ok(await a.post('upload', bytes, headers))
  assert.deepEqual((await other.image(hash)).rawPayload, bytes)
  assert.equal((await b.image(hash)).statusCode, 404)
  const photo = { id: uuid(), name: 'sample.gif', source: '合成', caption: '图', hash }
  const title = '原创练习',
    draft = {
      title,
      photos: [photo],
      cover: photo.id,
      body: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: '正文' }] },
          { type: 'picture', attrs: { slot: photo.id } },
        ],
      },
    }
  const create = { op: 'save', id, key, base: 0, draft }
  assert.equal((await b.post('command', create)).statusCode, 409)
  const first = ok(await a.post('command', create))
  assert.equal(first.seq, 1)
  assert.deepEqual(ok(await other.post('get', { id })), first)
  assert.deepEqual(ok(await b.post('list')), [])
  assert.equal((await b.post('history', { id })).statusCode, 404)
  assert.deepEqual(ok(await other.post('command', create)), first)
  assert.equal((await a.post('command', { ...create, draft: { title: '不同' } })).statusCode, 409)
  const race = await Promise.all(
    [a, other].map((x) => x.post('command', { op: 'final', id, key: uuid(), base: 1 })),
  )
  assert.deepEqual(race.map((r) => r.statusCode).sort(), [200, 409])
  assert.equal((await a.post('resolve', { id, key })).statusCode, 409)
  assert.deepEqual(ok(await a.post('command', create)), first)
  assert.deepEqual(ok(await a.post('get', { id, version: 1 })), first)
  let item = ok(await a.post('get', { id }))
  const act = async (op, fields = {}, extra = {}) =>
    (item = ok(
      await other.post('command', {
        op,
        fields,
        id,
        key: uuid(),
        base: item.seq,
        rid: item.records?.[0]?.id,
        ...extra,
      }),
    ))
  const accountName = 'test_account',
    checked = 'yes'
  await act('derive', { account: accountName, alias: '测试' })
  await act('direct', {
    title,
    account: accountName,
    work: 'W-A',
    branch: 'receipt',
    receipt: 'QA-1',
    note: '合成确认',
    when: '2024-01-01T10:05',
    checked,
  })
  await act('observe', { when: '2024-01-01T10:19', readings: '13', checked })
  assert.equal(item.records[0].observations.length, 1)
  await act('review', { checked, text: '复盘笔记' })
  assert.equal(item.records[0].reviews[0].text, '复盘笔记')
  const publication = {
    workId: id,
    title,
    source: 'https://mp.weixin.qq.com/s/QAExampleOnly000000001',
    published: '2024-01-01T10:05:00+08:00',
    account: accountName,
    collection: '',
    original: true,
    tipEntry: false,
    notice: '',
    blocks: [{ tag: 'section', text: '', style: '', image: 'gif', breaks: 0 }],
  }
  const snap = { publication, sourceKind: 'master', sourceVersion: 1, confirmed: true }
  assert.equal(ok(await a.post('publication-preview', { id, base: item.seq, ...snap })).blocks[0].gif, true)
  await act('attachPublication', {}, snap)
  assert.equal(item.publications.length, 1)
  assert.equal(
    (await a.post('command', { op: 'attachPublication', id, base: item.seq, key: uuid(), ...snap }))
      .statusCode,
    409,
  )
  await act('restore', {}, { v: 1 })
  assert.equal(item.master.v, 3)
  assert.equal(ok(await a.post('history', { id })).length, item.seq)
  assert.deepEqual(ok(await a.post('report')).items, [item])
  assert.equal(ok(await a.post('weekly')).metrics.length, 3)
})
test('real CLI, explicit grants, legacy denial and revocation', async (t) => {
  const { app, account } = await setup(t),
    a = await account('Clitest')
  const url = await app.listen({ port: 0, host: '127.0.0.1' })
  const cli = (token, op, body, code = 0, extra = []) =>
    new Promise((resolve, reject) => {
      const p = spawn(
        process.execPath,
        ['../cli/aidatastory.mjs', '--json', ...(op === 'whoami' ? [op] : ['sociosync', op]), ...extra],
        { env: { ADS_NO_KEYCHAIN: '1', AIDATASTORY_URL: url, AIDATASTORY_TOKEN: token } },
      )
      let out = '',
        err = ''
      p.stdout.on('data', (s) => (out += s))
      p.stderr.on('data', (s) => (err += s))
      p.on('error', reject)
      p.on('close', (n) =>
        n === code ? resolve(code ? null : JSON.parse(out)) : reject(new Error(n + ' ' + err)),
      )
      p.stdin.end(JSON.stringify(body))
    })
  const form = (data) =>
    app.inject({
      url: '/settings/tokens',
      method: 'POST',
      headers: { cookie: a.cookie, origin, 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams({ csrf: a.csrf, ...data }).toString(),
    })
  const legacy = (
    await form({ action: 'issue', label: 'legacy', manage_assets: '1', private_read: '1' })
  ).body.match(/ads_[a-f0-9]{64}/)[0]
  const write = ok(await a.post('token', { scope: 'write' })),
    read = ok(await a.post('token', { scope: 'read' }))
  const id = uuid(),
    create = { id, key: uuid(), base: 0, draft: { title: '测试' } }
  assert.deepEqual((await cli(write.token, 'whoami')).scopes, ['sociosync:write'])
  await cli(legacy, 'list', undefined, 3)
  await cli(read.token, 'create', create, 3)
  const dir = await mkdtemp(join(tmpdir(), 'ow5-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'sample.png')
  await writeFile(
    file,
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
      .png()
      .toBuffer(),
  )
  const { hash } = await cli(write.token, 'upload', undefined, 0, ['--file', file])
  assert.match(hash, /^[a-f0-9]{64}$/)
  const first = await cli(write.token, 'create', create)
  assert.equal(first.seq, 1)
  assert.equal(first.current_url, url + '/APP/RexHua/SocioSync/?work=' + id)
  assert.equal((await app.inject({ url: root + 'item/' + id })).statusCode, 401)
  assert.equal(ok(await app.inject({ url: root + 'item/' + id, headers: { cookie: a.cookie } })).id, id)
  assert.deepEqual(await cli(read.token, 'get', { id }), first)
  assert.deepEqual(await cli(read.token, 'resolve', { id, key: create.key }), first)
  assert.equal(await cli(read.token, 'resolve', { id, key: uuid() }), null)
  const update = { id, key: uuid(), base: 1, draft: { ...first.master, title: '修改' } }
  assert.equal((await cli(write.token, 'update', update)).seq, 2)
  await cli(write.token, 'update', { ...update, key: uuid() }, 7)
  assert.equal((await cli(read.token, 'history', { id })).length, 2)
  assert.equal((await cli(read.token, 'list'))[0].master.title, '修改')
  assert.equal((await form({ action: 'revoke', id: write.id })).statusCode, 303)
  await cli(write.token, 'list', undefined, 3)
})
test('two original GIFs, separate cover and version-bound handoff ZIP', async (t) => {
  const { account } = await setup(t),
    a = await account('Package'),
    b = await account('Others')
  const photos = [],
    originals = []
  for (const background of ['red', 'green', 'blue']) {
    const img = sharp({ create: { width: 3, height: 4, channels: 3, background } })
    const bytes = await (background === 'blue' ? img.png() : img.gif()).toBuffer()
    originals.push(bytes)
    const { hash } = ok(await a.post('upload', bytes, { 'content-type': 'application/octet-stream' }))
    photos.push({ hash, id: uuid(), name: background, source: '合成', caption: '' })
  }
  const id = uuid()
  let item = { seq: 0 }
  const act = async (op, fields = {}, extra = {}) =>
    (item = ok(await a.post('command', { id, key: uuid(), base: item.seq, op, fields, ...extra })))
  const body = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: '文稿' }] },
      ...photos.slice(0, 2).map((p) => ({ type: 'picture', attrs: { slot: p.id } })),
    ],
  }
  await act('save', {}, { draft: { title: '交接', photos, cover: photos[2].id, body } })
  await act('final')
  await act('derive', { alias: '测试', account: 'test' })
  const preview = ok(
    await a.post('wechat-preview', { id, kind: 'post', base: item.seq, version: item.post.v }),
  )
  assert.equal(preview.gifs.length, 2)
  assert.equal(preview.cover, photos[2].hash)
  await act('approve', { facts: 'yes', rights: 'yes' })
  await act('consent', { checked: 'yes' })
  const data = { id, base: item.seq, rid: item.records[0].id }
  assert.deepEqual(ok(await a.post('check', data)), [])
  const zip = await a.post('package', data)
  assert.equal(zip.statusCode, 200)
  const entries = unzipSync(zip.rawPayload)
  for (const [n, name] of ['01.gif', '02.gif', '封面.png'].entries())
    assert.deepEqual(Buffer.from(entries[name]), originals[n])
  assert.equal((await b.post('package', data)).statusCode, 404)
  assert.equal((await a.post('package', { ...data, base: 1 })).statusCode, 409)
  await act('take', { method: 'ZIP' }, { rid: data.rid })
  await act('uncertain', {}, { rid: data.rid })
  assert.equal((await a.post('package', { ...data, base: item.seq })).statusCode, 409)
  assert.equal((await a.post('command', { id, key: uuid(), op: 'archive', base: item.seq })).statusCode, 409)
})
test('isolated 024 upgrade and reopen without automatic migrations', async (t) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ow5-db-'))
  t.after(() => rm(dataDir, { recursive: true, force: true }))
  let db = await openDb({ dataDir })
  await db.query('DROP VIEW sociosync_current')
  await db.query('DROP TABLE sociosync_history,sociosync_images,sociosync_grants')
  await db.query("DELETE FROM ads_schema_migrations WHERE filename='025-sociosync.sql'")
  await db.close()
  db = await openDb({ dataDir })
  const app = createApp(db, { origin })
  const reg = await app.inject({
    method: 'POST',
    url: '/register',
    headers: { origin, 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'email=restart%40example.test&user_code=Restart_01&password=test-only&nickname=Restart',
  })
  const cookie = reg.headers['set-cookie'].split(';')[0],
    headers = { origin, cookie, 'x-csrf-token': csrfFor(cookie.split('=')[1]) }
  const id = uuid()
  const item = ok(
    await app.inject({
      method: 'POST',
      url: root + 'command',
      headers,
      payload: { op: 'save', id, key: uuid(), base: 0, draft: { title: '冷启动' } },
    }),
  )
  await app.close()
  await db.close()
  db = await openDb({ dataDir, migrate: false })
  const restarted = createApp(db, { origin })
  try {
    assert.deepEqual(
      ok(await restarted.inject({ method: 'POST', url: root + 'get', headers, payload: { id } })),
      item,
    )
  } finally {
    await restarted.close()
    await db.close()
  }
})

test('concurrent cross-work article deduplication is scoped to the owner', async (t) => {
  const { account } = await setup(t),
    a = await account('RaceA'),
    b = await account('RaceB')
  const create = async (client, id) =>
    ok(await client.post('command', { id, key: uuid(), base: 0, op: 'save', draft: { title: '测试' } }))
  const ids = [uuid(), uuid()]
  for (const id of ids) await create(a, id)
  const attach = (client, id) =>
    client.post('command', {
      id,
      key: uuid(),
      base: 1,
      op: 'attachPublication',
      confirmed: true,
      sourceKind: 'master',
      sourceVersion: 1,
      publication: {
        workId: id,
        title: '测试',
        account: 'test',
        source: 'https://mp.weixin.qq.com/s/ArticleTestOnly?tracking=' + id,
        notice: '',
        collection: '',
        published: '2024-01-01T10:00:00Z',
        original: false,
        tipEntry: false,
        blocks: [{ tag: 'p', text: '测试', style: '', image: false, breaks: 0 }],
      },
    })
  const results = await Promise.all(ids.map((id) => attach(a, id)))
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409])
  await create(b, ids[0])
  assert.equal((await attach(b, ids[0])).statusCode, 200)
})
