import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID as uuid } from 'node:crypto'
import { promisify } from 'node:util'
import { spawn, execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile, realpath, stat, readFile } from 'node:fs/promises'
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
        headers: { origin, host: new URL(origin).host, cookie, 'x-csrf-token': csrf, ...extra },
        payload,
      })
    const image = (hash) => app.inject({ url: root + 'asset/' + hash, headers: { cookie } })
    return { post, image, csrf, cookie }
  }
  return { app, db, account }
}
test('owner scope, original GIF, session concurrency, history, snapshots and manual observations', async (t) => {
  const { app, account } = await setup(t),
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
  const display = (user,size) => app.inject({url:root+'display/'+size+'/'+hash,headers:{cookie:user.cookie}})
  for (const size of [480,1200]) {
    const preview = await display(a,size)
    assert.equal(preview.statusCode,200)
    assert.equal(preview.headers['content-type'],'image/webp')
    assert.equal(preview.headers['x-sociosync-gif'],'1')
    assert.match(preview.headers['cache-control'],/no-store/)
    assert.equal((await display(b,size)).statusCode,404)
  }
  assert.equal((await display(a,481)).statusCode,409)
  assert.deepEqual((await a.image(hash)).rawPayload,bytes)
  const home = root.slice(0,-4)
  const html = await app.inject({url:home,headers:{cookie:a.cookie}})
  const owner = ok(await app.inject({ url: '/assistant/bootstrap', headers: { cookie: other.cookie } })).account
  assert.ok(html.body.includes(`name="sociosync-owner" content="${owner}"`))
  assert.notEqual(owner, ok(await app.inject({ url: '/assistant/bootstrap', headers: { cookie: b.cookie } })).account)
  assert.equal((await other.post('session', {}, { 'x-csrf-token': a.csrf })).statusCode, 403)
  assert.deepEqual(ok(await other.post('session')), { ok: true })
  const names = Array.from(html.body.matchAll(/(?:href|src)="(sociosync-[\w-]+\.(?:js|css))"/g),m=>m[1])
  assert.ok(names.length>=2)
  for(const name of names){
    const result=await app.inject({url:home+name,headers:{cookie:a.cookie}})
    assert.equal(result.statusCode,200)
    assert.match(result.headers['cache-control'],/private.*immutable/)
    assert.equal((await app.inject({url:home+name})).statusCode,401)
  }
  assert.equal((await b.post('session',{}, {'x-csrf-token':a.csrf})).statusCode,403)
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
  const cards = ok(await a.post('cards',{first:true}))
  assert.deepEqual(cards,ok(await a.post('cards')))
  assert.equal(cards[0].photo.hash,hash)
  assert.equal(cards[0].excerpt,'正文')
  assert.equal(cards[0].state,'写作中')
  assert.equal(cards[0].master,undefined)
  assert.deepEqual(ok(await b.post('cards')),[])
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
async function prepare(t, url, owner, scope) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'ow5-auth-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const profile = join(dir, scope)
  const env = { ADS_NO_KEYCHAIN: '1', AIDATASTORY_URL: url, ADS_SOCIOSYNC_PROFILE: profile }
  const args = [
    '../cli/aidatastory.mjs',
    '--json',
    'sociosync',
    'prepare',
    '--owner',
    owner,
    '--scope',
    scope,
  ]
  const { stdout, stderr } = await promisify(execFile)(process.execPath, args, { env })
  assert.ok(!/ads_[a-f0-9]{64}/.test(stdout + stderr + args.join(' ')))
  const { origin: site, ...info } = JSON.parse(stdout)
  assert.equal(site, url)
  assert.equal(info.owner, owner)
  assert.equal(info.scope, scope)
  assert.match(info.token_hash, /^[a-f0-9]{64}$/)
  assert.equal((await stat(profile)).mode & 0o777, 0o700)
  const file = join(profile, 'credential')
  assert.equal((await stat(file)).mode & 0o777, 0o600)
  await assert.rejects(promisify(execFile)(process.execPath, args, { env }), { code: 6 })
  const { token } = JSON.parse(await readFile(file, 'utf8'))
  return { profile, token, body: { ...info, confirm: true } }
}
async function issue(t, url, a, owner, scope) {
  const prepared = await prepare(t, url, owner, scope)
  const result = await a.post('token', prepared.body, { 'sec-fetch-site': 'same-origin' })
  assert.ok(!result.body.includes(prepared.token))
  const receipt = ok(result)
  assert.deepEqual(Object.keys(receipt).sort(), ['expires_at', 'id', 'owner', 'scope'])
  assert.equal(receipt.owner, owner)
  assert.equal(receipt.scope, scope)
  assert.ok(
    Math.abs(Date.parse(receipt.expires_at) - Date.now() - (scope === 'import' ? 1 : 720) * 3600000) < 60000,
  )
  return { ...prepared, ...receipt }
}
test('all three scopes require session, same origin, CSRF, explicit matching owner and digest before insert', async (t) => {
  const { app, account, db } = await setup(t)
  const a = await account('GrantA'),
    b = await account('GrantB')
  const owner = ok(await app.inject({ url: '/assistant/bootstrap', headers: { cookie: a.cookie } })).account
  const url = await app.listen({ port: 0, host: '127.0.0.1' })
  const counts = async () =>
    (
      await db.query(
        'SELECT (SELECT count(*)::int FROM machine_tokens) AS tokens, count(*)::int AS grants FROM sociosync.grants',
      )
    ).rows[0]
  let count = 0
  for (const scope of ['read', 'write', 'import']) {
    const { body, token, profile } = await prepare(t, url, owner, scope)
    for (const field of Object.keys(body)) {
      const incomplete = { ...body }
      delete incomplete[field]
      assert.equal((await a.post('token', incomplete)).statusCode, 409)
    }
    for (const change of [
      { scope: 'admin' },
      { confirm: false },
      { confirm: 'true' },
      { owner: uuid() },
      { token_hash: 'bad' },
      { token_hash: 'A'.repeat(64) },
      { token: 'unexpected' },
    ])
      assert.equal((await a.post('token', { ...body, ...change })).statusCode, 409)
    assert.equal((await b.post('token', body)).statusCode, 409)
    for (const headers of [
      { host: 'localhost:60999' },
      { origin: '' },
      { origin: 'https://invalid.example' },
      { 'sec-fetch-site': 'same-site' },
      { 'x-csrf-token': '' },
      { 'x-csrf-token': b.csrf },
      { authorization: 'Bearer ' + token },
    ])
      assert.equal((await a.post('token', body, headers)).statusCode, 403)
    assert.equal((await a.post('token', body, { cookie: '' })).statusCode, 401)
    assert.deepEqual(await counts(), { tokens: count, grants: count })
    const { id } = ok(await a.post('token', body))
    count++
    assert.equal((await a.post('token', body)).statusCode, 409)
    assert.deepEqual(await counts(), { tokens: count, grants: count })
    const who = () =>
      promisify(execFile)(process.execPath, ['../cli/aidatastory.mjs', 'whoami'], {
        env: { ADS_NO_KEYCHAIN: '1', AIDATASTORY_URL: url, ADS_SOCIOSYNC_PROFILE: profile },
      })
    for (const actor of [b, a]) {
      const { stdout, stderr } = await who()
      assert.ok(![stdout, stderr].some((x) => x.includes(token)))
      assert.deepEqual(JSON.parse(stdout).scopes, ['sociosync:' + scope])
      assert.equal(
        (
          await app.inject({
            url: '/settings/tokens',
            method: 'POST',
            headers: { cookie: actor.cookie, origin, 'content-type': 'application/x-www-form-urlencoded' },
            payload: new URLSearchParams({ csrf: actor.csrf, action: 'revoke', id }).toString(),
          })
        ).statusCode,
        303,
      )
    }
    await assert.rejects(who(), { code: 3 })
  }
})
test('real CLI, explicit grants, legacy denial and revocation', async (t) => {
  const { app, account } = await setup(t),
    a = await account('Clitest')
  const url = await app.listen({ port: 0, host: '127.0.0.1' })
  const cli = (profile, op, body, code = 0, extra = []) =>
    new Promise((resolve, reject) => {
      const p = spawn(
        process.execPath,
        ['../cli/aidatastory.mjs', '--json', ...(op === 'whoami' ? [op] : ['sociosync', op]), ...extra],
        {
          env: {
            ADS_NO_KEYCHAIN: '1',
            AIDATASTORY_URL: url,
            ...(profile === legacy ? { AIDATASTORY_TOKEN: legacy } : { ADS_SOCIOSYNC_PROFILE: profile }),
          },
        },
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
  const owner = ok(await app.inject({ url: '/assistant/bootstrap', headers: { cookie: a.cookie } })).account
  const write = await issue(t, url, a, owner, 'write'),
    read = await issue(t, url, a, owner, 'read')
  const id = uuid(),
    create = { id, key: uuid(), base: 0, draft: { title: '测试' } }
  assert.deepEqual((await cli(write.profile, 'whoami')).scopes, ['sociosync:write'])
  await cli(legacy, 'list', undefined, 3)
  await cli(read.profile, 'create', create, 3)
  const dir = await mkdtemp(join(tmpdir(), 'ow5-cli-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = join(dir, 'sample.png')
  await writeFile(
    file,
    await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } })
      .png()
      .toBuffer(),
  )
  const { hash } = await cli(write.profile, 'upload', undefined, 0, ['--file', file])
  assert.match(hash, /^[a-f0-9]{64}$/)
  const first = await cli(write.profile, 'create', create)
  assert.equal(first.seq, 1)
  assert.equal(first.current_url, url + '/APP/RexHua/SocioSync/?work=' + id)
  assert.equal((await app.inject({ url: root + 'item/' + id })).statusCode, 401)
  assert.equal(ok(await app.inject({ url: root + 'item/' + id, headers: { cookie: a.cookie } })).id, id)
  assert.deepEqual(await cli(read.profile, 'get', { id }), first)
  assert.deepEqual(await cli(read.profile, 'resolve', { id, key: create.key }), first)
  assert.equal(await cli(read.profile, 'resolve', { id, key: uuid() }), null)
  const update = { id, key: uuid(), base: 1, draft: { ...first.master, title: '修改' } }
  assert.equal((await cli(write.profile, 'update', update)).seq, 2)
  await cli(write.profile, 'update', { ...update, key: uuid() }, 7)
  assert.equal((await cli(read.profile, 'history', { id })).length, 2)
  assert.equal((await cli(read.profile, 'list'))[0].master.title, '修改')
  assert.equal((await form({ action: 'revoke', id: write.id })).statusCode, 303)
  await cli(write.profile, 'list', undefined, 3)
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
  await db.query('DROP VIEW sociosync.current_items')
  await db.query('DROP TABLE sociosync.history,sociosync.images,sociosync.grants,sociosync.imports')
  await db.query('DROP SCHEMA sociosync')
  await db.query(
    "DELETE FROM ads_schema_migrations WHERE filename IN ('025-sociosync.sql','026-sociosync-import.sql')",
  )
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

test('OW4 cold migration via real CLI checks identity, original bytes, history, frozen guards, replay and conflicts', async (t) => {
  const { app, db, account } = await setup(t)
  const a = await account('CloudA'),
    b = await account('CloudB')
  const { DatabaseSync } = await import('node:sqlite')
  const { mkdir, chmod, readFile, realpath } = await import('node:fs/promises')
  const { createHash } = await import('node:crypto')
  const { fresh } = await import('../dist/sociosync/model.js')
  const sha = (value) => createHash('sha256').update(value).digest('hex')
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'ow4-frozen-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'sociosync.sqlite')
  await mkdir(join(dir, 'assets'), { mode: 0o700 })
  await writeFile(join(dir, 'sociosync-s3.json'), '{"application":"SocioSync","schema":3}\n', { mode: 0o600 })
  const sql = new DatabaseSync(path)
  sql.exec(`PRAGMA application_id=0x53534333;PRAGMA user_version=3;
 CREATE TABLE history(n integer primary key,id,seq,state,label,at,command,signature);
 CREATE TABLE active(id,account,rid);
 CREATE TABLE wx_drafts(account,work,kind,version,stage,expected,pendingId,mediaId,baseline);
 CREATE TABLE wx_assets(account,role,hash,value);`)
  const raw = Buffer.concat([Buffer.alloc(16 * 16 * 3, 50), Buffer.alloc(16 * 16 * 3, 200)])
  const gif = await sharp(raw, { raw: { width: 16, height: 32, pageHeight: 16, channels: 3 } })
    .gif({ delay: [100, 100] })
    .toBuffer()
  const hash = sha(gif),
    id = uuid(),
    photo = { id: uuid(), hash, name: 'animated.gif', source: '合成', caption: '' }
  await writeFile(join(dir, 'assets', hash), gif, { mode: 0o600 })
  const at = '2024-01-02T00:00:00.000Z',
    master = {
      ...fresh(),
      v: 1,
      at,
      title: '历史',
      cover: photo.id,
      photos: [photo],
      body: { type: 'doc', content: [{ type: 'picture', attrs: { slot: photo.id } }] },
    }
  const item = { id, seq: 1, archived: false, master }
  const row = () =>
    sql
      .prepare('INSERT INTO history VALUES(?,?,?,?,?,?,?,?)')
      .run(item.seq, id, item.seq, JSON.stringify(item), '保存', at, uuid(), sha('command' + item.seq))
  row()
  item.seq++
  item.post = { ...master, from: 1, account: 'test', alias: '测试', approved: '' }
  item.records = [
    { id: 'R-test', account: 'test', state: '未提交', v: 1, history: [], observations: [], uncertain: true },
  ]
  sql.prepare('INSERT INTO active VALUES(?,?,?)').run(id, 'test', 'R-test')
  row()
  item.seq++
  item.post.approved = at
  item.publications = [
    {
      workId: id,
      title: '已刊',
      source: 'https://mp.weixin.qq.com/s/ArticleExample',
      sourceKey: '/s/ArticleExample',
      basis: { kind: 'master', version: 1 },
      blocks: [{ tag: 'section', role: 'figure', text: '', breaks: 0, photo, gif: true }],
    },
  ]
  row()
  sql
    .prepare('INSERT INTO wx_drafts VALUES(?,?,?,?,?,?,?,?,?)')
    .run(sha('app'), id, 'post', 1, 'verify', sha('expected'), 'pending', 'draft', sha('baseline'))
  sql.prepare('INSERT INTO wx_assets VALUES(?,?,?,?)').run(sha('app'), 'cover', hash, 'media')
  sql.close()
  await chmod(path, 0o600)
  const original = sha(await readFile(path))
  const url = await app.listen({ port: 0, host: '127.0.0.1' })
  const owner = (await db.query("SELECT id FROM users WHERE nickname='CloudA'")).rows[0].id
  const { token, profile } = await issue(t, url, a, owner, 'import')
  assert.equal((await a.post('list', {}, { authorization: 'Bearer ' + token })).statusCode, 403)
  const ordinary = (await issue(t, url, a, owner, 'write')).profile
  const cli = async (mode, { digest, identity = owner, auth = profile, code = 0 } = {}) =>
    new Promise((resolve, reject) => {
      const p = spawn(
        process.execPath,
        [
          '../cli/aidatastory.mjs',
          '--json',
          'sociosync',
          'migrate',
          '--backup',
          dir,
          '--owner',
          identity,
          '--mode',
          mode,
          ...(digest ? ['--confirm', '--digest', digest] : []),
        ],
        { env: { ADS_NO_KEYCHAIN: '1', AIDATASTORY_URL: url, ADS_SOCIOSYNC_PROFILE: auth } },
      )
      let out = '',
        err = ''
      p.stdout.on('data', (s) => (out += s))
      p.stderr.on('data', (s) => (err += s))
      p.on('error', reject)
      p.on('close', (n) =>
        n === code ? resolve(code ? null : JSON.parse(out)) : reject(new Error(n + ' ' + err + out)),
      )
    })
  await cli('preflight', { identity: uuid(), code: 3 })
  await cli('preflight', { auth: ordinary, code: 3 })
  const plan = await cli('preflight')
  assert.equal(plan.status, 'ready')
  assert.equal(plan.versions, 3)
  assert.deepEqual(ok(await a.post('list')), [])
  assert.equal((await a.image(hash)).statusCode, 404)
  await cli('apply', { digest: sha('wrong'), code: 7 })
  const receipt = await cli('apply', { digest: plan.digest })
  assert.equal(receipt.status, 'verified')
  assert.equal(receipt.frozenDrafts, 1)
  assert.deepEqual(await cli('verify'), receipt)
  assert.deepEqual(await cli('apply', { digest: plan.digest }), receipt)
  assert.deepEqual(ok(await a.post('get', { id })), item)
  assert.equal(ok(await a.post('history', { id })).length, 3)
  assert.deepEqual((await a.image(hash)).rawPayload, gif)
  assert.equal((await b.image(hash)).statusCode, 404)
  assert.deepEqual(ok(await b.post('list')), [])
  const frozen = (await db.query('SELECT frozen_wechat FROM sociosync.imports WHERE owner_id=$1', [owner]))
    .rows[0].frozen_wechat
  assert.equal(frozen.drafts[0].stage, 'verify')
  assert.equal(frozen.drafts[0].baseline, sha('baseline'))
  assert.equal(frozen.assets[0].value, 'media')
  ok(await a.post('command', { id, key: uuid(), base: 3, op: 'plan', plan: '' }))
  await cli('apply', { digest: plan.digest, code: 7 })
  assert.equal(ok(await a.post('get', { id })).seq, 4)
  assert.equal(sha(await readFile(path)), original)
  await writeFile(join(dir, 'assets', hash), 'corrupt')
  await cli('preflight', { code: 6 })
})

test('schema stays private and the production privilege probe rejects owner, PUBLIC and excessive DML', async (t) => {
  const { verifySocioSyncRole } = await import('../dist/db.js')
  const db = await openDb({ dataDir: 'memory://' })
  t.after(() => db.close())
  const before = (await db.query('SHOW search_path')).rows[0]
  const { rows } = await db.query(
    "SELECT relname,relkind FROM pg_class JOIN pg_namespace ON pg_namespace.oid=relnamespace WHERE nspname='sociosync' ORDER BY relname",
  )
  assert.deepEqual(
    rows.filter((r) => r.relkind === 'r').map((r) => r.relname),
    ['grants', 'history', 'images', 'imports'],
  )
  assert.equal(rows.filter((r) => r.relkind === 'v').length, 1)
  assert.equal(rows.filter((r) => r.relkind === 'i').length, 5)
  assert.equal((await db.query("SELECT to_regclass('public.sociosync_history') AS old")).rows[0].old, null)
  await assert.rejects(verifySocioSyncRole(db), /least-privileged/)
  await db.query('CREATE ROLE ow5_runtime NOLOGIN')
  await db.query('GRANT USAGE ON SCHEMA sociosync TO ow5_runtime')
  await db.query(
    'GRANT SELECT,INSERT ON sociosync.images,sociosync.imports,sociosync.history,sociosync.grants TO ow5_runtime',
  )
  await db.query('GRANT SELECT ON sociosync.current_items TO ow5_runtime')
  await db.query('SET ROLE ow5_runtime')
  await verifySocioSyncRole(db)
  await db.query('SELECT * FROM sociosync.current_items LIMIT 0')
  await assert.rejects(db.query('CREATE TABLE sociosync.blocked (id int)'), /permission denied/)
  await assert.rejects(db.query('DELETE FROM sociosync.history'), /permission denied/)
  await db.query('RESET ROLE')
  for (const grant of [
    'GRANT SELECT ON sociosync.images TO PUBLIC',
    'GRANT UPDATE ON sociosync.history TO ow5_runtime',
    'GRANT CREATE ON SCHEMA sociosync TO ow5_runtime',
  ]) {
    await db.query(grant)
    await db.query('SET ROLE ow5_runtime')
    await assert.rejects(verifySocioSyncRole(db), /least-privileged/)
    await db.query('RESET ROLE')
    await db.query(grant.replace('GRANT', 'REVOKE').replace(' TO ', ' FROM '))
  }
  assert.deepEqual((await db.query('SHOW search_path')).rows[0], before)
})
