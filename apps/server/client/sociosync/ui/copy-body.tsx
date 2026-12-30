import { articleHtml, figureHtml } from '../article-layout.ts'
import React, { useState } from 'react'
import { num, plain, sequence, type Draft, type Photo } from '../model.ts'
import { assetBlob, message } from './common.tsx'
import { DraftBody } from './preview.tsx'

const maxCopyBytes = 24 * 1024 * 1024

function dataURL(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result))
    reader.onerror = () => reject(new Error('原图无法编码'))
    reader.readAsDataURL(blob)
  })
}

async function htmlFor(draft: Draft, photos: Photo[], markers: boolean) {
  const cached = new Map<string, { url: string; size: number }>()
  let total = 0
  if (!markers) {
    for (const photo of photos) {
      let original = cached.get(photo.hash)
      if (!original) {
        const blob = await assetBlob(photo.hash)
        if (total + blob.size > maxCopyBytes) throw Error('原图超过复制上限，请复制带图位正文并分别补传')
        original = { url: await dataURL(blob), size: blob.size }
        cached.set(photo.hash, original)
      }
      total += original.size
      if (total > maxCopyBytes) throw Error('原图超过复制上限，请复制带图位正文并分别补传')
    }
  }
  return articleHtml(draft, (photo, i, styled) =>
    figureHtml(photo, i, cached.get(photo.hash)?.url, markers ? '【图 ' + num(i + 1) + '】' : undefined, styled))
}

async function download(photo: Photo, name: string) {
  const blob = await assetBlob(photo.hash)
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name + '.' + (blob.type === 'image/jpeg' ? 'jpg' : blob.type.slice('image/'.length))
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export function CopyBody({ d, cover, showBody = true }: { d: Draft; cover?: Photo; showBody?: boolean }) {
  const [status, setStatus] = useState('')
  const [manual, setManual] = useState<string>()
  const [busy, setBusy] = useState(false)
  const photos = sequence(d).map(({ photo }) => photo)
  async function copy(mode: 'images' | 'markers' | 'title') {
    const text = mode === 'title' ? d.title : plain(d)
    setBusy(true)
    setManual(undefined)
    setStatus('')
    try {
      if (mode === 'title') await navigator.clipboard.writeText(text)
      else {
        // Initialize the write on the button gesture, before authenticated image reads complete.
        if (!navigator.clipboard?.write || typeof ClipboardItem === 'undefined') throw Error('剪贴板不可用')
        let problem = ''
        const html = htmlFor(d, photos, mode === 'markers')
          .then((value) => new Blob([value], { type: 'text/html' }))
          .catch((e) => {
            problem = message(e)
            throw e
          })
        try {
          await navigator.clipboard.write([
            new ClipboardItem({
              'text/plain': new Blob([text], { type: 'text/plain' }),
              'text/html': html,
            }),
          ])
        } catch (e) {
          // Consume any rejected image read even when the browser denies the clipboard permission.
          void html.catch(() => {})
          throw Error(problem || '剪贴板不可用')
        }
      }
      setStatus(
        mode === 'title'
          ? '已复制标题'
          : mode === 'markers'
            ? '已复制带图位正文'
            : '已复制正文，请粘贴后核对动图',
      )
    } catch (e) {
      setManual(text)
      setStatus(message(e) + '。可手选下方文字，并按图位补传。')
    } finally {
      setBusy(false)
    }
  }
  async function take(photo: Photo, label: string) {
    try {
      await download(photo, label)
      setStatus('已请求下载 ' + label)
    } catch (e) {
      setStatus(message(e))
    }
  }
  return (
    <>
      <div className="ow-copy">
        <button className="primary" disabled={busy} onClick={() => copy('images')}>
          复制图文正文
        </button>
        <button disabled={busy} onClick={() => copy('title')}>
          复制标题
        </button>
        {!!photos.length && (
          <button disabled={busy} onClick={() => copy('markers')}>
            复制带图位正文
          </button>
        )}
        {cover && <button onClick={() => take(cover, '封面')}>下载封面</button>}
        {!!photos.length && (
          <details>
            <summary>补传原图</summary>
            <p>若公众号过滤了图片，复制带图位正文，按编号上传原件并预览确认动图。</p>
            {photos.map((photo, i) => (
              <button key={i} onClick={() => take(photo, '图-' + num(i + 1))}>
                图 {num(i + 1)} · {photo.caption || photo.name}
              </button>
            ))}
          </details>
        )}
        <p role="status">{status}</p>
        {manual !== undefined && (
          <textarea
            aria-label="手选复制内容"
            rows={5}
            readOnly
            value={manual}
            onFocus={(e) => e.target.select()}
          />
        )}
      </div>
      {showBody && <DraftBody d={d} />}
    </>
  )
}
