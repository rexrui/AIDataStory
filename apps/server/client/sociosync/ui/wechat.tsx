import { PublishOptionsForm } from './publish-options.tsx'
import { CopyBody } from './copy-body.tsx'
import React, { useState } from 'react'
import type { Draft, Item } from '../model.ts'
import { api, assetBlob, message, Modal, Picture } from './common.tsx'

type Media = { number: string; caption: string; hash: string }
type Result = {
  account: string
  status?: 'failed' | 'verify' | 'done'
  lastVersion?: number
  mediaId: string
  html: string
  limitError?: string
  cover: string
  gifs: Media[]
  staticImages: Media[]
}

export function WeChatSettings() {
  return (
    <section className="wx-settings">
      <h2>个人微信订阅号</h2>
      <p>云端微信连接暂未启用。原有绑定已冻结，请保留后台手工修改，勿重复同步。</p>
    </section>
  )
}

export function WeChatDraft({ item, draft, kind }: { item: Item; draft: Draft; kind: 'master' | 'post' }) {
  const [open, setOpen] = useState(false)
  const [preview, setPreview] = useState<Result>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function run() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      setPreview(await api<Result>('wechat-preview', { id: item.id, kind, base: item.seq, version: draft.v }))
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }

  async function download(image: Media) {
    try {
      const url = URL.createObjectURL(await assetBlob(image.hash))
      const link = document.createElement('a')
      link.href = url
      link.download = '图-' + image.number + '.gif'
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 30_000)
    } catch (e) {
      setError(message(e))
    }
  }

  return (
    <>
      <button
        onClick={() => {
          setOpen(true)
          setPreview(undefined)
          void run()
        }}
      >
        微信草稿预览
      </button>
      {open && (
        <Modal
          title="微信草稿预览与确认"
          close={() => {
            if (!busy) setOpen(false)
          }}
        >
          <p>
            {kind === 'master' ? '母稿' : '订阅号稿'} v{draft.v} · {draft.title || '无标题'}
          </p>
          <p>仅预览，云端同步暂未启用。请先核对后台手工修改和已有草稿，避免重复创建。</p>
          {error && <p role="alert">{error}</p>}
          {(preview?.limitError || error.includes('完整排版正文超过')) && (
            <section>
              <p role="alert">{preview?.limitError || error}</p>
              <CopyBody
                key={draft.v}
                d={draft}
                cover={
                  draft.photos.find((p) => p.id === draft.cover) ??
                  item.master.photos.find((p) => p.hash === preview?.cover)
                }
                showBody={false}
              />
            </section>
          )}
          {kind === 'post' && <PublishOptionsForm value={draft.publishOptions} />}
          {busy && <p role="status">正在处理，请等待回执</p>}
          {preview && (
            <>
              <details open>
                <summary>正文及图位预览</summary>
                {preview.cover && <Picture hash={preview.cover} alt="草稿封面" className="wx-cover" />}
                <div className="wx-preview" dangerouslySetInnerHTML={{ __html: preview.html }} />
                {!!preview.staticImages.length && (
                  <div className="wx-thumbnails">
                    {preview.staticImages.map((image) => (
                      <figure key={image.number}>
                        <Picture hash={image.hash} alt={'静图 ' + image.number} />
                        <figcaption>
                          图 {image.number} {image.caption}
                        </figcaption>
                      </figure>
                    ))}
                  </div>
                )}
              </details>
              {!!preview.gifs.length && (
                <section>
                  <p>草稿包含 {preview.gifs.length} 处 GIF 图位。请下载原件，在微信后台按编号替换图位。</p>
                  {preview.gifs.map((image) => (
                    <button key={image.number} onClick={() => download(image)}>
                      下载图 {image.number} GIF · {image.caption}
                    </button>
                  ))}
                </section>
              )}
            </>
          )}
        </Modal>
      )}
    </>
  )
}
