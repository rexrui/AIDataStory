import React, { useState, useRef } from 'react'
import { flushSync } from 'react-dom'
import { Picture, api, Icon, message, Field } from './common.tsx'
import { Outline } from './outline.tsx'
import { insert, type View } from './rich.tsx'
import { num, slots, type Photo, type Draft } from '../model.ts'
export function Details({
  d,
  patch,
  contentAssets = false,
}: {
  d: Draft
  patch: (p: Partial<Draft>) => void
  contentAssets?: boolean
}) {
  return (
    <>
      {contentAssets && (
        <>
          <label>
            正文排版
            <select value={d.layout ?? ''} onChange={(e) => patch({ layout: e.target.value === 'wechat-v1' ? 'wechat-v1' : undefined })}>
              <option value="">普通</option>
              <option value="wechat-v1">公众号 · 蓝红分节</option>
            </select>
          </label>
          <label>
            摘要
            <textarea value={d.summary ?? ''} onChange={(e) => patch({ summary: e.target.value })} rows={3} />
          </label>
          <label>
            封面
            <select value={d.cover ?? ''} onChange={(e) => patch({ cover: e.target.value })}>
              <option value="">默认取正文首图</option>
              {d.photos.map((photo) => (
                <option key={photo.id} value={photo.id}>
                  {photo.caption || photo.name}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      <Field label="读者" value={d.reader} set={(reader) => patch({ reader })} hint="写给谁看" />
      <Field
        label="写作目的"
        value={d.purpose}
        set={(purpose) => patch({ purpose })}
        hint="希望读者带走什么"
      />
      <Field label="标签" value={d.tags} set={(tags) => patch({ tags })} hint="空格分隔" />
      <Field
        label="参考资料与来源"
        value={d.reference}
        set={(reference) => patch({ reference })}
        hint="仅作文字记录"
      />
      <Field label="计划时间 · 上海" type="datetime-local" value={d.plan} set={(plan) => patch({ plan })} />
      <small>到点仅在工作台提醒。</small>
    </>
  )
}
function AssetThumbnail({
  photo,
  label,
  busy,
  choose,
}: {
  photo: Photo
  label: string
  busy: boolean
  choose: () => void
}) {
  const [failed, setFailed] = useState(false)
  const reserved = photo.hash === '0'.repeat(64)
  if (failed || reserved) {
    const action = reserved ? '补图' : '补回原图'
    return (
      <button className="missingThumb" disabled={busy} aria-label={label + ' · ' + action} onClick={choose}>
        <span>
          <Icon name="image" />
          {reserved ? '待补' : '缺图'}
        </span>
        {action}
      </button>
    )
  }
  return <Picture hash={photo.hash} alt={photo.caption || photo.name} onError={() => setFailed(true)} />
}

export function Side({
  generation,
  refresh,
  uploading,
  d,
  patch,
  view,
  tab,
  select,
  hide,
}: {
  generation: number
  refresh: () => void
  uploading: React.MutableRefObject<number>
  d: Draft
  patch: (p: Partial<Draft>) => void
  view: View
  tab: string
  select: (s: string) => void
  hide: () => void
}) {
  const [notice, warn] = useState('')
  const [err, error] = useState(''),
    [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null),
    replace = useRef('')
  const seq = slots(d)
  const current = useRef(d)
  current.current = d
  function photo(id: string, p: Partial<Photo>) {
    patch({
      photos: current.current.photos.map((a) => (a.id === id ? { ...a, ...p } : a)),
    })
  }
  async function upload(files: File[]) {
    uploading.current++
    setBusy(true)
    error('')
    try {
      for (const file of files) {
        if (file.size > 16 * 1024 * 1024) throw Error('单图最大 16 MB')
        const hash = await api<string>('upload', file)
        if (replace.current) {
          const old = current.current.photos.find((a) => a.id === replace.current)
          if (old) {
            const same = hash === old.hash
            photo(old.id, same ? {} : { hash, name: file.name, source: '' })
            refresh()
            warn(same ? '原图已补回，已保留来源与图注。' : '图片已更换，请重新核对来源、图注和使用权。')
          }
          break
        }
        patch({
          photos: [
            ...current.current.photos,
            {
              id: crypto.randomUUID(),
              hash,
              name: file.name,
              source: '',
              caption: '',
            },
          ],
        })
      }
    } catch (e) {
      error(message(e))
    } finally {
      uploading.current--
      setBusy(false)
    }
  }
  function move(idx: number, by: number, origin: HTMLButtonElement) {
    const summary = origin.closest('details')!.querySelector('summary')!
    const v = view.current!,
      pos: number[] = []
    v.state.doc.forEach((node, n) => {
      if (node.type.name === 'picture') pos.push(n)
    })
    const a = pos[idx],
      b = pos[idx + by]
    flushSync(() => {
      v.dispatch(
        v.state.tr
          .setNodeMarkup(a, undefined, { slot: seq[idx + by] })
          .setNodeMarkup(b, undefined, { slot: seq[idx] }),
      )
      warn('图 ' + num(idx + 1) + ' 已移至第 ' + num(idx + by + 1) + ' 位。')
    })
    summary.focus({ preventScroll: true })
    summary.scrollIntoView({ block: 'center' })
  }
  const tabs = ['素材', '提纲', '自查']
  const arr = [...new Set([...seq, ...d.photos.map((p) => p.id)])].map((id) =>
    d.photos.find((p) => p.id === id)!,
  )
  return (
    <aside className="side">
      <div role="tablist" className="tabs">
        {tabs.map((t, i) => (
          <button
            key={t}
            role="tab"
            aria-selected={tab === t}
            onKeyDown={(e) => {
              if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                const n = (i + (e.key === 'ArrowLeft' ? 2 : 1)) % 3
                select(tabs[n])
                ;(e.currentTarget.parentElement!.children[n] as HTMLElement).focus()
              }
            }}
            onClick={() => select(t)}
          >
            {t}
          </button>
        ))}
      </div>
      {tab === '素材' ? (
        <>
          <input
            type="file"
            hidden
            ref={input}
            multiple
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={(e) => {
              upload(Array.from(e.target.files || []))
              e.target.value = ''
            }}
          />
          <div className="line">
            <strong>文章素材 · {num(d.photos.length)}</strong>
            {!!arr.length && (
              <button
                disabled={busy}
                aria-label="添加素材"
                onClick={() => {
                  replace.current = ''
                  input.current!.click()
                }}
              >
                <Icon name="plus" />
              </button>
            )}
          </div>
          {!arr.length && (
            <>
              <button
                className="drop"
                disabled={busy}
                onClick={() => {
                  replace.current = ''
                  input.current!.click()
                }}
              >
                <Icon name="image" />
                选择本机图片
              </button>
              <p className="muted">原图保存在个人云端库。请记录出处，插入前核对使用权。</p>
              <small>PNG、JPEG、WebP 或 GIF · 每张最多 16 MB</small>
            </>
          )}
          {notice && (
            <p role="status" className="warn">
              {notice}
            </p>
          )}
          {busy && <p role="status">正在保存原图…</p>}
          {err && <p role="alert">{err}</p>}
          {d.from && (
            <button
              className="block outline"
              onClick={() => {
                const id = crypto.randomUUID()
                flushSync(() => {
                  patch({
                    photos: [
                      ...d.photos,
                      {
                        id,
                        hash: '0'.repeat(64),
                        name: '待补图片',
                        source: '',
                        caption: '',
                      },
                    ],
                  })
                  hide()
                })
                insert(view.current!, undefined, id)
              }}
            >
              在光标处预留图位
            </button>
          )}
          {arr.map((p, i) => {
            const n = seq.indexOf(p.id)
            const label = n < 0 ? '素材 ' + num(i + 1) : '图 ' + num(n + 1)
            const choose = () => {
              replace.current = p.id
              input.current!.click()
            }
            return (
              <section className="photo" data-photo={label} key={p.id}>
                <div className={i ? 'assetHeader compact' : 'assetHeader'}>
                  <AssetThumbnail
                    key={p.hash + generation}
                    photo={p}
                    label={label}
                    busy={busy}
                    choose={choose}
                  />
                  <div className="assetInfo">
                    <div className="assetName">
                      <strong>{n < 0 ? '未插入' : label}</strong>
                      <small>{p.name}</small>
                    </div>
                    <small>{p.source || '来源未填'}</small>
                  </div>
                </div>
                {n < 0 && (
                  <button
                    onClick={() => {
                      flushSync(hide)
                      insert(view.current!, undefined, p.id)
                    }}
                  >
                    插入正文
                  </button>
                )}
                <details>
                  <summary aria-label={label + ' 来源与图注 · 更多'}>来源与图注 · 更多</summary>
                  <div className="line actions">
                    {n >= 0 && (
                      <>
                        {n > 0 && <button onClick={(e) => move(n, -1, e.currentTarget)}>上移</button>}
                        {n < seq.length - 1 && (
                          <button onClick={(e) => move(n, 1, e.currentTarget)}>下移</button>
                        )}
                        <button
                          onClick={() => {
                            const v = view.current!
                            v.state.doc.forEach((node, pos) => {
                              if (node.attrs.slot === p.id)
                                v.dispatch(v.state.tr.delete(pos, pos + node.nodeSize))
                            })
                          }}
                        >
                          移出正文
                        </button>
                      </>
                    )}
                    <button className="reselect" disabled={busy} onClick={choose}>
                      重新选择
                    </button>
                  </div>
                  <Field label="来源" value={p.source} set={(source) => photo(p.id, { source })} />
                  <Field
                    label="图注 / 替代说明"
                    value={p.caption}
                    set={(caption) => photo(p.id, { caption })}
                  />
                  {n < 0 && (
                    <button onClick={() => patch({ photos: d.photos.filter((a) => a !== p) })}>
                      移除素材
                    </button>
                  )}
                </details>
              </section>
            )
          })}
        </>
      ) : tab === '提纲' ? (
        <Outline draft={d} view={view} hide={hide} />
      ) : (
        <>
          <strong>写作自查</strong>
          {['标题回应读者的问题', '事实、数字与引语有出处', '图片顺序和使用权已核对'].map((t, i) => (
            <label key={t} className="tick">
              <input
                type="checkbox"
                checked={d.checked[i]}
                onChange={() =>
                  patch({
                    checked: d.checked.map((v, j) => (j === i ? !v : v)),
                  })
                }
              />
              {t}
            </label>
          ))}
          {!d.from && (
            <section>
              <strong>选题信息</strong>
              <Details d={d} patch={patch} />
            </section>
          )}
        </>
      )}
    </aside>
  )
}
