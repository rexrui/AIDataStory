import { format, ensure, type Library } from './store.js'
import { articleHtml, escapeHtml, figureHtml } from './article-layout.js'
import { num, sequence, type Draft } from './model.js'

export const escapedUrlLimit = 512
export function compactDraft(lib: Library, draft: Draft) {
  const title = draft.title.trim()
  ensure(title && title.length <= 32, '请填写最多 32 字的标题')
  const author = draft.author?.trim() ?? ''
  const summary =
    draft.summary?.trim() ||
    draft.body.content
      .flatMap((b) => b.content?.map((t) => t.text) ?? [])
      .join('')
      .trim()
  ensure([...author].length <= 16, '作者最多 16 字')
  const cover = draft.photos.find((p) => p.id === draft.cover)
  ensure(cover, '请先为此稿选择封面')
  function media(hash: string, isCover = false): Media | undefined {
    const bytes = lib.read(hash)
    ensure(bytes, '原图缺失，请在编辑器中核对')
    const ext = format(bytes)
    if (ext === 'gif' && !isCover) return
    ensure(ext === 'jpeg' || ext === 'png', '草稿封面及正文静图只支持 JPG 或 PNG')
    return { bytes, ext, hash }
  }
  const thumb = media(cover.hash, true)!
  const images = sequence(draft).map(({ photo }, index) => ({
    number: num(index + 1),
    caption: photo.caption,
    hash: photo.hash,
    media: media(photo.hash),
  }))
  ensure(summary, '请先填写正文或摘要')
  function render(urls?: Map<string, string>) {
    return articleHtml(draft, (photo, index, styledLayout) => {
      const item = images[index]
      const url = urls?.get(item.hash)
      if (urls && item.media) ensure(url, '正文静图尚未取得上传链接')
      if (url) ensure(escapeHtml(url).length <= escapedUrlLimit, '正文图片链接超过长度限制')
      const marker =
        '【图 ' + item.number + ' · ' + (item.media ? '静图待手工上传' : 'GIF 待在微信后台手工补传') + '】'
      return figureHtml(photo, index, url, url ? undefined : marker, styledLayout)
    })
  }
  const fits = (html: string) => html.length < 20_000 && Buffer.byteLength(html) < 1_000_000
  const limitMessage =
    '完整排版正文超过微信草稿接口限制（少于 2 万字符且小于 1 MB）。请复制完整排版，到微信后台手工粘贴补图。'
  const preview = render()
  // The short placeholder and image markup both have to fit. Actual URL lengths are checked again.
  const minimum = render(
    new Map(images.filter((i) => i.media).map((i) => [i.hash, 'https://mmbiz.qpic.cn/x'])),
  )
  const limitError = fits(preview) && fits(minimum) ? '' : limitMessage
  function html(urls: Map<string, string>) {
    const value = render(urls)
    ensure(fits(value), limitMessage)
    return value
  }
  return {
    thumb,
    images,
    html,
    preview,
    limitError,
    title,
    author,
    summary: [...summary].slice(0, 120).join(''),
    gifs: images.filter((i) => !i.media).map(({ number, caption, hash }) => ({ number, caption, hash })),
  }
}
type Media = { bytes: Buffer; ext: 'png' | 'jpeg'; hash: string }
