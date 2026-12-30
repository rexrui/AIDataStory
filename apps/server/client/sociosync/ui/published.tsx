import React, { useState } from 'react'
import type { Entry, Item } from '../model.ts'
import type { PublishedSnapshot } from '../published.ts'
import { publicationHtml } from '../article-layout.ts'
import { Article } from './article.tsx'
import { api, command, historyOf, message, Modal, Picture } from './common.tsx'

export function Published({
  item,
  update,
  historical,
}: {
  item: Item
  update: (item: Item) => void
  historical?: boolean
}) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<PublishedSnapshot>()
  const [preview, setPreview] = useState<PublishedSnapshot>()
  const [payload, setPayload] = useState<unknown>()
  const [file, setFile] = useState<File>()
  const [kind, setKind] = useState<'master' | 'post'>('master')
  const [versions, setVersions] = useState<Entry[]>([])
  const [sourceVersion, setSourceVersion] = useState<number>()
  const [checked, setChecked] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const reset = () => {
    setPreview(undefined)
    setChecked(false)
    setError('')
  }
  async function inspect() {
    if (!file || busy) return
    reset()
    setBusy(true)
    try {
      if (file.size > 2 * 1024 * 1024) throw Error('快照 JSON 不能超过 2 MiB')
      const publication = JSON.parse(await file.text())
      const result = await api<PublishedSnapshot>('publication-preview', {
        id: item.id,
        base: item.seq,
        sourceKind: kind,
        sourceVersion,
        publication,
      })
      setPayload(publication)
      setPreview(result)
    } catch (e) {
      setError(e instanceof SyntaxError ? '请提供有效的实发快照 JSON' : message(e))
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    if (!preview || !checked || busy) return
    setBusy(true)
    setError('')
    try {
      update(
        await command(item, 'attachPublication', {
          sourceKind: kind,
          sourceVersion,
          publication: payload,
          confirmed: true,
        }),
      )
      setOpen(false)
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section>
      <h2>实发快照</h2>
      {item.publications?.map((p) => (
        <button key={p.sourceKey} onClick={() => setView(p)}>
          {p.title} · {p.published}
        </button>
      ))}
      {!item.publications?.length && <p>尚无实发快照</p>}
      {!historical && (
        <button
          onClick={async () => {
            reset()
            setFile(undefined)
            setSourceVersion(undefined)
            setVersions([])
            setOpen(true)
            try {
              setVersions(await historyOf(item))
            } catch (e) {
              setError(message(e))
            }
          }}
        >
          导入实发快照
        </button>
      )}
      {open && (
        <Modal
          title="导入实发快照"
          close={() => {
            if (!busy) setOpen(false)
          }}
        >
          <p>从同一作品导入微信实发 JSON，并用指定稿件中的正文图片逐位核对。</p>
          <label>
            用于核对图位的稿件
            <select
              value={kind}
              disabled={busy}
              onChange={(e) => {
                setKind(e.target.value === 'post' ? 'post' : 'master')
                setSourceVersion(undefined)
                reset()
              }}
            >
              <option value="master">母稿 v{item.master.v}</option>
              {item.post && <option value="post">订阅号稿 v{item.post.v}</option>}
            </select>
          </label>
          <label>
            图片依据版本
            <select
              value={sourceVersion ?? ''}
              disabled={busy}
              onChange={(e) => {
                setSourceVersion(e.target.value ? Number(e.target.value) : undefined)
                reset()
              }}
            >
              <option value="">当前稿件 v{item[kind]?.v}</option>
              {[
                ...new Set(
                  versions.flatMap(({ item: old }) => {
                    const version = old[kind]?.v
                    return version && version !== item[kind]?.v ? [version] : []
                  }),
                ),
              ].map((version) => (
                <option key={version} value={version}>
                  历史 v{version}
                </option>
              ))}
            </select>
          </label>
          <label>
            实发快照 JSON
            <input
              type="file"
              accept=".json,application/json"
              disabled={busy}
              onChange={(e) => {
                reset()
                setFile(e.target.files?.[0])
              }}
            />
          </label>
          <button disabled={!file || busy} onClick={inspect}>
            检查快照与图位
          </button>
          {error && <p role="alert">{error}</p>}
          {preview && (
            <>
              <Metadata p={preview} />
              <ol className="snapshot-images">
                {preview.blocks
                  .filter((b) => b.photo)
                  .map((b, index) => (
                    <li key={index}>
                      <Picture hash={b.photo!.hash} alt={b.photo!.name} />
                      <span>
                        {b.gif ? 'GIF' : '静图'} · {b.photo!.name}
                      </span>
                    </li>
                  ))}
              </ol>
              <label className="tick">
                <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
                我已按顺序核对实发图片与所选原稿原件
              </label>
              <button className="primary block" disabled={!checked || busy} onClick={save}>
                确认附记实发快照
              </button>
            </>
          )}
        </Modal>
      )}
      {view && (
        <Modal title="实发快照" close={() => setView(undefined)}>
          <Metadata p={view} />
          <Article html={publicationHtml(view)} />
        </Modal>
      )}
    </section>
  )
}

function Metadata({ p }: { p: PublishedSnapshot }) {
  return (
    <>
      <h3>{p.title}</h3>
      <p>
        {p.platform} · {p.account} · {p.published}
      </p>
      <p>
        源链接 <span>{p.source}</span>
      </p>
      {p.collection && <p>合集 · {p.collection}</p>}
      <p>
        {p.original ? '实发版标记原创' : '实发版未标记原创'} ·{' '}
        {p.tipEntry ? '实发版显示赞赏入口' : '实发版未显示赞赏入口'}
      </p>
      {p.notice && <p>平台提示 · {p.notice}</p>}
      <p>
        图位依据 · {p.basis.kind === 'post' ? '订阅号稿' : '母稿'} v{p.basis.version}
      </p>
    </>
  )
}
