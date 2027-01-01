import { card } from './card.js'
import { compactDraft } from './wx-preview.js'
import { randomUUID } from 'node:crypto'
import type { Db } from '../db.js'
import type { AttachmentStorage } from '../assets/files.js'
import type { Attachment } from '../assets/model.js'
import { Library, ensure, digest, format } from './store.js'
import { checkImage } from './image-upload.js'
import { type Action, type Entry, type Item, fresh, tagList } from './model.js'
import { packageFor, missing } from './delivery.js'
import { preparePublication } from './published.js'
import { object } from './local-protocol.js'
import { weekly } from './weekly.js'

const validId = (id: unknown) =>
  typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)
export class NotFound extends Error {}
export class Unavailable extends Error {}

export class Repository {
  constructor(
    private db: Db,
    protected owner: string,
    private files?: AttachmentStorage,
  ) {}
  private async metadata(hash: string) {
    return (
      await this.db.query<{ file: Attachment }>(
        'SELECT file FROM sociosync.images WHERE owner_id=$1 AND hash=$2',
        [this.owner, hash],
      )
    ).rows[0]?.file
  }
  async authorized(hash: string) {
    const file = await this.metadata(hash)
    if (!file) throw new NotFound()
    const files = this.files
    if (!files) throw new Unavailable()
    return async () => {
      const bytes = await files.read(file)
      if (digest(bytes) !== hash) throw new Unavailable()
      return bytes
    }
  }
  async image(hash: string) {
    return (await this.authorized(hash))()
  }
  async upload(bytes: Buffer) {
    if (!this.files) throw new Unavailable()
    await checkImage(bytes)
    const hash = digest(bytes)
    const name = 'original.' + format(bytes)
    const file: Attachment = { id: randomUUID(), name, size: bytes.length, sha256: hash, access: 'private' }
    if (await this.metadata(hash)) {
      await this.image(hash)
      return { hash }
    }
    await this.files.write(file, { name, bytes })
    // Only remove a known losing duplicate. A lost DB acknowledgement may mean a committed row.
    const inserted = await this.db.query(
      'INSERT INTO sociosync.images(owner_id,hash,file) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING hash',
      [this.owner, hash, file],
    )
    if (!inserted.rows.length) await this.files.remove(file)
    return { hash }
  }
  async cards(first: boolean) {
    const { rows } = await this.db.query<{ state: Item }>(
      `SELECT state FROM sociosync.current_items WHERE owner_id=$1
       ${first ? "AND NOT (state->>'archived')::boolean ORDER BY state->'master'->>'at' DESC,at DESC,id LIMIT 12" : 'ORDER BY at DESC,id'}`,
      [this.owner],
    )
    return rows.map(({ state }) => card(state))
  }
  async list() {
    return (
      await this.db.query<{ state: Item }>(
        'SELECT state FROM sociosync.current_items WHERE owner_id=$1 ORDER BY at DESC,id',
        [this.owner],
      )
    ).rows.map((r) => r.state)
  }
  async get(id: string, version?: number) {
    ensure(validId(id))
    ensure(version === undefined || (Number.isSafeInteger(version) && version > 0 && version <= 2147483647))
    const row = (
      await this.db.query<{ state: Item }>(
        'SELECT state FROM sociosync.history WHERE owner_id=$1 AND id=$2 AND ($3::integer IS NULL OR seq=$3) ORDER BY seq DESC LIMIT 1',
        [this.owner, id, version ?? null],
      )
    ).rows[0]
    if (!row) throw new NotFound()
    return row.state
  }
  async history(id: string) {
    return (
      await this.db.query<Entry>(
        'SELECT state AS item,label,at FROM sociosync.history WHERE owner_id=$1 AND id=$2 ORDER BY seq DESC',
        [this.owner, id],
      )
    ).rows
  }
  protected async prior(key: string): Promise<{ signature: string; state: Item; seq: number } | undefined> {
    return (
      await this.db.query<{ signature: string; state: Item; seq: number }>(
        'SELECT h.signature,h.state,v.seq FROM sociosync.history h JOIN sociosync.current_items v USING(owner_id,id) WHERE h.owner_id=$1 AND h.command=$2',
        [this.owner, key],
      )
    ).rows[0]
  }
  protected async requireImages(hashes: string[]) {
    const owned = await this.db.query(
      'SELECT hash FROM sociosync.images WHERE owner_id=$1 AND hash=ANY($2::text[])',
      [this.owner, hashes],
    )
    ensure(owned.rows.length === hashes.length, '素材不可用')
  }
  protected async append(item: Item, key: string, signature: string, label: string, at: string) {
    await this.db.query(
      'INSERT INTO sociosync.history(owner_id,id,seq,command,signature,state,label,at) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',
      [this.owner, item.id, item.seq, key, signature, JSON.stringify(item), label, at],
    )
  }
  async run(
    path: string,
    c: Action & {
      kind?: 'master' | 'post'
      version?: number
      title?: string
      tag?: string
      archived?: boolean
      day?: string
      account?: string
    },
  ) {
    if (path === 'list' || path === 'report' || path === 'weekly') {
      const items = await this.list(),
        at = new Date().toISOString()
      if (path === 'report') return { items, at }
      if (path === 'weekly') {
        ensure(c.day === undefined || /^\d{4}-\d\d-\d\d$/.test(c.day))
        return weekly(items, at, c.day, c.account)
      }
      return items.filter(
        (i) =>
          (!c.title || i.master.title.includes(c.title)) &&
          (!c.tag || tagList(i.master.tags).includes(c.tag)) &&
          (c.archived === undefined || i.archived === c.archived),
      )
    }
    ensure(validId(c.id))
    if (path === 'command' || path === 'resolve') {
      ensure(validId(c.key))
      const prior = await this.prior(c.key)
      if (path === 'resolve') {
        if (!prior || prior.state.id !== c.id) return null
        ensure(prior.seq === prior.state.seq, '先前修改已保存，其后已有新版本')
        return prior.state
      }
      const signature = digest(JSON.stringify(c))
      if (prior) {
        ensure(prior.signature === signature, '操作编号已用于不同请求')
        return prior.state
      }
      object(c, [
        'op',
        'id',
        'base',
        'key',
        'origin',
        'draft',
        'v',
        'plan',
        'rid',
        'fields',
        'publication',
        'sourceKind',
        'sourceVersion',
        'confirmed',
      ])
      ensure(typeof c.op === 'string' && Number.isSafeInteger(c.base))
      if (c.fields)
        object(
          c.fields,
          'account alias attempt branch checked conclusion draftId facts failure failureSource fix link note operationTime reason receipt recordNumber rights scope sync terminal title when work clear from id next readings text metric unit missing source memo result discrepancy method'.split(
            ' ',
          ),
        )
      if (c.origin) object(c.origin, ['item', 'record', 'note'])
      if (c.draft) {
        object(
          c.draft,
          'repeat reason account alias summary author cover crop spacing layout publishOptions from approved v title reader purpose tags reference plan body photos outline checked final at'.split(
            ' ',
          ),
        )
        if (c.op === 'save' && c.base === 0) c.draft = { ...fresh(), ...c.draft }
        for (const p of c.draft.photos) object(p, ['id', 'hash', 'name', 'source', 'caption'])
      }
      const { item, label, at } = (await this.library(c, path)).apply(c)
      const active = item.records?.filter((r) => r.state !== '已发布') ?? []
      ensure(new Set(active.map((r) => r.account)).size === active.length, '同账号已有活动记录')
      for (const d of [item.master, item.post]) {
        if (!d) continue
        ensure(!d.cover || d.photos.some((p) => p.id === d.cover), '封面素材无效')
        const hashes = [...new Set(d.photos.map((p) => p.hash))]
        if (hashes.length) {
          await this.requireImages(hashes)
        }
      }
      await this.append(item, c.key, signature, label, at)
      return item
    }
    if (path === 'get') return this.get(c.id, c.version)
    if (path === 'history') {
      const rows = await this.history(c.id)
      if (!rows.length) throw new NotFound()
      return rows
    }
    const lib = await this.library(c, path)
    const item = lib.list().find((i) => i.id === c.id)
    if (!item) throw new NotFound()
    ensure(item.seq === c.base, '版本过期')
    if (path === 'wechat-preview') {
      ensure(c.kind === 'master' || c.kind === 'post')
      const d = item[c.kind]
      ensure(!item.archived && d && c.version === d.v, '稿件版本已变更')
      const edition = compactDraft(lib, d)
      return {
        html: edition.preview,
        limitError: edition.limitError,
        gifs: edition.gifs,
        cover: edition.thumb.hash,
        staticImages: edition.images
          .filter((i) => i.media)
          .map(({ number, caption, hash }) => ({ number, caption, hash })),
      }
    }
    if (path === 'publication-preview')
      return preparePublication(lib, item, c.sourceKind, c.publication, c.sourceVersion)
    if (path === 'package') return Buffer.from(packageFor(lib, c.id, c.rid!, c.base))
    ensure(item.post)
    return missing(lib, item.post)
  }
  // The owner transaction serializes cross-work evidence and link checks, including first inserts.
  private async library(c: Action, path: string) {
    const items = await this.list()
    const current = items.find((i) => i.id === c.id)
    const op = path === 'command' ? c.op : path
    const publication = op === 'publication-preview' || op === 'attachPublication'
    const entries =
      publication || ['restore', 'restorePost', 'derive'].includes(op) ? await this.history(c.id) : []
    const images = new Map<string, Buffer>()
    let draft
    if (path === 'wechat-preview') {
      const kind = (c as { kind?: string }).kind
      ensure(kind === 'master' || kind === 'post')
      draft = current?.[kind]
      // The preview may borrow the master cover without replacing an independently edited inline slot.
      if (current && kind === 'post' && draft && !draft.cover && current.master.cover) {
        const cover = current.master.photos.find((p) => p.id === current.master.cover)
        if (cover) {
          const slot = draft.photos.find((p) => p.id === cover.id)
          const id = slot && slot.hash !== cover.hash ? 'standalone-cover' : cover.id
          current.post = draft = {
            ...draft,
            cover: id,
            photos: slot?.hash === cover.hash ? draft.photos : [...draft.photos, { ...cover, id }],
          }
        }
      }
    } else if (publication) {
      const kind = c.sourceKind
      ensure(kind === 'master' || kind === 'post')
      draft =
        c.sourceVersion === undefined
          ? current?.[kind]
          : entries.find((e) => e.item[kind]?.v === c.sourceVersion)?.item[kind]
    } else if (op === 'final') draft = current?.master
    else if (
      [
        'check',
        'package',
        'approve',
        'consent',
        'take',
        'handoff',
        'uncertain',
        'absent',
        'reserve',
      ].includes(op)
    )
      draft = current?.post
    let size = 0
    for (const p of draft?.photos ?? []) {
      const bytes = images.get(p.hash) ?? (await this.image(p.hash))
      size += bytes.length
      ensure(size <= 96 * 1024 * 1024, '单次素材检查最多 96 MiB')
      images.set(p.hash, bytes)
    }
    return new Library(items, entries, images)
  }
}
