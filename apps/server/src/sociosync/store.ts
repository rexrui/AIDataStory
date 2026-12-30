import { publishOptions, publishStates } from './publish-options.js'
import { preparePublication } from './published.js'
import { deliver, reschedule } from './delivery.js'
import { createHash } from 'node:crypto'
import { schema, words, slots, fresh, type Item, type Draft, type Action, type Entry } from './model.js'
export class Problem extends Error {
  field?: 'account' | 'title' | 'work' | 'when' | 'receipt' | 'note' | 'link'
}
export function ensure(test: unknown, msg = '请检查输入内容', field?: Problem['field']): asserts test {
  if (!test) throw Object.assign(new Problem(msg), { field })
}
export const digest = (data: string | Buffer) => createHash('sha256').update(data).digest('hex')
export const uuid = (s: unknown) => typeof s === 'string' && /^[a-f0-9-]{36}$/.test(s)
export const validTime = (s: string) =>
  /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s) &&
  Number.isFinite(Date.parse(s + 'Z')) &&
  new Date(s + 'Z').toISOString().slice(0, 16) === s
const validHash = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
export function format(b: Buffer) {
  if (b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'png'
  if (b.subarray(0, 3).toString('hex') === 'ffd8ff') return 'jpeg'
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'webp'
  if (['GIF87a', 'GIF89a'].includes(b.toString('ascii', 0, 6))) return 'gif'
  throw new Problem('请选择 PNG、JPEG、WebP 或 GIF 图片')
}
export function validate(d: Draft) {
  for (const [key, t] of Object.entries(fresh())) {
    if (typeof t === 'string') ensure(typeof d[key as keyof Draft] === 'string')
  }
  ensure(!d.plan || validTime(d.plan), '计划时间无效')
  ensure(
    Array.isArray(d.photos) &&
      Array.isArray(d.outline) &&
      d.outline.length === 3 &&
      d.outline.every((t) => typeof t === 'string'),
  )
  ensure(Array.isArray(d.checked) && d.checked.length === 3 && d.checked.every((v) => typeof v === 'boolean'))
  for (const a of d.photos)
    ensure(
      uuid(a.id) && validHash(a.hash) && [a.name, a.source, a.caption].every((t) => typeof t === 'string'),
    )
  ensure(new Set(d.photos.map((p) => p.id)).size === d.photos.length)
  for (const key of [
    'repeat',
    'reason',
    'account',
    'alias',
    'summary',
    'author',
    'cover',
    'crop',
    'spacing',
    'approved',
  ] as const)
    ensure(d[key] === undefined || typeof d[key] === 'string')
  ensure(d.from === undefined || Number.isSafeInteger(d.from))
  ensure(d.layout === undefined || d.layout === 'wechat-v1', '排版模板无效')
  if (d.publishOptions !== undefined) {
    ensure(
      d.publishOptions &&
        typeof d.publishOptions === 'object' &&
        !Array.isArray(d.publishOptions) &&
        Object.entries(d.publishOptions).every(
          ([key, value]) => Object.hasOwn(publishOptions, key) && publishStates.includes(value),
        ),
      '发布前核对值无效',
    )
  }
  const doc = schema.nodeFromJSON(d.body)
  doc.check()
  ensure(doc.type === schema.topNodeType)
  d.body = doc.toJSON()
  ensure(
    slots(d).every((k) => d.photos.some((p) => p.id === k)),
    '插图找不到对应素材',
  )
}
export class Library {
  constructor(
    private items: Item[],
    private entries: Entry[],
    private images: Map<string, Buffer>,
  ) {}
  list() {
    return this.items
  }
  history(id: string) {
    return this.entries.filter((e) => e.item.id === id)
  }
  read(hash: string) {
    return this.images.get(hash)
  }
  apply(c: Action): Entry {
    const saved = structuredClone(this.items.find((i) => i.id === c.id))
    const item: Item = saved ?? {
      id: c.id,
      seq: 0,
      master: fresh(),
      archived: false,
    }
    ensure(c.base === item.seq, '版本冲突，请先比较最新稿')
    ensure(saved || c.op === 'save', '未找到稿件')
    const at = new Date().toISOString()
    if (c.origin) {
      const { item: source, record, note } = c.origin
      ensure(!saved && c.op === 'save' && c.draft?.title?.trim(), '请填写新选题标题')
      const r = this.list()
        .find((x) => x.id === source)
        ?.records?.find((r) => r.id === record)
      ensure(
        r?.state === '已发布' &&
          r.reviews?.some((n) => n.id === note && n.text && !n.isolated && r.proof?.work === n.work),
        '原复盘已变更，请重新核实',
      )
      item.origin = { item: source, record, note }
    }
    const m = item.master
    let label = ''
    switch (c.op) {
      case 'attachPublication': {
        ensure(c.confirmed === true, '请逐图核对并确认留存实发快照')
        const publication = preparePublication(this, item, c.sourceKind, c.publication, c.sourceVersion)
        ensure(
          !this.list().some((work) => work.publications?.some((p) => p.sourceKey === publication.sourceKey)),
          '该公开文章已附记，请查看既有快照',
        )
        item.publications = [...(item.publications ?? []), { ...publication, recordedAt: at }]
        label = '附记微信实发快照'
        break
      }
      case 'archive':
        ensure(
          item.archived ||
            (!item.disputes?.some((d) => !d.resolved) &&
              !item.records?.some((a) => a.reserved || a.state === '待核实' || a.uncertain)),
          '请先处理未决核实任务',
        )
        item.archived = !item.archived
        label = item.archived ? '归档' : '从归档恢复'
        break
      case 'save':
      case 'restore':
      case 'final':
      case 'plan': {
        const d =
          c.op === 'restore'
            ? this.history(item.id).find((e) => e.item.master.v === c.v)?.item.master
            : c.op === 'plan'
              ? { ...m, plan: c.plan! }
              : c.op === 'final'
                ? m
                : c.draft
        ensure(d)
        validate(d)
        ensure(!d.cover || d.photos.some((p) => p.id === d.cover), '封面找不到对应素材')
        if (c.op === 'final') {
          ensure(d.title.trim() && words(d).trim(), '请先补齐标题和正文')
          slots(d).forEach((id, n) =>
            ensure(
              this.read(d.photos.find((a) => a.id === id)!.hash),
              '图 ' + String(n + 1).padStart(2, '0') + ' 无法读取，请在素材栏重新选择',
            ),
          )
        }
        const unchanged =
          m.title === d.title &&
          m.summary === d.summary &&
          m.layout === d.layout &&
          m.cover === d.cover &&
          JSON.stringify(m.body) === JSON.stringify(d.body) &&
          JSON.stringify(m.photos) === JSON.stringify(d.photos)
        const final = c.op === 'final' || (m.final && (c.op === 'plan' || (c.op === 'save' && unchanged)))
        item.master = { ...d, v: m.v + 1, final, at }
        if (m.plan !== d.plan) reschedule(item, at)
        label = {
          restore: '恢复母稿 v' + c.v,
          save: saved ? '编辑母稿' : '新建选题',
          final: '母稿定稿',
          plan: '调整计划',
        }[c.op]
        break
      }
      default:
        label = deliver(this, item, c, at, validate)
    }
    item.seq++
    return { item, label, at }
  }
}
