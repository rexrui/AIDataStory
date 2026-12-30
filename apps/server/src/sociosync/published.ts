type ArticleRole =
  | 'intro'
  | 'body'
  | 'quote'
  | 'chapter'
  | 'figure'
  | 'caption'
  | 'card'
  | 'flow'
  | 'spacer'
  | 'subheading'
  | 'referenceHeading'
  | 'reference'
import { publicLink } from './delivery.js'
import { num, sequence, type Item, type Photo } from './model.js'
import { object } from './local-protocol.js'
import { ensure, format, type Library } from './store.js'

type TextTag = 'p' | 'h2' | 'blockquote'
type Block = {
  tag: TextTag | 'section'
  text: string
  role: ArticleRole
  breaks: number
  photo?: Photo
  gif?: boolean
}

export type PublishedSnapshot = {
  workId: string
  title: string
  source: string
  sourceKey: string
  published: string
  platform: '微信公众平台'
  account: string
  collection: string
  original: boolean
  tipEntry: boolean
  notice: string
  basis: { kind: 'master' | 'post'; version: number }
  blocks: Block[]
  recordedAt?: string
}

function str(value: unknown, length: number) {
  ensure(typeof value === 'string' && value.length <= length && !value.includes('\0'), '快照文字字段无效')
  return value
}

function roleFor(tag: TextTag, text: string, style: string): ArticleRole {
  if (tag === 'blockquote') return 'quote'
  if (tag === 'h2') {
    if (/^(参考资料|参考文献|参考链接)$/.test(text.trim())) return 'referenceHeading'
    return /border-top:\s*3px/i.test(style) || /^(?:\d+[\s　.．、:：—-]|最后$|尾声$)/.test(text)
      ? 'chapter'
      : 'subheading'
  }
  if (!text.trim()) return 'spacer'
  if (/font-size:\s*13px/i.test(style)) return /text-align:\s*center/i.test(style) ? 'caption' : 'reference'
  if (/background(?:-color)?:/i.test(style)) return /padding:\s*15px/i.test(style) ? 'flow' : 'card'
  return /border-bottom:/i.test(style) ? 'intro' : 'body'
}

export function preparePublication(
  lib: Library,
  item: Item,
  kind: unknown,
  value: unknown,
  version?: number,
): PublishedSnapshot {
  ensure(kind === 'master' || kind === 'post', '请选择用于核对图片顺序的稿件')
  const current = item[kind]
  ensure(
    version === undefined || (typeof version === 'number' && Number.isSafeInteger(version) && version > 0),
    '原稿版本无效',
  )
  const basis =
    version === undefined || current?.v === version
      ? current
      : lib.history(item.id).find((entry) => entry.item[kind]?.v === version)?.item[kind]
  ensure(basis, '未找到用于配对图片的原稿版本')
  const p = object(value, [
    'workId',
    'title',
    'source',
    'published',
    'account',
    'collection',
    'original',
    'tipEntry',
    'notice',
    'blocks',
  ])
  ensure(p.workId === item.id, 'JSON 的 workId 与当前作品不一致')
  const source = str(p.source, 2048)
  const sourceKey = publicLink(source)
  const published = str(p.published, 40)
  ensure(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:Z|[+-]\d{2}:\d{2})$/.test(published) &&
      Number.isFinite(Date.parse(published)) &&
      Date.parse(published) <= Date.now(),
    '快照实发时间无效',
  )
  const title = str(p.title, 300)
  const account = str(p.account, 200)
  ensure(title.trim() && account.trim(), '快照缺少标题或发布账号')
  ensure(
    typeof p.original === 'boolean' && typeof p.tipEntry === 'boolean',
    '请提供实际观察到的原创与赞赏入口标记',
  )
  ensure(Array.isArray(p.blocks) && p.blocks.length && p.blocks.length <= 2000, '快照块数无效')
  const images = sequence(basis)
  let imageIndex = 0
  const blocks = p.blocks.map((input: unknown): Block => {
    const b = object(input, ['tag', 'text', 'style', 'image', 'breaks'])
    const tag = str(b.tag, 20).toLowerCase()
    const text = str(b.text, 100_000)
    const style = str(b.style, 3000)
    const breaks = b.breaks
    ensure(
      typeof breaks === 'number' && Number.isInteger(breaks) && breaks >= 0 && breaks <= 20,
      '换行数量无效',
    )
    ensure(b.image === true || b.image === false || b.image === 'gif', '快照图位类型无效')
    if (b.image) {
      ensure(tag === 'section' && breaks === 0, '快照图片块结构无效')
      const photo = images[imageIndex++]?.photo
      ensure(photo, '快照图位比所选稿件更多，无法逐一配对')
      const bytes = lib.read(photo.hash)
      ensure(
        bytes && (format(bytes) === 'gif') === (b.image === 'gif'),
        '图 ' + num(imageIndex) + ' 原件缺失或静图与 GIF 类型不对应',
      )
      return { tag, text, role: 'figure', breaks, photo: { ...photo, caption: '' }, gif: b.image === 'gif' }
    }
    ensure(tag === 'p' || tag === 'h2' || tag === 'blockquote', '快照含不支持的正文块')
    ensure(!text || breaks === 0 || text.split(/\r\n?|\n/).length - 1 === breaks, '快照换行位置不明确')
    return { tag, text, role: roleFor(tag, text, style), breaks }
  })
  ensure(imageIndex === images.length, '快照图位比所选稿件更少，无法逐一配对')
  return {
    workId: item.id,
    title,
    source,
    sourceKey,
    published,
    platform: '微信公众平台',
    account,
    collection: str(p.collection, 200),
    original: p.original,
    tipEntry: p.tipEntry,
    notice: str(p.notice, 500),
    basis: { kind, version: basis.v },
    blocks,
  }
}
