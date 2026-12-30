import { protectDraft, suspended } from './session.ts'
import React, { useEffect, useRef, useState } from 'react'
import { display, local, phase, plain, words, slots, type Draft, type Item, type Entry } from '../model.ts'
import { mutation, command, historyOf, message, Modal, Icon, type EditProps } from './common.tsx'
import { PostFields, ReadDraft, Compare } from './preview.tsx'
import { locked, nextStep } from '../model.ts'
import { Side, Details } from './side.tsx'
import { focusBody, Rich, Toolbar, type View } from './rich.tsx'
import { useResume } from './resume.ts'
export function Editor({ visit, origin, item, update, guard, back, all, mode, route, rid }: EditProps) {
  const post = mode === 'post',
    get = (i: Item) => (post ? i.post! : i.master)
  const initial = get(item)
  const syncing = useRef(false)
  const move = async (m: string, r = '') => {
    if (await save()) route(m, r)
  }
  const [d, set] = useState(initial),
    draft = useRef(d),
    saved = useRef(item),
    dirty = useRef(false),
    running = useRef<Promise<boolean> | null>(null)
  const [saving, setSaving] = useState(false),
    [error, err] = useState(''),
    [modal, open] = useState(['资料', '选题', '对照'].includes(rid) ? rid : ''),
    [tab, setTab] = useState('素材'),
    [entries, history] = useState<Entry[]>([]),
    [reset, remount] = useState(0)
  const [settings, configure] = useState<Partial<Draft>>({})
  const [focus, focusMode] = useState(false)
  const view: View = useRef(null),
    timer = useRef<number>(0),
    ime = useRef(false)
  const uploading = useRef(0)
  const switching = useRef(false),
    pending = useRef<{
      draft: Draft
      request: ReturnType<typeof mutation>
    } | null>(null)
  const composing = () => ime.current || !!view.current?.composing
  const photos = useRef(new Map(d.photos.map((a) => [a.id, a])))
  function patch(p: Partial<Draft>) {
    const next = {
      ...draft.current,
      ...p,
      final:
        draft.current.final &&
        !('body' in p || 'photos' in p || 'title' in p || 'summary' in p || 'cover' in p || 'layout' in p),
      approved: '',
    }
    next.photos.forEach((a) => photos.current.set(a.id, a))
    for (const id of slots(next))
      if (!next.photos.some((a) => a.id === id) && photos.current.has(id))
        next.photos = [...next.photos, photos.current.get(id)!]
    if (!post && next.cover && !next.photos.some((a) => a.id === next.cover)) next.cover = ''
    dirty.current = true
    draft.current = next
    set(next)
    clearTimeout(timer.current)
    timer.current = window.setTimeout(save, 1000)
  }
  function sync(i: Item) {
    saved.current = i
    update(i)
    dirty.current = false
    draft.current = get(i)
    set(get(i))
    err('')
  }
  async function flush() {
    if (suspended()) return false
    if (uploading.current) {
      err('图片正在入库，请完成后再切换')
      return false
    }
    if (switching.current || composing()) {
      if (dirty.current) {
        clearTimeout(timer.current)
        timer.current = window.setTimeout(save, 400)
      }
      return false
    }
    setSaving(true)
    try {
      while (dirty.current) {
        if (ime.current || view.current?.composing) {
          clearTimeout(timer.current)
          timer.current = window.setTimeout(save, 500)
          return false
        }
        if (!pending.current) {
          pending.current = {
            draft: draft.current,
            request: mutation(saved.current, post ? 'savePost' : 'save', {
              draft: draft.current,
              fields: syncing.current ? { sync: 'yes' } : {},
            }),
          }
          syncing.current = false
        }
        const writing = pending.current.draft
        const i = await pending.current.request.run()
        pending.current = null
        if (writing === draft.current) sync(i)
        else {
          saved.current = i
          update(i)
        }
      }
      return true
    } catch (e) {
      if ((e as any)?.definitive) pending.current = null
      err(message(e))
      return false
    } finally {
      setSaving(false)
    }
  }
  function save() {
    return (running.current ??= flush().finally(() => {
      running.current = null
    }))
  }
  React.useLayoutEffect(() => {
    const release = protectDraft(() => {
      const keep = !!(dirty.current || uploading.current || composing())
      if (keep) clearTimeout(timer.current)
      return keep
    })
    guard.current = save
    const leave = (e: BeforeUnloadEvent) => {
      if (dirty.current || uploading.current || composing()) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    const restored = () => {
      clearTimeout(timer.current)
      if (dirty.current) err('已恢复原账号，请重试保存当前修改')
    }
    window.addEventListener('sociosync-restored', restored)
    const key = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 's' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        if (!e.isComposing) save()
      }
    }
    window.addEventListener('beforeunload', leave)
    window.addEventListener('keydown', key)
    return () => {
      release()
      window.removeEventListener('sociosync-restored', restored)
      guard.current = null
      clearTimeout(timer.current)
      window.removeEventListener('beforeunload', leave)
      window.removeEventListener('keydown', key)
    }
  }, [])
  async function action(op: string, v?: number) {
    if (!(await save()) || switching.current || composing()) return
    switching.current = true
    const before = draft.current
    try {
      const next = await command(saved.current, post && op === 'restore' ? 'restorePost' : op, { v })
      if (before !== draft.current || composing()) {
        saved.current = next
        update(next)
        dirty.current = true
        clearTimeout(timer.current)
        timer.current = window.setTimeout(save, 100)
        return
      }
      if (op === 'derive') {
        update(next)
        route('post', '资料')
        return
      }
      sync(next)
      open('')
      if (op === 'restore') remount((r) => r + 1)
    } catch (e) {
      err(message(e))
      open('')
    } finally {
      switching.current = false
    }
  }
  async function versions() {
    try {
      const list = await historyOf(saved.current)
      history(list)
      open('历史')
    } catch (e) {
      err(message(e))
    }
  }
  function select(s: string) {
    setTab(s)
    if (focus || matchMedia('(max-width:1023px)').matches) open('辅助')
    else document.querySelector('.dock')?.scrollTo(0, 0)
  }
  const close = () => open('')
  // The hidden dock and mobile drawer must both retry thumbnails after the same bytes are restored.
  const [generation, reload] = useState(0)
  const side = (
    <Side
      {...{
        uploading,
        d,
        patch,
        view,
        tab,
        select,
        hide: close,
        generation,
        refresh: () => reload((n) => n + 1),
      }}
    />
  )
  const repair = useRef(post ? rid : '')
  useEffect(() => {
    // Run once, after the target pane is mounted and any native dialog has taken focus.
    const target = repair.current
    if (!target) return
    let field: HTMLElement | null = null
    if (target === 'direct-cancel') field = document.getElementById('directEntry')
    if (target === '标题') field = document.querySelector('.title')
    if (target === '正文' && view.current) {
      repair.current = ''
      focusBody(view.current)
      return
    }
    if (target.startsWith('post-')) {
      if (modal !== '资料') {
        document.querySelector<HTMLElement>('.post-settings')?.focus()
        open('资料')
        return
      }
      field = document.getElementById(target)
    }
    if (target === '图片' || /^图 \d+$/.test(target)) {
      if (matchMedia('(max-width:1023px)').matches && modal !== '辅助') {
        document.querySelector<HTMLElement>('footer .mobile')?.focus()
        open('辅助')
        return
      }
      const pane = document.querySelector(modal === '辅助' ? 'dialog.drawer' : '.dock')
      const button = pane?.querySelector<HTMLButtonElement>('[data-photo="' + target + '"] .reselect')
      if (button) {
        button.closest('details')!.open = true
        field = button
      } else field = pane?.querySelector<HTMLButtonElement>('.drop, [aria-label="添加素材"]') || null
    }
    repair.current = ''
    field?.focus({ preventScroll: true })
    field?.scrollIntoView({ block: 'center' })
  }, [modal])
  const parent = item.origin
  const source = parent && all.find((i) => i.id === parent.item)?.records?.find((r) => r.id === parent.record)
  const note = source && source.reviews?.find((n) => n.id === parent?.note)
  useResume(view, saved, !!parent && !post && !['选题', '资料', '对照'].includes(rid), reset)
  async function returnToReview() {
    if (!parent || !source || !note || composing() || !(await save()) || composing()) return
    visit(parent.item, note.isolated ? 'record' : 'review', source.id)
  }
  const status = saving ? '保存中' : dirty.current ? '未保存' : '已保存 · ' + local(d.at).slice(11)
  const latest = entries[0]?.item
  const dispute = item.disputes?.find((d) => !d.resolved && d.account === initial.account)
  return (
    <div
      className={focus ? 'workspace focus' : 'workspace'}
      onCompositionStart={() => (ime.current = true)}
      onCompositionEnd={() => {
        ime.current = false
        if (dirty.current) {
          clearTimeout(timer.current)
          timer.current = window.setTimeout(save, 500)
        }
      }}
    >
      <header className="top">
        <button
          onClick={() => (post ? move('master') : back())}
          autoFocus={origin === '作品复盘'}
          aria-label={
            post
              ? '返回母稿'
              : origin === '作品复盘'
                ? '返回作品复盘'
                : mode === 'asset-edit'
                  ? '返回阅读'
                  : '返回列表'
          }
        >
          <Icon name="back" />
          <span>{post ? '母稿' : mode === 'asset-edit' ? '返回阅读' : origin}</span>
        </button>
        <small className="secondary">/</small>
        <strong>
          {post ? '订阅号稿' : '母稿'} · v{d.v}
        </strong>
        <small role="status">
          {!saving && !dirty.current && <Icon name="check" />}
          {status}
        </small>
        <button aria-label="历史" onClick={versions}>
          <Icon name="history" />
          <span>版本历史</span>
        </button>
        {post ? (
          <button className="primary" onClick={() => move('preview')}>
            预览与检查
          </button>
        ) : (
          <>
            {item.post && (
              <button className={d.final ? 'primary' : ''} onClick={() => move('post')}>
                订阅号稿
              </button>
            )}
            {d.final ? (
              !item.post && (
                <button className="primary" onClick={() => action('derive')}>
                  制作订阅号稿
                </button>
              )
            ) : (
              <button className="primary" onClick={() => action('final')}>
                定稿
              </button>
            )}
          </>
        )}
      </header>
      {!!error && (
        <div role="alert">
          ！{error} {error.includes('图 ') && <button onClick={() => select('素材')}>修复图片</button>}
          <button onClick={save}>重试</button>
          <button onClick={() => open('备份')}>复制备份</button>
          <button onClick={versions}>对照版本</button>
        </div>
      )}
      <div className="columns">
        <div className="writing">
          <Toolbar
            focus={focus}
            toggle={() => focusMode(!focus)}
            view={view}
            tab={select}
            save={() => save()}
          />
          <div className="scroll">
            <article>
              {item.records
                ?.filter((r) => locked(r) || r.uncertain)
                .map((r) => (
                  <div key={r.id} className="warn">
                    {r.account} · v{r.v} · 请勿重复操作{' '}
                    <button onClick={() => move('record', r.id)}>{nextStep(r)}</button>
                  </div>
                ))}
              {post ? (
                <>
                  <div className="line meta">
                    <strong>{d.approved ? '已确认' : '待检查'}</strong>来源母稿 v{d.from}
                    <button
                      className="post-settings"
                      onClick={() => {
                        configure({})
                        open('资料')
                      }}
                    >
                      <Icon name="edit" />
                      账号与排版
                    </button>
                    <button onClick={() => open('对照')}>
                      对照母稿{item.master.v !== d.from ? ' · 已更新' : ''}
                    </button>
                  </div>
                  <div className="line">
                    <small>
                      {d.alias || '待填账号'} · {d.account}　{display(d.plan)}
                    </small>
                    {dispute ? (
                      <button onClick={() => move('record', dispute.id)}>核查补登冲突</button>
                    ) : !item.records?.some((r) => r.account === d.account) ? (
                      <button id="directEntry" onClick={() => move('direct')}>
                        直接补登
                      </button>
                    ) : (
                      <button
                        onClick={() => move('record', item.records!.find((r) => r.account === d.account)!.id)}
                      >
                        查看发布记录
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <div className="line meta">
                  <strong>{phase(d)}</strong>
                  <button
                    onClick={() => {
                      configure({})
                      open('选题')
                    }}
                  >
                    <Icon name="clock" />
                    {d.plan ? display(d.plan) : '设置计划'}
                    <Icon name="edit" />
                  </button>
                </div>
              )}
              {!post && parent && source && note && (
                <div className="reviewSource">
                  <button onClick={returnToReview}>
                    <Icon name="back" />
                    {note.isolated ? '历史出处 · 关联已隔离' : '返回作品复盘'} · {source.title}
                  </button>
                  <p>{note.text}</p>
                </div>
              )}
              <textarea
                rows={1}
                aria-label="标题"
                className="title"
                placeholder="文章标题"
                value={d.title}
                onChange={(e) => patch({ title: e.target.value })}
                onKeyDown={(e) => {
                  const forward = e.key === 'Tab' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey
                  if ((e.key === 'Enter' || forward) && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault()
                    if (view.current) focusBody(view.current)
                  }
                }}
              />
              <Rich key={reset} draft={d} view={view} onChange={(body) => patch({ body })} />
            </article>
          </div>
          <footer>
            <small className="selectedPicture">已选中图片，输入将替换</small>
            <small>
              {post ? '订阅号稿' : '母稿'} · {slots(d).length} 张插图 /{' '}
              {Array.from(words(d).replace(/\s/g, '')).length} 字
            </small>
            <button className="mobile" onClick={() => select(tab)}>
              <Icon name="panel" />
              素材与提纲
            </button>
            <small className="secondary">{d.final ? '继续编辑将创建新版本' : '保存在个人云端库'}</small>
          </footer>
        </div>
        <div className="dock">{side}</div>
      </div>
      {modal === '辅助' && (
        <Modal title="创作助手" kind="drawer" close={close}>
          {side}
        </Modal>
      )}
      {modal === '资料' && (
        <Modal title="订阅号 · 账号与排版" close={close}>
          <PostFields d={{ ...d, ...settings }} masterCover={item.master.photos.find((photo) => photo.id === item.master.cover)} patch={(p) => configure({ ...settings, ...p })} />
          <button
            className="primary block"
            onClick={async () => {
              if (Object.keys(settings).length) patch(settings)
              await save()
              close()
            }}
          >
            保存并返回
          </button>
        </Modal>
      )}
      {modal === '对照' && (
        <Modal title="比较母稿与订阅号稿" close={close}>
          <Compare
            d={d}
            m={item.master}
            apply={(p) => {
              syncing.current = true
              patch(p)
              remount((r) => r + 1)
              close()
            }}
          />
        </Modal>
      )}
      {modal === '选题' && (
        <Modal title="选题与计划" close={close}>
          <Details contentAssets d={{ ...d, ...settings }} patch={(p) => configure({ ...settings, ...p })} />
          {(settings.plan ?? d.plan) &&
            all.some(
              (a) => a.id !== item.id && !a.archived && a.master.plan === (settings.plan ?? d.plan),
            ) && <p className="warn">同一时刻还有其他稿件计划。</p>}
          <button
            className="primary block"
            onClick={async () => {
              if (Object.keys(settings).length) patch(settings)
              await save()
              close()
            }}
          >
            保存并返回
          </button>
        </Modal>
      )}
      {modal === '备份' && (
        <Modal title="全选并复制备份" close={close}>
          <textarea readOnly rows={10} onFocus={(e) => e.target.select()} value={d.title + '\n' + plain(d)} />
        </Modal>
      )}
      {modal === '历史' && latest && (
        <Modal title={post ? '订阅号稿历史' : '母稿历史'} close={close}>
          {latest.seq !== saved.current.seq && (
            <div className="warn">
              本页版本已落后。当前文字如下，请先备份。
              <pre>{d.title + '\n' + plain(d)}</pre>
              <button
                onClick={async () => {
                  try {
                    const copy = await command(undefined, 'save', {
                      draft: { ...d, title: d.title + ' · 副本' },
                    })
                    update(copy)
                    sync(latest)
                    remount((r) => r + 1)
                    close()
                  } catch (e) {
                    err(message(e))
                    close()
                  }
                }}
              >
                另存母稿副本并载入最新稿
              </button>
              <button
                onClick={() => {
                  sync(latest)
                  remount((r) => r + 1)
                  close()
                }}
              >
                放弃本页改动并载入最新稿
              </button>
            </div>
          )}
          {entries
            .map((e) => get(e.item))
            .filter((m, i, xs) => m && (!i || m.v !== xs[i - 1]?.v))
            .map((m) => (
              <details key={m.v}>
                <summary>
                  v{m.v} · {post ? (m.approved ? '已确认' : '草稿') : phase(m)} · {display(local(m.at))}　
                  {m.title || '无标题'}
                </summary>
                <ReadDraft d={m} />
                <p>
                  {m.reader} · {m.purpose} · {m.reference}
                </p>
                {m.photos.map((a) => (
                  <small key={a.id}>
                    {a.name} · {a.source}　
                  </small>
                ))}
                {!post && m.final && !item.post && (
                  <button onClick={() => action('derive', m.v)}>从此版制作订阅号稿</button>
                )}
                {post && (
                  <>
                    <p>
                      {m.alias} / {m.account} · {m.author} · {m.summary} · 封面{' '}
                      {m.photos.find((a) => a.id === m.cover)?.name} ·{' '}
                      {m.approved && '本人确认于 ' + display(local(m.approved))}
                    </p>
                  </>
                )}
                <small>
                  {display(m.plan)} · {m.tags} · {m.photos.length} 张素材
                </small>
                {latest.seq === saved.current.seq && (
                  <button className="outline block" onClick={() => action('restore', m.v)}>
                    恢复为新版本
                  </button>
                )}
              </details>
            ))}
        </Modal>
      )}
    </div>
  )
}
