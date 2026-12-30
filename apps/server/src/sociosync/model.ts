import type { PublishOptions } from './publish-options.js'
import type { PublishedSnapshot } from './published.js'
import { Schema } from 'prosemirror-model'
export type Photo = { id: string; hash: string; name: string; source: string; caption: string }
export type Paragraph = {
  type: string
  attrs?: { slot: string }
  content?: { type?: 'text'; text: string; marks?: { type: string }[] }[]
}
export type Body = { type: 'doc'; content: Paragraph[] }
export type Draft = {
  repeat?: string
  reason?: string
  account?: string
  alias?: string
  summary?: string
  author?: string
  cover?: string
  crop?: string
  spacing?: string
  layout?: 'wechat-v1'
  publishOptions?: PublishOptions
  from?: number
  approved?: string
  v: number
  title: string
  reader: string
  purpose: string
  tags: string
  reference: string
  plan: string
  body: Body
  photos: Photo[]
  outline: string[]
  checked: boolean[]
  final: boolean
  at: string
}
export type Item = {
  id: string
  seq: number
  master: Draft
  archived: boolean
  post?: Draft
  records?: Intent[]
  disputes?: BackfillDispute[]
  publications?: PublishedSnapshot[]
  origin?: ReviewLink
}
export type BackfillDispute = {
  id: string
  v: number
  account: string
  title: string
  hash: string
  related: string[]
  events: { at: string; label: string; v: number; fields: Evidence }[]
  resolved?: string
}
export type Action = {
  op: string
  id: string
  base: number
  key: string
  origin?: ReviewLink
  draft?: Draft
  v?: number
  plan?: string
  rid?: string
  fields?: Record<string, string>
  publication?: unknown
  sourceKind?: 'master' | 'post'
  sourceVersion?: number
  confirmed?: boolean
}
export type Entry = { item: Item; label: string; at: string }
export function fresh(plan = ''): Draft {
  return {
    v: 0,
    title: '',
    reader: '',
    purpose: '',
    tags: '',
    reference: '',
    plan,
    body: { type: 'doc', content: [{ type: 'paragraph' }] },
    photos: [],
    outline: [
      '从一个具体的场景写起，提出读者也遇到过的问题。',
      '拆开关键步骤，用一个亲身经历的例子说明。',
      '回到开头的问题，给读者一个今天就能尝试的行动。',
    ],
    checked: [false, false, false],
    final: false,
    at: '',
  }
}
export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    text: { group: 'inline' },
    ...Object.fromEntries(
      [
        ['paragraph', 'p'],
        ['heading', 'h2'],
        ['quote', 'blockquote'],
      ].map(([key, tag]) => [
        key,
        { content: 'text*', group: 'block', parseDOM: [{ tag }], toDOM: () => [tag, 0] },
      ]),
    ),
    picture: {
      group: 'block',
      atom: true,
      draggable: true,
      attrs: { slot: {} },
      toDOM: () => ['figure', '图片'],
    },
  },
  marks: {
    strong: { parseDOM: [{ tag: 'strong' }, { tag: 'b' }], toDOM: () => ['strong', 0] },
    em: { parseDOM: [{ tag: 'em' }, { tag: 'i' }], toDOM: () => ['em', 0] },
  },
})
export const words = (d: Draft) => schema.nodeFromJSON(d.body).textContent
export const slots = (d: Draft) =>
  d.body.content.flatMap((p) => (p.type === 'picture' ? [p.attrs!.slot] : []))
export const num = (n: number) => String(n).padStart(2, '0')
export const plain = (d: Draft) => {
  let i = 0
  return d.body.content
    .map((p) =>
      p.type === 'picture'
        ? '【图 ' + num(++i) + '】' + (d.photos.find((a) => a.id === p.attrs!.slot)?.caption || '')
        : p.content?.map((t) => t.text).join('') || '',
    )
    .join('\n\n')
}
export const local = (at: string | number = Date.now()) =>
  new Date(+new Date(at) + 28800000).toISOString().slice(0, 16)
export const display = (s: string) => (s ? s.replace('T', ' ') : '未安排')
export const tagList = (tags: string) => tags.split(/[\s,，、]+/u).filter(Boolean)
export const phase = (d: Draft) => (d.final ? '已定稿' : words(d).trim() ? '写作中' : '选题')

// Only structured, unambiguous choices may support a terminal failure.
// Preserve free-form counterevidence as a conflict instead of inferring its meaning.
export const receiptSource = '后台最终失败回执'
export const recordSources = ['后台发布记录', '后台审核记录', '后台通知记录']
export const finalOutcomes = ['明确失败', '确未发出']
export const failureReasons = [
  '封面需修正',
  '标题需调整',
  '正文需修正',
  '配图需修正',
  '素材权利问题',
  '格式不符合要求',
  '内容未通过审核',
  '账号不符合发布条件',
  '超出发布额度',
  '平台拒绝发表',
  '平台取消发送',
  '发布服务异常',
]
export type Evidence = Record<string, string>
export type ReviewLink = { item: string; record: string; note: string }
export type Finding = { id: string; work: string; at: string; isolated: boolean; effective?: string }
export type Reflection = Finding & { text: string; next?: string }
export type Observation = Finding & {
  metric: string
  unit: string
  scope: '累计' | '区间'
  from: string
  missing: string
  sources: { source: string; memo: string; at: string }[]
  status: '有效' | '待核对' | '历史'

  readings: string
  asOf: string
}
export type Intent = {
  id: string
  original?: string
  account: string
  alias: string
  title: string
  v: number
  plan: string
  hash: string
  hand: '未交接' | '材料已备' | '已交接' | '交接未记录'
  state: '未提交' | '待核实' | '已发布' | '明确失败'
  uncertain?: boolean
  reserved?: string
  scope?: string
  draftId?: string
  attempt: number
  first?: string
  executed?: string
  proof?: Evidence
  success?: string
  failed?: string
  invalidV?: number
  visibility?: string
  conflict?: string
  observations: Observation[]
  reviews?: Reflection[]
  at: string
  backfill?: boolean
  history: {
    at: string
    v: number
    label: string
    fields: Evidence
    related?: string[]
    attempt: number
    states: string
    next: string
  }[]
}
// Project conflict events into each referenced record's history without editing its publication facts.
export function relatedHistory(items: Item[], rid: string) {
  return items
    .flatMap((item) => [
      ...(item.records || []).flatMap((r) =>
        r.history
          .filter((e) => e.related?.includes(rid))
          .map((event) => ({
            source: item.id,
            record: r.id,
            account: r.account,
            title: r.title,
            event,
          })),
      ),
      ...(item.disputes || [])
        .filter((d) => d.related.includes(rid))
        .flatMap((d) =>
          d.events.map((event) => ({
            source: item.id,
            record: d.id,
            account: d.account,
            title: d.title,
            event,
          })),
        ),
    ])
    .sort((a, b) => b.event.at.localeCompare(a.event.at))
}
export const locked = (r: Intent) => !!r.reserved || r.state === '待核实'
export const activeFor = (i: Item) =>
  i.records?.find((r) => r.account === i.post?.account && r.state !== '已发布')
export const live = (r: Intent, o: Finding) => r.state === '已发布' && r.proof?.work === o.work && !o.isolated
export const seriesKey = (o: { metric: string; unit: string; scope: string }) =>
  JSON.stringify([o.metric, o.unit, o.scope])
export const pointKey = (o: Observation) => JSON.stringify([o.work, seriesKey(o), o.from, o.asOf])
export const byDate = (a: Observation, b: Observation) =>
  b.asOf.localeCompare(a.asOf) || b.at.localeCompare(a.at)
export const validPoints = (r: Intent) =>
  r.observations
    .filter(
      (o) => live(r, o) && o.status === '有效' && !o.missing && !incompatible(r, o) && o.asOf <= local(o.at),
    )
    .sort(byDate)
export const incompatible = (r: Intent, o: Observation) =>
  o.work !== r.proof?.work
    ? '作品不同'
    : o.asOf < r.proof.when
      ? '截至早于实发'
      : o.from && o.from < r.proof.when
        ? '区间早于实发'
        : o.status === '历史'
          ? '已纠正的历史值'
          : ''
export const notes = (r: Intent) => (r.reviews || []).filter((n) => live(r, n))
export const reminder = (r: Intent) => notes(r).find((n) => n.next !== undefined)?.next || ''
export const completeAt = (r: Intent) => {
  const first = (xs: Finding[]) => xs.map((x) => x.effective || x.at).sort()[0]
  const marks = [r.success, first(validPoints(r)), first(notes(r).filter((n) => n.text))]
  return marks.every(Boolean) ? marks.sort()[2]! : ''
}
export function stats(r: Intent) {
  // Older snapshots may predate the explicit handoff transition. Leave the event trail intact.
  const hand = (r.executed || r.success) && r.hand !== '已交接' ? '交接未记录' : r.hand
  return [
    hand + (r.uncertain ? ' · 待核对草稿' : ''),
    r.state + (r.reserved ? ' · 已预留' : '') + (r.visibility ? ' · ' + r.visibility : ''),
    r.state === '已发布'
      ? r.observations.some((o) => live(r, o) && o.status === '待核对')
        ? '待核对'
        : validPoints(r).length
          ? '有数据'
          : r.observations.filter((o) => live(r, o)).sort(byDate)[0]?.missing || '待采集'
      : r.state === '待核实'
        ? '— · 尚未确认发布'
        : '— · 尚未发布',
  ]
}
export function nextStep(r: Intent) {
  return r.conflict
    ? '查明冲突后补证'
    : r.reserved
      ? '核对上次操作'
      : r.state === '待核实'
        ? '先查后台，补录发布依据'
        : r.state === '已发布'
          ? '查看作品与依据'
          : r.state === '明确失败'
            ? '修正并重新确认'
            : r.uncertain
              ? '核对同名草稿'
              : r.hand === '已交接'
                ? '核对最终预览'
                : r.hand === '材料已备'
                  ? '回填后台草稿'
                  : '取用材料'
}
export function checks(d: Draft) {
  const issues: string[] = []
  if (!d.alias?.trim() || !d.account?.trim()) issues.push('补齐账号名称与标识')
  if (!d.title.trim()) issues.push('填写标题')
  if (!words(d).trim()) issues.push('填写正文')
  const order = slots(d)
  if (!order.length) issues.push('插入正文配图')
  if (!d.photos.some((photo) => photo.id === d.cover)) issues.push('选择封面')
  if (new Set(order).size !== order.length) issues.push('同一素材重复引用，请移出后重新插入')
  return issues
}
export function sequence(d: Draft) {
  let n = 0
  return d.body.content.flatMap((b, index) => {
    if (b.type !== 'picture') {
      if (b.content?.length) n++
      return []
    }
    return [{ index: index + 1, after: n, photo: d.photos.find((p) => p.id === b.attrs?.slot)! }]
  })
}
