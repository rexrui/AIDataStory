import { gunzipSync } from 'node:zlib'
import type { Db } from '../db.js'
import type { AttachmentStorage } from '../assets/files.js'
import { ensure, digest, validate, Problem } from './store.js'
import { object } from './local-protocol.js'
import { type Item, sequence } from './model.js'
import { publicLink } from './delivery.js'
import { styles } from './article-layout.js'
import { Repository } from './repository.js'

type Row = {
  n: number
  id: string
  seq: number
  state: string
  label: string
  at: string
  command: string
  signature: string
}
type Active = { id: string; account: string; rid: string }
type Frozen = {
  drafts: {
    account: string
    work: string
    kind: 'master' | 'post'
    version: number
    stage: string
    expected: string
    pendingId: string
    mediaId: string
    baseline: string
  }[]
  assets: { account: string; role: string; hash: string; value: string }[]
}
type Backup = Frozen & { owner: string; history: Row[]; images: string[]; active: Active[] }
const hash = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const uuid = (v: unknown) => typeof v === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(v)
const media = (v: string) => typeof v === 'string' && /^[\w=-]{1,256}$/.test(v)
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)
function unique(keys: Set<string>, value: string) {
  ensure(!keys.has(value), '备份存在重复编号或冲突关联')
  keys.add(value)
}
function parseState(row: Row): Item {
  const item = JSON.parse(row.state, (key, value) => {
    ensure(
      !/^(?:app_?secret|access_?token|refresh_?token|password|secret|credentials?|__proto__|constructor|prototype)$/i.test(
        key,
      ),
      '备份含不支持的凭据或字段',
    )
    return value
  }) as Item
  object(item, ['id', 'seq', 'master', 'archived', 'post', 'records', 'disputes', 'publications', 'origin'])
  ensure(item.id === row.id && item.seq === row.seq && typeof item.archived === 'boolean')
  return item
}
function validateBackup(b: Backup) {
  object(b, ['owner', 'history', 'images', 'active', 'drafts', 'assets'])
  for (const a of [b.history, b.images, b.active, b.drafts, b.assets]) ensure(Array.isArray(a))
  const images = new Set(b.images),
    commands = new Set<string>(),
    current = new Map<string, Item>()
  ensure(b.images.every(hash) && images.size === b.images.length && b.history.length > 0)
  const versions = new Map<string, Map<number, string[]>>()
  let n = 0
  for (const r of b.history) {
    object(r, ['n', 'id', 'seq', 'state', 'label', 'at', 'command', 'signature'])
    ensure(
      uuid(r.id) &&
        uuid(r.command) &&
        hash(r.signature) &&
        typeof r.label === 'string' &&
        typeof r.at === 'string' &&
        Number.isFinite(Date.parse(r.at)),
    )
    ensure(
      Number.isSafeInteger(r.n) && r.n > n && r.seq === (current.get(r.id)?.seq ?? 0) + 1,
      '作品历史不连续',
    )
    n = r.n
    unique(commands, r.command)
    const item = parseState(r)
    for (const kind of ['master', 'post'] as const) {
      const d = item[kind],
        old = current.get(item.id)?.[kind]
      if (!d) {
        ensure(kind === 'post' && !old)
        continue
      }
      validate(d)
      ensure(
        d.v === (old?.v ?? 0) + 1 ||
          (!!old && d.v === old.v && same(d, kind === 'post' ? { ...old, approved: d.approved } : old)),
        '稿件版本不连续',
      )
      ensure(!d.cover || d.photos.some((p) => p.id === d.cover), '封面缺失')
      ensure(
        d.photos.every((p) => images.has(p.hash)),
        '历史原图缺失',
      )
      const key = item.id + kind
      if (!versions.has(key)) versions.set(key, new Map())
      versions.get(key)!.set(
        d.v,
        sequence(d).map((p) => p.photo.hash),
      )
    }
    for (const p of item.publications ?? []) {
      ensure(p.workId === item.id && publicLink(p.source) === p.sourceKey && Array.isArray(p.blocks))
      const order = versions.get(item.id + p.basis.kind)?.get(p.basis.version)
      const found: string[] = []
      for (const block of p.blocks) {
        ensure(
          ['section', 'p', 'h2', 'blockquote'].includes(block.tag) &&
            Object.hasOwn(styles, block.role) &&
            typeof block.text === 'string' &&
            Number.isInteger(block.breaks) &&
            block.breaks >= 0 &&
            block.breaks <= 20,
        )
        if (block.tag === 'section') {
          ensure(block.photo)
          found.push(block.photo.hash)
        } else ensure(!block.photo)
      }
      ensure(same(order, found), '实发快照图序不一致')
    }
    current.set(item.id, item)
  }
  const active: Active[] = [],
    links = new Set<string>(),
    records = new Set<string>(),
    evidence = new Set<string>()
  for (const i of current.values()) {
    if (i.origin) {
      const source = current.get(i.origin.item)?.records?.find((r) => r.id === i.origin!.record)
      ensure(
        source?.reviews?.some((note) => note.id === i.origin!.note),
        '复盘来源丢失',
      )
    }
    for (const p of i.publications ?? []) unique(links, p.sourceKey)
    const accounts = new Set<string>()
    for (const r of i.records ?? []) {
      ensure(
        typeof r.id === 'string' &&
          typeof r.account === 'string' &&
          Array.isArray(r.history) &&
          Array.isArray(r.observations) &&
          versions.get(i.id + 'post')?.has(r.v),
      )
      unique(records, r.id)
      if (r.state !== '已发布') {
        unique(accounts, r.account)
        active.push({ id: i.id, account: r.account, rid: r.id })
      } else {
        ensure(r.proof?.work, '已发布记录缺少依据')
        for (const field of ['work', 'receipt', 'canonical'])
          if (r.proof[field]) unique(evidence, JSON.stringify([r.account, field, r.proof[field]]))
      }
    }
  }
  ensure(
    same(active.map((x) => JSON.stringify(x)).sort(), b.active.map((x) => JSON.stringify(x)).sort()),
    '活动意图不一致',
  )
  const bound = new Set<string>(),
    claims = new Map<string, string>(),
    cached = new Set<string>()
  for (const d of b.drafts) {
    object(d, ['account', 'work', 'kind', 'version', 'stage', 'expected', 'pendingId', 'mediaId', 'baseline'])
    ensure(
      hash(d.account) && ['master', 'post'].includes(d.kind) && versions.get(d.work + d.kind)?.has(d.version),
      '微信绑定缺少版本',
    )
    ensure(
      ['assets', 'failed', 'verify', 'done'].includes(d.stage) &&
        [d.expected, d.baseline].every((s) => s === '' || hash(s)),
    )
    const key = d.account + d.work + d.kind
    unique(bound, key)
    for (const id of [d.mediaId, d.pendingId]) {
      if (id === '') continue
      ensure(media(id) && (!claims.has(d.account + id) || claims.get(d.account + id) === key), '草稿绑定重复')
      claims.set(d.account + id, key)
    }
  }
  for (const a of b.assets) {
    object(a, ['account', 'role', 'hash', 'value'])
    ensure(hash(a.account) && images.has(a.hash) && ['body', 'cover'].includes(a.role))
    unique(cached, a.account + a.role + a.hash)
    if (a.role === 'cover') ensure(media(a.value))
    else {
      const url = new URL(a.value)
      ensure(
        url.protocol === 'https:' &&
          ['mmbiz.qpic.cn', 'mmbiz.qlogo.cn'].includes(url.hostname) &&
          !url.username &&
          !url.password &&
          !url.port &&
          !/token|secret|ticket|password/i.test(url.search),
      )
    }
  }
  return current.size
}

export async function migrate(
  tx: Db,
  owner: string,
  files: AttachmentStorage | undefined,
  buffer: Buffer,
  mode: string,
  expected: unknown,
) {
  let b: Backup
  try {
    b = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(
        gunzipSync(buffer, { maxOutputLength: 128 * 1024 * 1024 }),
      ),
    )
  } catch {
    throw new Problem('备份损坏或解压后超过 128 MiB')
  }
  ensure(b.owner === owner, '目标账号不匹配')
  const works = validateBackup(b)
  const fingerprint = digest(JSON.stringify(b))
  if (mode === 'apply') ensure(expected === fingerprint, '预检摘要不一致')
  const summary = {
    owner,
    digest: fingerprint,
    works,
    versions: b.history.length,
    images: b.images.length,
    frozenDrafts: b.drafts.length,
    frozenAssets: b.assets.length,
  }
  const receipt = (
    await tx.query<{ digest: string; manifest: typeof summary; frozen_wechat: Frozen }>(
      'SELECT digest,manifest,frozen_wechat FROM sociosync.imports WHERE owner_id=$1',
      [owner],
    )
  ).rows[0]
  const images = (
    await tx.query<{ hash: string }>('SELECT hash FROM sociosync.images WHERE owner_id=$1 ORDER BY hash', [
      owner,
    ])
  ).rows.map((r) => r.hash)
  const source = new Set(b.images)
  ensure(
    images.every((h) => source.has(h)),
    '目标已有其他素材，停止迁移',
  )
  if (receipt) {
    ensure(
      receipt.digest === fingerprint &&
        same(receipt.manifest, summary) &&
        same(receipt.frozen_wechat, { drafts: b.drafts, assets: b.assets }),
      '已有不同迁移，停止覆盖',
    )
  } else {
    ensure(
      !(await tx.query('SELECT 1 FROM sociosync.history WHERE owner_id=$1 LIMIT 1', [owner])).rows.length,
      '目标库非空，停止覆盖',
    )
    ensure(mode !== 'verify', '未找到迁移回执')
  }
  const repo = new Repository(tx, owner, files)
  for (const h of images) await repo.image(h)
  if (!receipt && mode === 'preflight') return { ...summary, status: 'ready', present: images.length }
  ensure(images.length === source.size, '原图未齐')
  if (!receipt) {
    ensure(mode === 'apply')
    for (const row of b.history) {
      await tx.query(
        'INSERT INTO sociosync.history(owner_id,id,seq,state,label,at,command,signature) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
        [owner, row.id, row.seq, row.state, row.label, row.at, row.command, row.signature],
      )
    }
    await tx.query(
      'INSERT INTO sociosync.imports(owner_id,digest,manifest,frozen_wechat) VALUES($1,$2,$3,$4)',
      [owner, fingerprint, summary, { drafts: b.drafts, assets: b.assets }],
    )
  }
  const count = await tx.query<{ n: number }>(
    'SELECT count(*)::integer AS n FROM sociosync.history WHERE owner_id=$1',
    [owner],
  )
  ensure(count.rows[0].n === b.history.length, '导入后云端已有变更，停止覆盖')
  for (const row of b.history) {
    const verified = await tx.query(
      'SELECT 1 FROM sociosync.history WHERE owner_id=$1 AND id=$2 AND seq=$3 AND state::text=$4 AND label=$5 AND at=$6 AND command=$7 AND signature=$8',
      [owner, row.id, row.seq, row.state, row.label, row.at, row.command, row.signature],
    )
    ensure(verified.rows.length === 1, '历史回读不一致')
  }
  return { ...summary, status: receipt ? 'verified' : 'imported' }
}
