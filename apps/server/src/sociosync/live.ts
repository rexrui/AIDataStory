import { randomUUID } from 'node:crypto'
import type { Db } from '../db.js'
import type { AttachmentStorage } from '../assets/files.js'
import { check, connections, lease, mainPool, schema, sha, type Tx } from '../assets/direct-core.js'
import { directWrite, servesDirect, socialHome, transition } from '../assets/direct-address.js'
import { data } from '../assets/direct-data.js'
import { files, clearStage } from '../assets/direct-files.js'
import { meter } from '../assets/direct-traffic.js'
import { chunk } from '../assets/sandbox-storage.js'
import { Repository, NotFound, Unavailable } from './repository.js'
import { ensure, format } from './store.js'
import { checkImage } from './image-upload.js'
import type { Item, Entry } from './model.js'
import { card } from './card.js'

type Row = { id: string; version: number; value: Record<string, any> }
type Doc = {
  format: 'ow4-v1'
  state: string
  assets: Record<string, string>
  command: string
  signature: string
  label: string
  at: string
}
type Pending = {
  asset: string
  operationId: string
  id: string
  parts: string[]
  ops: any[]
  key: string
  baseline: string
}
const clip = (v: string, n: number) => v.slice(0, n).replace(/[\ud800-\udbff]$/, '')
function project(item: Item, doc: Doc, body_file: string) {
  const m = item.master,
    summary = m.summary || ''
  const first =
    m.body.content
      .find((p) => p.type === 'paragraph' && p.content?.length)
      ?.content?.map((x) => x.text)
      .join('') ?? ''
  const cover = m.photos.find((p) => p.id === m.cover)
  return {
    work_id: item.id,
    seq: item.seq,
    master_v: m.v,
    post_v: item.post?.v ?? 0,
    is_final: !!m.final,
    archived: !!item.archived,
    title: clip(m.title, 200),
    summary: clip(summary, 4096),
    tags: JSON.stringify(m.tags.split(/[\s,，、]+/u).filter(Boolean)),
    excerpt: clip(summary || first, 320),
    updated_at: doc.at,
    request_hash: doc.signature,
    body_file,
    images: Object.values(doc.assets),
    ...(cover ? { cover: doc.assets[cover.hash] } : {}),
  }
}

// The application tables are small and quota bounded. Compare the exact read set after preparing an immutable file.
async function baseline(c: Tx, a: any) {
  return (
    (
      await c.query(
        `SELECT string_agg(id::text||':'||row_version::text,',' ORDER BY id) AS stamp
   FROM ${schema(a.asset_id)}.records WHERE NOT preview AND actor=$1`,
        [a.actor],
      )
    ).rows[0].stamp ?? ''
  )
}

class LiveRepository extends Repository {
  pending?: Pending
  private docs = new Map<string, Doc>()
  private cache = new Map<string, Row[]>()
  constructor(
    db: Db,
    private c: Tx,
    private a: any,
    private storage: AttachmentStorage,
  ) {
    super(db, a.actor)
  }
  private async rows(collection: string) {
    const known = this.cache.get(collection)
    if (known) return known
    const rows: Row[] = []
    let after = ''
    do {
      const page = await data(this.c, this.a, this.owner, false, {
        op: 'list',
        limit: 100,
        after,
        collection,
      })
      rows.push(...page.items)
      after = page.after
    } while (after)
    this.cache.set(collection, rows)
    return rows
  }
  private async read(id: string) {
    const parts: Buffer[] = []
    for (let offset = 0; offset < 16777216; offset += chunk) {
      const part: any = await files(
        this.c,
        this.a,
        false,
        { op: 'fileRead', id, variant: 'original', offset },
        this.storage.direct,
      )
      parts.push(Buffer.from(part.data, 'base64'))
      if (!part.more) return Buffer.concat(parts)
    }
    throw new Unavailable()
  }
  private async document(row: Row) {
    let doc = this.docs.get(row.id)
    if (!doc) {
      const bytes = await this.read(row.value.body_file)
      const decoded: Doc = JSON.parse(bytes.toString('utf8'))
      const item: Item = JSON.parse(decoded.state)
      ensure(
        decoded.format === 'ow4-v1' &&
          item.id === row.value.work_id &&
          item.seq === row.value.seq &&
          decoded.signature === row.value.request_hash,
        '正式正文与索引不一致',
      )
      doc = decoded
      this.docs.set(row.id, doc)
    }
    return doc
  }
  private async current(id: string) {
    return (await this.rows('articles')).find((r) => r.value.work_id === id)
  }
  private async entry(row: Row): Promise<Entry> {
    const doc = await this.document(row)
    return { item: JSON.parse(doc.state), label: doc.label, at: doc.at }
  }
  override async list() {
    const items: Item[] = []
    for (const r of (await this.rows('articles'))
      .slice()
      .sort((a, b) => b.value.updated_at.localeCompare(a.value.updated_at) || a.id.localeCompare(b.id)))
      items.push((await this.entry(r)).item)
    return items
  }
  override async cards(first: boolean) {
    const items = await this.list()
    return (
      first
        ? items
            .filter((i) => !i.archived)
            .sort((a, b) => b.master.at.localeCompare(a.master.at))
            .slice(0, 12)
        : items
    ).map(card)
  }
  override async get(id: string, version?: number) {
    const row = await this.current(id)
    if (!row) throw new NotFound()
    if (version === undefined || row.value.seq === version) return (await this.entry(row)).item
    const previous = (await this.rows('revisions')).find(
      (x) => x.value.work_id === id && x.value.seq === version,
    )
    if (!previous) throw new NotFound()
    return (await this.entry(previous)).item
  }
  override async history(id: string) {
    const entries: Entry[] = []
    for (const row of [...(await this.rows('articles')), ...(await this.rows('revisions'))])
      if (row.value.work_id === id) entries.push(await this.entry(row))
    return entries.sort((a, b) => b.item.seq - a.item.seq)
  }
  protected override async prior(key: string) {
    // Imported command IDs are retained inside the original document, including archived revisions.
    for (const row of [...(await this.rows('articles')), ...(await this.rows('revisions'))]) {
      const doc = await this.document(row)
      if (doc.command === key) {
        const state: Item = JSON.parse(doc.state)
        const current = await this.current(state.id)
        ensure(current)
        return { state, signature: doc.signature, seq: current.value.seq }
      }
    }
    return undefined
  }
  private async media(hash: string) {
    return (await this.rows('media')).find((r) => r.value.hash === hash)?.value.file
  }
  protected override async requireImages(hashes: string[]) {
    for (const hash of hashes) ensure(await this.media(hash), '素材不可用')
  }
  override async image(hash: string) {
    const id = await this.media(hash)
    if (!id) throw new NotFound()
    const bytes = await this.read(id)
    if (sha(bytes) !== hash) throw new Unavailable()
    return bytes
  }
  private async prepare(bytes: Buffer, policy: string, name: string, mime: string, key: string) {
    const call = (request: any) => files(this.c, this.a, false, request, this.storage.direct)
    const operationId = randomUUID()
    const { id }: any = await call({ op: 'fileBegin', operationId, policy, name, mime, bytes: bytes.length })
    const parts: string[] = []
    try {
      for (let offset = 0; offset < bytes.length; offset += chunk) {
        const part = bytes.subarray(offset, offset + chunk),
          sha256 = sha(part)
        parts.push(sha256)
        await call({ op: 'filePart', id, offset, sha256, data: part.toString('base64') })
      }
      await call({ op: 'filePrepare', id, parts })
      this.pending = {
        asset: this.a.asset_id,
        operationId,
        id,
        parts,
        key,
        ops: [],
        baseline: await baseline(this.c, this.a),
      }
      return id as string
    } catch (e) {
      await clearStage(id).catch(() => {})
      throw e
    }
  }
  override async upload(bytes: Buffer) {
    await checkImage(bytes)
    const hash = sha(bytes),
      ext = format(bytes)
    if (await this.media(hash)) {
      await this.image(hash)
      return { hash }
    }
    const file = await this.prepare(bytes, 'images', 'original.' + ext, 'image/' + ext, randomUUID())
    this.pending!.ops.push({ op: 'create', collection: 'media', value: { hash, file } })
    return { hash }
  }
  protected override async append(item: Item, key: string, signature: string, label: string, at: string) {
    const current = await this.current(item.id)
    ensure((current?.value.seq ?? 0) + 1 === item.seq, '版本过期')
    const assets: Record<string, string> = {}
    for (const photo of [...item.master.photos, ...(item.post?.photos ?? [])])
      assets[photo.hash] = await this.media(photo.hash)
    const doc: Doc = {
      format: 'ow4-v1',
      state: JSON.stringify(item),
      assets,
      command: key,
      signature,
      label,
      at,
    }
    const bytes = Buffer.from(JSON.stringify(doc))
    ensure(bytes.length <= 4194304, '正文文件超过 4 MiB')
    const body = await this.prepare(bytes, 'docs', 'ow4.txt', 'text/plain', key)
    const value = project(item, doc, body)
    const ops = this.pending!.ops
    if (current) {
      ops.push({ op: 'create', collection: 'revisions', value: current.value })
      ops.push({
        op: 'update',
        collection: 'articles',
        id: current.id,
        ifVersion: current.version,
        value: { ...value, cover: value.cover ?? null },
      })
    } else ops.push({ op: 'create', collection: 'articles', value })
  }
}

// A lost final COMMIT must never discard an active file. Only this request's own
// prepared reservation is eligible, after reacquiring the application write lock.
async function discard(c: Tx, next: Pending, owner: string, storage: AttachmentStorage) {
  const s = schema(next.asset)
  const row = (
    await c.query(
      `SELECT f.objects,d.backup_until FROM ${s}.files f
  JOIN direct_apps d ON d.asset_id=$1 AND d.owner_id=f.actor
  JOIN assets a ON a.id=d.asset_id AND a.owner_id=d.owner_id
  JOIN direct_grants g ON g.owner_id=d.owner_id AND NOT g.revoked AND g.files
  WHERE f.actor=$2 AND f.id=$3 AND f.operation_id=$4 AND NOT f.preview AND f.state='prepared'
    AND NOT d.stopped AND NOT d.revoked AND NOT EXISTS(SELECT FROM ${s}.refs x WHERE x.file_id=f.id)
  FOR UPDATE OF f`,
      [next.asset, owner, next.id, next.operationId],
    )
  ).rows[0]
  if (!row) return
  await lease(c, row.backup_until, s, true)
  const store = storage.direct!({ owner, asset: next.asset, actor: owner, preview: false, id: next.id })
  for (const obj of row.objects) await store.remove(obj)
  await c.query(
    `DELETE FROM ${s}.files WHERE NOT preview AND actor=$1 AND id=$2 AND operation_id=$3 AND state='prepared'`,
    [owner, next.id, next.operationId],
  )
}

export async function withLive(
  db: Db,
  storage: AttachmentStorage | undefined,
  owner: string,
  token: string,
  write: boolean,
  work: (repo: Repository) => Promise<unknown>,
) {
  if (!mainPool() || owner !== process.env.ICE_DIRECT_OWNER_ID || !storage?.direct) throw new Unavailable()
  const pool = connections(false, db)
  const authorize = async (c: Tx) => {
    const a = (
      await c.query(
        `SELECT d.*,r.spec,d.owner_id AS actor FROM direct_apps d
   JOIN direct_revisions r ON r.id=d.active AND r.asset_id=d.asset_id
   JOIN assets a ON a.id=d.asset_id AND a.owner_id=d.owner_id
   JOIN direct_grants g ON g.owner_id=d.owner_id AND g.files AND NOT g.revoked
   JOIN users u ON u.id=d.owner_id AND u.disabled_at IS NULL
   JOIN machine_tokens t ON t.user_id=d.owner_id AND t.token_hash=$3 AND t.revoked_at IS NULL AND t.expires_at>clock_timestamp()
   JOIN sociosync.grants s ON s.token_id=t.id AND (s.scope='write' OR (s.scope='read' AND NOT $4))
   WHERE d.route=$1 AND d.owner_id=$2 AND NOT d.revoked AND NOT d.stopped AND NOT r.revoked AND r.policy=1
    AND r.spec->>'privateLive'='true' AND a.working_status='private' AND a.published_revision_id IS NULL
    AND a.deleted_at IS NULL AND a.hidden_at IS NULL AND NOT t.manage_assets`,
        [socialHome, owner, token, write],
      )
    ).rows[0]
    check(a && servesDirect((await transition(c, a.asset_id))?.to), 'SCOPE_REQUIRED', 403)
    if (write) ensure((await transition(c, a.asset_id))?.to === 'direct', '正式应用已冻结写入')
    return a
  }
  let pending: Pending | undefined
  try {
    const { result, generation } = await pool.run(async (c) => {
      const a = await authorize(c)
      const repo = new LiveRepository(db, c, a, storage)
      const result = await work(repo)
      pending = repo.pending
      await meter(
        c,
        a.asset_id,
        owner,
        Buffer.isBuffer(result) ? result.length : Buffer.byteLength(JSON.stringify(result) ?? ''),
        1,
      )
      await authorize(c)
      return { result, generation: a.generation }
    })
    const next = pending as Pending | undefined
    if (next) {
      check(write, 'SCOPE_REQUIRED', 403)
      await pool.run(async (c) => {
        const a = await authorize(c)
        ensure(a.generation === generation && (await baseline(c, a)) === next.baseline, '版本过期')
        await directWrite(c, a.asset_id)
        await files(c, a, false, { op: 'fileFinish', id: next.id, parts: next.parts }, storage.direct)
        await data(c, a, owner, false, { op: 'commit', operations: next.ops, operationId: next.key })
        await authorize(c)
      })
      await clearStage(next.id).catch(() => {})
    }
    return result
  } catch (e) {
    const reservation = pending as Pending | undefined
    if (reservation) {
      try {
        await pool.run((c) => discard(c, reservation, owner, storage))
      } catch {
        console.warn('Live file cleanup deferred to reconciliation')
      }
      await clearStage(reservation.id).catch(() => {})
    }
    throw e
  } finally {
    await pool.close()
  }
}
