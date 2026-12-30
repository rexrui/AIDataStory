import { card, type Card } from '../../../src/sociosync/card.ts'
import { WeChatSettings } from './wechat.tsx'
import React, { useState, useRef, useEffect, useLayoutEffect } from 'react'
import { createRoot } from 'react-dom/client'
import {
  fresh,
  display,
  local,
  phase,
  notes,
  reminder,
  completeAt,
  type ReviewLink,
  type Draft,
  type Item,
} from '../model.ts'
import { mutation, api, start, command, message, Icon, Modal, Field } from './common.tsx'
import { Preview } from './preview.tsx'
import { DisputeList, RecordList, RecordPage } from './records.tsx'
import { locked, stats, nextStep } from '../model.ts'
import { Review, ReviewQueue } from './review.tsx'
import { Weekly, type Selection } from './weekly.tsx'
import { Assets, AssetDetail } from './assets.tsx'
const Retry = () => (
  <div className="empty">
    <button onClick={() => location.reload()}>重新读取</button>
  </div>
)
const Details = React.lazy(() =>
  import('./side.tsx').then(({ Details }) => ({ default: Details })).catch(() => ({ default: Retry })),
)
const Editor = React.lazy(() =>
  import('./editor.tsx').then(({ Editor }) => ({ default: Editor })).catch(() => ({ default: Retry })),
)

const pages = ['工作台', '作品库', '内容日历', '发布记录', '订阅号周报']
const addDay = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10)
function App({ items, first }: { items: Item[]; first: Card[] }) {
  const [cards, setCards] = useState(first)
  const [loading, setLoading] = useState(true)
  const generation = useRef(0)
  async function refreshCards() {
    const ticket = ++generation.current
    try {
      const rows = await api<Card[]>('cards')
      if (ticket !== generation.current) return
      setCards((old) => {
        const latest = new Map(old.map((c) => [c.id, c]))
        return rows.map((row) => {
          const local = latest.get(row.id)
          return local && local.seq > row.seq ? local : row
        })
      })
      setLoading(false)
    } catch (e) {
      if (ticket === generation.current) error(message(e))
    }
  }
  useEffect(() => {
    void refreshCards()
  }, [])
  const [requested] = useState(() => new URLSearchParams(location.search).get('work') || '')
  const [all, list] = useState(items),
    [page, go] = useState(1),
    [id, pick] = useState(items.some((item) => item.id === requested) ? requested : ''),
    [modal, show] = useState(''),
    [err, error] = useState(
      requested && !items.some((item) => item.id === requested) ? '在此库中找不到指定作品' : '',
    ),
    [busy, setBusy] = useState(false)
  const [d, set] = useState(fresh()),
    [when, plan] = useState<Item>(),
    [now, tick] = useState(local())
  const today = now.slice(0, 10),
    [day, date] = useState(today)
  const [mode, setMode] = useState('detail'),
    [rid, target] = useState('')
  const [reviewReturn, setReviewReturn] = useState<'master' | 'unavailable' | ''>('')
  function route(m: string, r = '', returningTo: typeof reviewReturn = '') {
    setReviewReturn(returningTo)
    setMode(m)
    target(r)
  }
  const guard = useRef<null | (() => Promise<boolean>)>(null)
  const returning = useRef('')
  const [report, setReport] = useState<{ items: Item[]; at: string }>()
  const [selection, choose] = useState<Selection>({
    day: '',
    account: '',
    expanded: [],
  })
  const parent = useRef<ReviewLink | undefined>(undefined)
  const creating = useRef<ReturnType<typeof mutation> | null>(null),
    navId = useRef(0)
  const scheduled = useRef('')
  useLayoutEffect(() => {
    if (modal || !scheduled.current) return
    const target =
      document.getElementById('time-' + scheduled.current) ||
      document.querySelector<HTMLElement>('.week .active')
    scheduled.current = ''
    if (!target) return
    target.focus({ preventScroll: true })
    const row = target.closest('.row') || target
    row.scrollIntoView({ block: 'nearest' })
  }, [modal])
  const position = useRef({ y: 0, article: '' })
  useLayoutEffect(() => {
    if (id || !position.current.article) return
    const { y, article } = position.current
    position.current = { y: 0, article: '' }
    const list = document.querySelector<HTMLElement>(page === 1 ? '.ow-gallery' : '.list')
    if (!list) return
    list.scrollTop = y
    const target =
      document.getElementById(article) || list.querySelector<HTMLElement>('.ow-filters input, .summaryTitle')
    if (!target) return
    target.focus({ preventScroll: true })
    const row = target.getBoundingClientRect(),
      viewport = list.getBoundingClientRect()
    // An edit may have sorted this draft to the top. Preserve the old offset only if focus remains visible.
    if (row.top < viewport.top || row.bottom > viewport.bottom) target.scrollIntoView({ block: 'center' })
  }, [id])
  const current = all.find((a) => a.id === id)
  // Only the current-master link carries the originating publication ID into the editor.
  const reviewSource = mode === 'master' ? current?.records?.find((x) => x.id === rid) : undefined
  const close = () => {
    show('')
    error('')
  }
  const active = all.filter((a) => !a.archived)
  const week = Array.from({ length: 7 }, (_, i) => addDay(day, i - ((new Date(day).getUTCDay() + 6) % 7)))
  const rows = active
    .filter((a) => page === 0 || a.master.plan.startsWith(day))
    .sort((a, b) => (a.master.plan || 'z').localeCompare(b.master.plan || 'z'))
  function remember(i: Item) {
    setCards((xs) =>
      xs.some((x) => x.id === i.id && x.seq > i.seq) ? xs : [card(i), ...xs.filter((x) => x.id !== i.id)],
    )
  }
  function update(i: Item) {
    generation.current++
    remember(i)
    if (loading) void refreshCards()
    list((xs) =>
      xs.some((x) => x.id === i.id && x.seq > i.seq) ? xs : [i, ...xs.filter((x) => x.id !== i.id)],
    )
  }
  function create(plan = '', link?: ReviewLink) {
    parent.current = link
    navId.current++
    creating.current = null
    set(fresh(plan))
    show('新建选题')
  }
  async function navigate(p: number, article = '', m = p === 1 ? 'detail' : 'master', record = '') {
    const nav = ++navId.current
    if (guard.current && !(await guard.current())) return
    if (!current && article)
      position.current = {
        y: document.querySelector(page === 1 ? '.ow-gallery' : '.list')?.scrollTop || 0,
        article: page === 4 ? document.activeElement?.id || article : article,
      }
    const returningFromMaster = reviewSource && article === id && m === 'review' && record === reviewSource.id
    if (
      article === id &&
      current &&
      page === p &&
      mode !== 'detail' &&
      !returningFromMaster &&
      !['detail', 'asset-edit'].includes(m)
    ) {
      route(m, record)
      close()
      return
    }
    try {
      const result = p === 4 && !article ? await api<{ items: Item[]; at: string }>('report') : null
      const gallery = p === 1 && (!article || m === 'detail')
      const next = gallery
        ? article
          ? [await api<Item>('get', { id: article })]
          : []
        : (result?.items ?? (await api<Item[]>('list')))
      if (navId.current !== nav || (guard.current && !(await guard.current())) || navId.current !== nav)
        return
      if (article && !next.some((item) => item.id === article)) {
        error('在此库中找不到指定作品')
        return
      }
      if (gallery && !article) void refreshCards()
      if (gallery && article && cards.find((c) => c.id === article)?.seq !== next[0].seq) remember(next[0])
      if (result) setReport(result)
      const latest = next.find((a) => a.id === article)?.records?.find((x) => x.id === record)
      let returningTo: typeof reviewReturn = ''
      if (returningFromMaster) {
        returningTo =
          latest?.state === '已发布' &&
          latest.account === reviewSource.account &&
          latest.proof &&
          latest.proof.work === reviewSource.proof?.work
            ? 'master'
            : 'unavailable'
      } else if (article && m === 'review' && !latest?.proof) m = 'record'
      list((currentItems) => next.map((i) => currentItems.find((x) => x.id === i.id && x.seq > i.seq) ?? i))
      returning.current = m === 'review' && current?.origin?.item === article ? current.id : ''
      tick(local())
      pick(article)
      route(m, record, returningTo)
      go(p)
      close()
    } catch (e) {
      error(message(e))
    }
  }
  async function run(fn: () => Promise<Item>, open = false) {
    if (busy) return
    setBusy(true)
    try {
      const i = await fn()
      if (modal === '编辑时间') scheduled.current = i.id
      update(i)
      if (open) {
        pick(i.id)
        route('master', i.origin ? 'linked' : '')
      }
      close()
    } catch (e) {
      error(message(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    let t = setInterval(() => tick(local()), 15000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    window.history.replaceState(null, '', id ? './?work=' + id : './')
  }, [id])
  useEffect(() => {
    if (page !== 1 || (id && mode !== 'detail') || modal) return
    let refreshing = false
    const refresh = async () => {
      if (refreshing) return
      refreshing = true
      try {
        await navigate(1, id, 'detail')
      } finally {
        refreshing = false
      }
    }
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [page, id, mode, modal])
  const Screen =
    mode === 'detail'
      ? AssetDetail
      : mode === 'review'
        ? Review
        : mode === 'preview'
          ? Preview
          : mode === 'record' || mode === 'direct'
            ? RecordPage
            : Editor
  const nav = (
    <nav>
      <div className="brand">
        <svg width="28" height="26" viewBox="0 0 28 26">
          <path fill="#096553" d="M0 5L13 0V21L0 26Z M16 5L28 0V21L16 26Z" />
          <path stroke="white" strokeWidth="2" d="M4 11L9 9M20 16 24 14" />
        </svg>
        <span>SocioSync</span>
      </div>
      <button
        className="new outline"
        aria-label="新建选题"
        onClick={async () => {
          if (!guard.current || (await guard.current())) create()
        }}
      >
        <Icon name="plus" />
        <span>新建选题</span>
      </button>
      {[1, 0, 2, 3, 4].map((i) => (
        <button
          aria-label={pages[i]}
          key={i}
          className={(current ? (['review', 'record'].includes(mode) ? 3 : 1) : page) === i ? 'active' : ''}
          onClick={() => navigate(i)}
        >
          <Icon name={['home', 'book', 'calendar', 'records', 'chart'][i]} />
          <span>{pages[i]}</span>
        </button>
      ))}
      <section className="recent">
        <small>最近编辑</small>
        {(page === 1
          ? cards.filter((c) => !c.archived)
          : active.map((a) => ({ id: a.id, title: a.master.title }))
        )
          .slice(0, 5)
          .map((a) => (
            <button key={a.id} className={id === a.id ? 'selected' : ''} onClick={() => navigate(page, a.id)}>
              {a.title || '无标题'}
            </button>
          ))}
      </section>
      <section className="settings">
        <button aria-label="账号设置" onClick={() => show('账号设置')}>
          <Icon name="settings" />
          <span>账号设置</span>
        </button>
        <small>●　保存在个人云端库</small>
      </section>
    </nav>
  )
  return (
    <>
      <a href="#main" className="skip">
        跳到正文
      </a>
      <div className="rail">{nav}</div>
      <main id="main" tabIndex={-1}>
        <div className="ow-page ow-gallery" hidden={page !== 1 || !!current}>
          <Assets
            visible={page === 1 && !current}
            all={cards}
            loading={loading}
            create={() => create()}
            open={(article) => navigate(1, article)}
            refresh={() => navigate(1)}
            error={err}
          />
        </div>
        {current ? (
          <React.Suspense fallback={null}>
            <Screen
              key={current.id + mode + rid}
              {...{
                returnChild: returning.current,
                reviewReturn,
                visit: (id: string, m: string, r = '') => navigate(page, id, m, r),
                refresh: () => navigate(page, id, 'detail'),
                archive: () => run(() => command(current, 'archive')),
                error: err,
                derive: (link: ReviewLink) => create('', link),
                origin: reviewSource ? '作品复盘' : pages[page],
                item: current,
                all,
                update,
                guard,
                mode,
                route,
                rid,
                back: () =>
                  reviewSource
                    ? navigate(page, id, 'review', reviewSource.id)
                    : mode === 'asset-edit'
                      ? navigate(1, id, 'detail')
                      : navigate(page),
              }}
            />
          </React.Suspense>
        ) : page === 4 && report ? (
          <Weekly
            {...report}
            selection={selection}
            choose={choose}
            menu={() => show('导航')}
            home={() => navigate(0)}
            refresh={() => navigate(4)}
            open={(id, r, mode) => navigate(4, id, mode, r)}
            error={err}
          />
        ) : page === 1 ? null : (
          <div className="library">
            <header className="top">
              <button className="phone" aria-label="导航" onClick={() => show('导航')}>
                <Icon name="menu" />
              </button>
              <strong>{pages[page]}</strong>
              <small>上海时间　{display(now)}</small>
              <button className="phone" aria-label="新建选题" onClick={() => create()}>
                <Icon name="plus" />
              </button>
            </header>
            <div className="list">
              <div className="line">
                <h1>{['今天的写作', '全部内容', '内容日历', '发布记录'][page]}</h1>
                <button onClick={() => navigate(page)}>刷新</button>
              </div>
              {page === 2 && (
                <>
                  <div className="line">
                    <button onClick={() => date(addDay(day, -7))}>上一周</button>
                    <button onClick={() => date(today)}>今天</button>
                    <button onClick={() => date(addDay(day, 7))}>下一周</button>
                    <input
                      type="date"
                      aria-label="选择日期"
                      value={day}
                      onChange={(e) => e.target.value && date(e.target.value)}
                    />
                  </div>
                  <div className="week">
                    {week.map((s, i) => (
                      <button key={s} className={s === day ? 'active' : ''} onClick={() => date(s)}>
                        周{'一二三四五六日'[i]}
                        <b>{Number(s.slice(8))}</b>
                        <small>{active.filter((a) => a.master.plan.startsWith(s)).length} 篇</small>
                      </button>
                    ))}
                  </div>
                  <div className="line">
                    <strong>{day} · 议程</strong>
                    <button onClick={() => create(day + 'T09:00')}>当日新建</button>
                  </div>
                </>
              )}
              {err && !modal && <p role="alert">{err}</p>}
              {page === 3 && (
                <ReviewQueue all={all} visit={(id, r) => navigate(3, id, 'review', r)} now={now} />
              )}
              {page === 3 && <RecordList all={all} visit={(id, r) => navigate(3, id, 'record', r)} />}
              {page === 0 && (
                <DisputeList all={all} pendingOnly visit={(id, r) => navigate(page, id, 'record', r)} />
              )}
              {page === 0 &&
                all.flatMap(
                  (i) =>
                    i.records
                      ?.filter((r) => locked(r) || r.uncertain)
                      .map((r) => (
                        <div key={r.id} className="warn">
                          <b>
                            优先核对 · {r.title} · {r.account}
                          </b>
                          <p>{stats(r).join(' / ')}</p>
                          <button onClick={() => navigate(page, i.id, 'record', r.id)}>{nextStep(r)}</button>
                        </div>
                      )) || [],
                )}
              {page === 0 && (
                <ReviewQueue
                  pendingOnly
                  all={active}
                  visit={(id, r) => navigate(0, id, 'review', r)}
                  now={now}
                />
              )}
              {page < 3 && !rows.length && (
                <div className="empty">
                  {!all.length ? (
                    <>
                      <h2>写下第一个想法</h2>
                      <p>想写给谁看？希望读者带走什么？</p>
                      <button className="primary" onClick={() => create(page === 2 ? day + 'T09:00' : '')}>
                        写第一篇
                      </button>
                    </>
                  ) : (
                    <p>暂无待办</p>
                  )}
                </div>
              )}
              {page < 3 &&
                rows.map(({ master: m, ...rest }, idx) => {
                  const a = { master: m, ...rest },
                    group = (p: string) => (!p ? '未安排' : p.slice(0, 10) <= today ? '今日与逾期' : '接下来')
                  return (
                    <React.Fragment key={a.id}>
                      {page === 0 && (!idx || group(rows[idx - 1].master.plan) !== group(m.plan)) && (
                        <h3>{group(m.plan)}</h3>
                      )}
                      <section className="row">
                        <div>
                          <button id={a.id} className="rowtitle" onClick={() => navigate(page, a.id)}>
                            {m.title || '无标题'}
                          </button>
                          <small>
                            {phase(m)} · v{m.v}　{m.tags}
                          </small>
                          {a.post && (
                            <button onClick={() => navigate(page, a.id, 'post')}>
                              订阅号稿 v{a.post.v} · {a.post.approved ? '已确认' : '待检查'}
                            </button>
                          )}
                          {a.records?.map((r) => (
                            <button
                              className="recordLink"
                              key={r.id}
                              onClick={() => navigate(page, a.id, 'record', r.id)}
                            >
                              {r.account} · {stats(r).join(' / ')} · {nextStep(r)}
                            </button>
                          ))}
                        </div>
                        <button
                          onClick={() => {
                            plan(a)
                            set(m)
                            show('编辑时间')
                          }}
                          id={'time-' + a.id}
                          title="编辑时间"
                        >
                          <Icon name="calendar" />
                          {display(m.plan)}
                          {m.plan && m.plan <= now && <span className="late">已过计划时间</span>}
                        </button>
                        <button onClick={() => navigate(page, a.id)}>{m.final ? '查看定稿' : '续写'}</button>
                      </section>
                    </React.Fragment>
                  )
                })}
            </div>
          </div>
        )}
        {err && current && mode !== 'detail' && !modal && (
          <Modal title="无法切换" close={close}>
            <p role="alert">{err}</p>
          </Modal>
        )}
      </main>
      {!!modal && (
        <Modal
          title={modal}
          kind={modal === '新建选题' && parent.current ? 'linkedTopic' : ''}
          close={() => {
            if (!busy) close()
          }}
        >
          {modal === '导航' ? (
            nav
          ) : modal === '账号设置' ? (
            <>
              <p>时区 · 亚洲 / 上海 (UTC+8)</p>
              <WeChatSettings />
              <p>仅当前登录账号可读写。计划只作提醒。</p>
            </>
          ) : modal === '新建选题' ? (
            <>
              {parent.current && (
                <details className="noteSource">
                  <summary>查看来源笔记</summary>
                  <p className="muted">
                    来自《
                    {current?.records?.find((r) => r.id === parent.current?.record)?.title}》 ·{' '}
                    {
                      current?.records
                        ?.find((r) => r.id === parent.current?.record)
                        ?.reviews?.find((n) => n.id === parent.current?.note)?.text
                    }
                  </p>
                </details>
              )}
              <fieldset disabled={!!creating.current} style={{ border: 0, padding: 0, margin: 0 }}>
                <Field
                  id={parent.current ? 'linkedTitle' : undefined}
                  label="选题标题"
                  hint="一句话记下想法"
                  value={d.title}
                  set={(title) => set({ ...d, title })}
                />
                {!parent.current && (
                  <React.Suspense fallback={null}>
                    <Details d={d} patch={(p) => set({ ...d, ...p })} />
                  </React.Suspense>
                )}
              </fieldset>
              <button
                disabled={busy}
                className="primary block"
                onClick={() => {
                  creating.current ??= mutation(undefined, 'save', {
                    draft: d,
                    origin: parent.current,
                  })
                  run(async () => {
                    try {
                      return await creating.current!.run()
                    } catch (e) {
                      if ((e as { definitive?: boolean }).definitive) creating.current = null
                      throw e
                    }
                  }, true)
                }}
              >
                {creating.current ? '核对并重试' : '开始写作'}
              </button>
              {parent.current && (
                <details className="optional">
                  <summary>读者、写作目的与计划等（选填）</summary>
                  <fieldset disabled={!!creating.current}>
                    <React.Suspense fallback={null}>
                      <Details d={d} patch={(p) => set({ ...d, ...p })} />
                    </React.Suspense>
                  </fieldset>
                </details>
              )}
            </>
          ) : (
            when && (
              <>
                <p>
                  {when.master.title} · 原计划 {display(when.master.plan)}
                </p>
                <Field
                  label="新计划 · 上海时间"
                  type="datetime-local"
                  value={d.plan}
                  set={(plan) => set({ ...d, plan })}
                />
                {d.plan &&
                  active
                    .filter((a) => a.id !== when.id && a.master.plan === d.plan)
                    .map((a) => (
                      <p className="warn" key={a.id}>
                        与《{a.master.title}》同一时刻
                      </p>
                    ))}
                <div className="line">
                  <button onClick={() => set({ ...d, plan: '' })}>清除时间</button>
                  <button
                    className="primary"
                    disabled={busy}
                    onClick={() => run(() => command(when, 'plan', { plan: d.plan }))}
                  >
                    保存计划
                  </button>
                </div>
              </>
            )
          )}
          {err && <p role="alert">{err}</p>}
        </Modal>
      )}
    </>
  )
}
const root = createRoot(document.getElementById('root')!)
start()
  .then((props) => root.render(<App {...props} />))
  .catch((e) =>
    root.render(
      <div className="empty">
        <p role="alert">{message(e)}</p>
        <button onClick={() => location.reload()}>重新读取</button>
      </div>,
    ),
  )
