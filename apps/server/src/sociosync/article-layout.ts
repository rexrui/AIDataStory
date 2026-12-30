import type { PublishedSnapshot } from './published.js'
import { num, type Draft, type Paragraph, type Photo } from './model.js'

export const styles = {
  intro:
    'font-size:15px;color:#144696;line-height:1.7;letter-spacing:1px;margin:0 0 24px;padding-bottom:14px;border-bottom:1px solid #c6d6ec',
  body: 'margin:0 0 16px',
  quote:
    'margin:21px 0;padding:13px 16px;border-left:3px solid #c04325;background:#fff4e7;line-height:1.82;color:#44312d;font-weight:700',
  chapter:
    'font-size:21px;line-height:1.5;color:#144696;margin:40px 0 20px;padding-top:13px;border-top:3px solid #144696;font-weight:700',
  figure: 'margin:24px auto 12px;text-align:center',
  caption:
    'font-size:13px;line-height:1.75;letter-spacing:.2px;color:#6b7686;margin:0 0 25px;text-align:center',
  card: 'font-size:15px;color:#224477;line-height:1.8;margin:0 0 8px;padding:9px 12px;background:#f2f6fb',
  flow: 'margin:0 0 16px;padding:15px;background:#f2f6fb;color:#244c87',
  spacer: 'margin:0;line-height:1px;font-size:1px',
  subheading:
    'font-size:18px;line-height:1.55;color:#202e45;margin:28px 0 15px;padding-left:11px;border-left:4px solid #c04325;font-weight:700',
  referenceHeading:
    'font-size:17px;color:#144696;margin:42px 0 14px;padding-top:16px;border-top:1px solid #c6d6ec;font-weight:700',
  reference:
    'font-size:13px;line-height:1.75;letter-spacing:.2px;color:#6b7686;margin:0 0 12px;word-break:break-all',
} as const

export type ArticleRole = keyof typeof styles
const base =
  'font:16px/1.88 -apple-system,BlinkMacSystemFont,PingFang SC,Microsoft YaHei,sans-serif;letter-spacing:.45px;color:#272e39;text-align:left;overflow-wrap:anywhere'
const imageStyle = 'display:block;width:100%;height:auto;margin:0 auto'
export const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
export const textHtml = (s: string) => escapeHtml(s).replace(/\r\n?|\n/g, '<br>')
const chapter = /^(?:[0-9]+(?=[\s　.．、:：—-])|第[0-9一二三四五六七八九十百千零〇]+章|最后$|尾声$)/
const referenceHeading = /^(?:参考资料|参考文献|参考链接)$/

export function styled(
  tag: 'p' | 'h2' | 'blockquote' | 'section',
  role: ArticleRole,
  html: string,
  enabled = true,
) {
  return '<' + tag + (enabled ? ' style="' + styles[role] + '"' : '') + '>' + html + '</' + tag + '>'
}

function marked(block: Paragraph) {
  return (
    (block.content ?? [])
      .map((part) => {
        let text = textHtml(part.text)
        for (const mark of part.marks ?? []) {
          if (mark.type === 'strong') text = '<strong>' + text + '</strong>'
          if (mark.type === 'em') text = '<em>' + text + '</em>'
        }
        return text
      })
      .join('') || '<br>'
  )
}

export function articleShell(content: string, enabled = true) {
  return '<section' + (enabled ? ' style="' + base + '"' : '') + '>' + content + '</section>'
}

export function figureHtml(
  photo: Photo,
  index: number,
  source?: string,
  placeholder?: string,
  enabled = true,
) {
  const image = placeholder
    ? '<p><strong>' + textHtml(placeholder) + '</strong></p>'
    : '<img ' +
      (source ? 'src="' + escapeHtml(source) + '"' : 'data-asset="' + escapeHtml(photo.hash) + '"') +
      ' alt="' +
      escapeHtml(photo.caption || photo.name || '图 ' + num(index + 1)) +
      '"' +
      (enabled ? ' style="' + imageStyle + '"' : '') +
      '>'
  return (
    styled('section', 'figure', image, enabled) +
    (photo.caption ? styled('p', 'caption', textHtml(photo.caption), enabled) : '')
  )
}

export function articleHtml(
  draft: Draft,
  image?: (photo: Photo, index: number, styledLayout: boolean) => string,
) {
  const enabled = draft.layout === 'wechat-v1'
  let inReferences = false
  let figure = 0
  const photos = new Map(draft.photos.map((p) => [p.id, p]))
  const content = draft.body.content
    .map((block, i) => {
      if (block.type === 'picture') {
        const photo = photos.get(block.attrs?.slot ?? '')
        const index = figure++
        return photo
          ? (image?.(photo, index, enabled) ?? figureHtml(photo, index, undefined, undefined, enabled))
          : styled('p', 'body', '【图 ' + num(index + 1) + ' · 原图未匹配】', enabled)
      }
      const text = (block.content ?? [])
        .map((p) => p.text)
        .join('')
        .trim()
      const html = marked(block)
      if (block.type === 'heading') {
        inReferences = referenceHeading.test(text)
        return styled(
          'h2',
          inReferences ? 'referenceHeading' : chapter.test(text) ? 'chapter' : 'subheading',
          html,
          enabled,
        )
      }
      if (block.type === 'quote') return styled('blockquote', 'quote', html, enabled)
      const role = !text
        ? 'spacer'
        : inReferences
          ? 'reference'
          : i === 0
            ? 'intro'
            : /^[^｜\n]{1,36}｜\S/u.test(text)
              ? 'card'
              : text.includes('→') && text.split('→').length >= 3
                ? 'flow'
                : 'body'
      return styled('p', role, html, enabled)
    })
    .join('')
  return articleShell(content, enabled)
}

export function publicationHtml(snapshot: PublishedSnapshot) {
  let index = 0
  return articleShell(
    snapshot.blocks
      .map((block) => {
        if (block.tag === 'section') return block.photo ? figureHtml(block.photo, index++) : ''
        return styled(
          block.tag,
          block.role,
          block.text ? textHtml(block.text) : '<br>'.repeat(Math.max(1, block.breaks)),
        )
      })
      .join(''),
  )
}
