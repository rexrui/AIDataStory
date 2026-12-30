import { protectDraft } from './session.ts'
import React, { useState, useRef, useEffect, useLayoutEffect } from 'react'
import {
  display,
  local,
  live,
  notes,
  completeAt,
  reminder,
  validPoints,
  seriesKey,
  pointKey,
  byDate,
  type Intent,
  type Item,
  type Draft,
  type Evidence,
  type Observation,
} from '../model.ts'
import { Modal, Icon, Picture, Field, api, historyOf, mutation, message, type EditProps } from './common.tsx'
import { ReadDraft } from './preview.tsx'
export const stamp = (at: string) =>
  new Date(Date.parse(at) + 28800000).toISOString().slice(0, 19).replace('T', ' ')
const short = (s: string) => display(s).slice(5).replace('-', '/')
const caption = (o: Observation) => (o.missing ? '暂无' : o.readings + ' ' + o.unit)

export function ReviewQueue({
  all,
  now,
  pendingOnly,
  visit,
}: {
  all: Item[]
  now: string
  pendingOnly?: boolean
  visit: (id: string, r: string) => void
}) {
  const [q, set] = useState('')
  const rows = all
    .flatMap((i) =>
      (i.records || [])
        .filter((r) => r.state === '已发布' && r.proof)
        .map((r) => {
          const next = reminder(r)
          const pending = r.observations.some((o) => live(r, o) && o.status === '待核对')
          const due = next && next <= now
          const late =
            Date.parse(now + '+08:00') >= Date.parse(r.proof!.when + '+08:00') + 48 * 3600000 &&
            !validPoints(r).length
          return {
            id: i.id,
            r,
            priority: due ? 0 : pending ? 1 : late ? 2 : !completeAt(r) ? 3 : 4,
            reason: due
              ? '到期查看 · ' + display(next)
              : pending
                ? '数据待核对'
                : late
                  ? '已满 48 小时 · 待补数据'
                  : next
                    ? '下次查看 · ' + display(next)
                    : completeAt(r)
                      ? '已复盘'
                      : '待复盘',
          }
        }),
    )
    .filter(({ priority, r }) =>
      pendingOnly ? priority < 4 : [r.title, r.alias, r.account, r.proof!.work].join(' ').includes(q.trim()),
    )
    .sort((a, b) => a.priority - b.priority)
  const content = rows.map(({ id, r, reason }) => (
    <button className="reviewLine" id={'review-' + r.id} key={r.id} onClick={() => visit(id, r.id)}>
      <span>
        {r.title}
        <small>
          {r.alias} / {r.account} · {r.proof!.work}
        </small>
      </span>
      <span>
        {reason}
        <small>继续复盘 ›</small>
      </span>
    </button>
  ))
  return pendingOnly ? (
    rows.length ? (
      <section className="reviewTasks">
        <h3>待复盘 · {rows.length}</h3>
        {content}
      </section>
    ) : null
  ) : (
    <details className="reviewTasks">
      <summary>数据回看 · 选择已发布作品</summary>
      <input
        aria-label="查找复盘作品"
        placeholder="标题、作品或账号"
        value={q}
        onChange={(e) => set(e.target.value)}
      />
      {content.length ? content : <p>暂无匹配的已发作品。请先在发布记录核实本人发布依据。</p>}
    </details>
  )
}
function Trend({ points, gaps }: { points: Observation[]; gaps: Observation[] }) {
  const xs = points.slice(0, 8).reverse()
  if (!xs.length) return null
  const max = Math.max(1, ...xs.map((x) => Number(x.readings)))
  const scale = 10 ** Math.floor(Math.log10(max))
  const limit = Math.ceil(max / scale) * scale
  const dots = xs.map((o, i) => ({
    o,
    x: xs.length === 1 ? 355 : 78 + (552 * i) / (xs.length - 1),
    y: 155 - (122 * Number(o.readings)) / limit,
  }))
  return (
    <svg
      className="trend"
      viewBox="0 0 710 202"
      role="img"
      aria-label={'近期有效值，按时间顺序 ' + xs.map(caption).join('、')}
    >
      {[0, 1, 2].map((n) => (
        <g key={n}>
          <text x="40" y={160 - n * 61} textAnchor="end">
            {(limit * n) / 2}
          </text>
          <line
            x1="51"
            x2="697"
            y1={155 - n * 61}
            y2={155 - n * 61}
            stroke="#d5dfd9"
            strokeDasharray={n ? '5 5' : ''}
          />
        </g>
      ))}
      {dots
        .slice(1)
        .map((b, i) =>
          gaps.some((g) => g.asOf > dots[i].o.asOf && g.asOf < b.o.asOf) ? null : (
            <line
              key={i}
              x1={dots[i].x}
              y1={dots[i].y}
              x2={b.x}
              y2={b.y}
              stroke="#096553"
              strokeWidth="2.6"
            />
          ),
        )}
      {dots.map(({ o, x, y }, i) => (
        <g key={o.id}>
          <title>
            {display(o.asOf)} · {caption(o)}
          </title>
          <circle cx={x} cy={y} r="5" fill="white" stroke="#096553" strokeWidth="2.5" />
          {o.readings.length < 7 && (
            <text x={x + 10} y={y - 12} className="amount">
              {o.readings}
            </text>
          )}
          {(dots.length <= 4 || i === 0 || i === dots.length - 1) && (
            <text textAnchor="middle" x={x} y="186">
              {short(o.asOf)}
            </text>
          )}
        </g>
      ))}
    </svg>
  )
}
const defaults = {
  metric: '阅读次数',
  unit: '次',
  scope: '累计',
  from: '',
  missing: '',
  readings: '',
  memo: '',
  source: '订阅号后台',
}
export function Review(props: EditProps) {
  if (props.reviewReturn === 'unavailable')
    return (
      <div className="list">
        <button className="outline" autoFocus onClick={props.back}>
          原作品复盘已不可用 · 返回{props.origin}
        </button>
      </div>
    )
  const r = props.item.records?.find((x) => x.id === props.rid)
  return r?.proof && r.state === '已发布' ? (
    <ReviewBody {...props} r={r} />
  ) : (
    <button onClick={() => props.route('record', props.rid)}>已隔离 · 查看原记录</button>
  )
}
function ReviewBody({
  r,
  origin,
  back,
  item,
  all,
  update,
  route,
  derive,
  visit,
  returnChild,
  reviewReturn,
}: EditProps & { r: Intent }) {
  const [master, setMaster] = useState<Draft>()
  const [snapshot, setDraft] = useState<Draft>(),
    [dialog, show] = useState(''),
    [error, err] = useState(''),
    [busy, setBusy] = useState(false),
    [status, tell] = useState('')
  const [f, set] = useState<Evidence>({}),
    [target, pick] = useState(''),
    [series, filter] = useState(seriesKey(defaults))
  const [from, start] = useState(''),
    [until, end] = useState('')
  const medium = '(min-width:768px) and (max-width:1023px)'
  const [tablet, resize] = useState(matchMedia(medium).matches)
  const [panel, drawer] = useState(!!returnChild || reviewReturn === 'master')
  useEffect(() => {
    const mq = matchMedia(medium)
    const change = () => resize(mq.matches)
    mq.addEventListener('change', change)
    return () => mq.removeEventListener('change', change)
  }, [])
  const [comparison, compare] = useState<Item>()
  const [dirty, changed] = useState(false)
  const [leaving, warn] = useState(false)
  useLayoutEffect(() => {
    if (!dirty || !dialog) return
    const release = protectDraft(() => true)
    const keep = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = true
    }
    window.addEventListener('beforeunload', keep)
    return () => {
      release()
      window.removeEventListener('beforeunload', keep)
    }
  }, [dirty, dialog])
  const pending = useRef<ReturnType<typeof mutation> | null>(null)
  const restore = useRef('')
  useLayoutEffect(() => {
    const child = document.getElementById(
      reviewReturn === 'master' ? 'currentMaster' : 'child-' + returnChild,
    )
    if (child) {
      child.focus({ preventScroll: true })
      child.scrollIntoView({ block: 'center' })
    } else document.querySelector<HTMLElement>('.review .top button')?.focus()
  }, [])
  useEffect(() => {
    if (!error && !leaving) return
    const id = error.includes('非负')
      ? 'readings'
      : error.includes('区间起点')
        ? 'from'
        : error.includes('截至')
          ? 'when'
          : error.includes('下次查看')
            ? 'next'
            : error.includes('指标原名')
              ? !f.metric
                ? 'metric'
                : !f.unit
                  ? 'unit'
                  : 'source'
              : error.includes('笔记')
                ? 'text'
                : error.includes('请选择保留')
                  ? f.id
                    ? 'note'
                    : 'choice'
                  : ''
    const el = leaving
      ? document.querySelector<HTMLElement>('.discard button')
      : document.getElementById('rv-' + id) ||
        document.querySelector<HTMLElement>('.reviewDialog [role=alert]')
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'center' })
  }, [error, leaving])
  // Loading the historical snapshot inserts a button immediately above the return target.
  useLayoutEffect(() => {
    const el = document.getElementById('currentMaster')
    if (master && reviewReturn === 'master' && el && el === document.activeElement)
      el.scrollIntoView({ block: 'nearest' })
  }, [master, reviewReturn])
  const work = r.proof!.work
  const values = r.observations
    .filter((o) => live(r, o))
    .reverse()
    .sort(byDate)
  const options = Array.from(new Set([seriesKey(defaults), ...values.map(seriesKey)]))
  const [metric, unit, scope] = JSON.parse(series) as string[]
  const current = values.filter(
    (o) =>
      seriesKey(o) === series &&
      (!from || o.asOf.slice(0, 10) >= from) &&
      (!until || o.asOf.slice(0, 10) <= until),
  )
  const effective = new Set(validPoints(r))
  const good = current.filter((o) => effective.has(o))
  const latest = good[0]
  const grouped = new Map<string, Observation[]>()
  for (const o of current) {
    const key = pointKey(o)
    if (!grouped.has(key)) grouped.set(key, [])
    grouped.get(key)!.push(o)
  }
  const selected = grouped.get(target) || []
  const candidates = selected.filter((o) => !o.missing)
  const count = current.filter((o) => o.status === '待核对').length
  const activeNotes = notes(r).filter((n) => n.text)
  const next = reminder(r)
  const cover = snapshot?.photos.find((x) => x.id === snapshot.cover)
  useEffect(() => {
    let valid = true
    historyOf(item)
      .then((history) => {
        if (valid) {
          const post = history.find((h) => h.item.post?.v === r.v)?.item.post
          setDraft(post)
          setMaster(history.find((h) => h.item.master.v === post?.from)?.item.master)
        }
      })
      .catch(() => tell('未读取到版本，请在发布记录查看历史。'))
    return () => {
      valid = false
    }
  }, [r.v])
  useLayoutEffect(() => {
    if (!dialog && restore.current) {
      const el = document.getElementById(restore.current)
      restore.current = ''
      if (!el) return
      const history = el.closest<HTMLDetailsElement>('details.rvHistory')
      if (history) history.open = true
      el.focus({ preventScroll: true })
      const row = el.closest('.rvRow')
      if (!row) {
        el.scrollIntoView({ block: 'nearest' })
        return
      }
      // A disclosure and the note panel can both change height as the native dialog closes.
      // Scroll the actual saved row after layout, without taking focus again.
      const position = () => {
        if (document.activeElement !== el) return
        const box = el.getBoundingClientRect()
        const pane = el
          .closest(matchMedia('(min-width:1024px)').matches ? '.reviewData' : '.reviewGrid')!
          .getBoundingClientRect()
        if (box.top < pane.top + 6 || box.bottom > pane.bottom - 6) el.scrollIntoView({ block: 'center' })
      }
      row.scrollIntoView({ block: 'center' })
      const layout = new ResizeObserver(position)
      const frame = requestAnimationFrame(position)
      const controller = new AbortController()
      const stop = () => {
        cancelAnimationFrame(frame)
        layout.disconnect()
        controller.abort()
      }
      for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'focusout']) {
        window.addEventListener(event, stop, { capture: true, passive: true, signal: controller.signal })
      }
      for (const block of el.closest('.reviewGrid')!.querySelectorAll('.reviewData > *, .reflection'))
        layout.observe(block)
      return stop
    }
  }, [dialog])
  function open(name: string, data: Evidence = {}, key = '') {
    compare(undefined)
    changed(false)
    warn(false)
    set(data)
    show(name)
    err('')
    tell('')
    pick(key)
    pending.current = null
  }
  const close = () => {
    if (busy) return
    if (dirty && !leaving) {
      warn(true)
      return
    }
    if (leaving) {
      warn(false)
      return
    }
    show('')
  }
  const patch = (changes: Evidence) => {
    warn(false)
    changed(true)
    set({ ...f, ...changes })
    err('')
  }
  const field = (k: string, label: string, type = 'text', hint = '') => (
    <Field
      id={'rv-' + k}
      label={label}
      value={f[k] || ''}
      set={(s) => patch({ [k]: s })}
      type={type}
      hint={hint}
    />
  )
  function fill(o?: Observation) {
    open('回填数据', { ...defaults, metric, unit, scope, when: o?.asOf || local(), from: o?.from || '' })
  }
  async function save(op: string, extra: Evidence = {}) {
    if (busy) return
    setBusy(true)
    err('')
    try {
      pending.current ??= mutation(item, op, { rid: r.id, fields: { ...f, ...extra, checked: 'yes' } })
      const result = await pending.current.run()
      const latest = result.records!.find((x) => x.id === r.id)!
      update(result)
      tell(latest.history[0].label)
      if (op === 'observe' || op === 'selectValue') {
        const o = latest.observations.find((o) => o.id === latest.history[0].fields.id)
        if (o) {
          filter(seriesKey(o))
          restore.current = 'obs-' + pointKey(o)
          if (o.asOf.slice(0, 10) < from || (until && o.asOf.slice(0, 10) > until)) {
            start('')
            end('')
          }
        }
      } else {
        if (tablet) drawer(true)
        restore.current = f.text ? 'newNote' : 'changeNext'
      }
      pending.current = null
      show('')
    } catch (e) {
      if ((e as { definitive?: boolean }).definitive) pending.current = null
      if (message(e).includes('版本冲突')) {
        try {
          const saved = (await api<Item[]>('list')).find((x) => x.id === item.id)
          compare(saved)
        } catch {
          /* keep the form open if the second read also failed */
        }
      }
      err(message(e))
    } finally {
      setBusy(false)
    }
  }
  const action = (op: string, title: string) => (
    <button className="primary block" disabled={busy || !!comparison} onClick={() => save(op)}>
      {pending.current ? '核对并重试' : title}
    </button>
  )
  const heading = (n: string, title: string) => (
    <h2>
      <i>{n}</i>
      {title}
    </h2>
  )
  const renderNote = (n: (typeof activeNotes)[number], first = false) => (
    <section className="entry" key={n.id}>
      <small>{short(local(n.at))} · 本人记录</small>
      <p>{n.text}</p>
      {n.effective && <small>本人核回 · {stamp(n.effective)}</small>}
      {all
        .filter((x) => x.origin?.note === n.id)
        .map((x) => (
          <button
            className="linked"
            id={'child-' + x.id}
            key={x.id}
            onClick={() => visit(x.id, 'master', 'linked')}
          >
            {x.archived ? '已归档' : '继续写作'} · {x.master.title} ›
          </button>
        ))}
      <button
        className={first ? 'primary block' : 'textAction'}
        onClick={() => derive({ item: item.id, record: r.id, note: n.id })}
      >
        从这条笔记新建选题
      </button>
      {first && <small>只关联出处，新稿内容由你来写。</small>}
    </section>
  )
  const panelContent = (
    <aside className="reflection">
      <div className="rvHead">
        {heading('03', '复盘笔记')}
        <button id="newNote" onClick={() => open('写笔记')}>
          写笔记
        </button>
      </div>
      {activeNotes[0] ? (
        renderNote(activeNotes[0], true)
      ) : (
        <p className="muted">记下一个发现，或下一篇想尝试的事。</p>
      )}
      <div className="nextVisit">
        <div className="rvHead">
          <strong>
            <Icon name="clock" />
            下次查看
          </strong>
          <button id="changeNext" onClick={() => open('下次查看', { next })}>
            {next ? '调整' : '设置'}
          </button>
        </div>
        {next && <b>{display(next)}</b>}
        <small>{next && next <= local() ? '已到查看时间。' : '到时在工作台提醒你回来读这篇文章。'}</small>
      </div>
      {activeNotes.length > 1 && <h3>之前的笔记</h3>}
      {activeNotes.slice(1).map((n) => renderNote(n))}
      {master && (
        <button className="linked" onClick={() => open('来源母稿')}>
          回看来源母稿 v{master.v} ›
        </button>
      )}
      <button className="linked" id="currentMaster" onClick={() => visit(item.id, 'master', r.id)}>
        当前母稿 · {item.master.title} ›
      </button>
      <button className="linked" onClick={() => route('record', r.id)}>
        查看发布记录 ›
      </button>
    </aside>
  )
  return (
    <div className="workspace review">
      <header className="top">
        <button
          onClick={() => (origin === '订阅号周报' ? back() : route('record', r.id))}
          aria-label={origin === '订阅号周报' ? '返回周报' : '返回发布记录'}
        >
          <Icon name="back" />
          <span>{origin === '订阅号周报' ? '周报' : '发布记录'}</span>
        </button>
        <strong>作品复盘</strong>
        {tablet && (
          <button style={{ marginLeft: 'auto' }} onClick={() => drawer(true)}>
            笔记与提醒
          </button>
        )}
        <button className="reviewQuick" onClick={() => open('写笔记')}>
          写笔记
        </button>
        <button className="draftLink" disabled={!snapshot} onClick={() => open('查看订阅号稿')}>
          查看订阅号稿 v{r.v}
        </button>
        <button className="primary" onClick={() => fill()}>
          回填数据
        </button>
      </header>
      <div className="reviewGrid">
        <div className="reviewData">
          <section className="reviewHero">
            {cover && <Picture hash={cover.hash} alt="作品封面" />}
            <div>
              <small>
                {r.alias} / {r.account} · 个人订阅号
              </small>
              <h1>{r.title}</h1>
              <small>
                实发 {display(r.proof!.when)}（上海） · {work} · 本人回填
                {r.proof!.receipt ? '成功记录 ' + r.proof!.receipt : '公开文章链接'}
                {r.backfill ? ' · 实际版本待核对' : ''}
              </small>
            </div>
          </section>
          <p role="status">{status}</p>
          <div className="rvHead">
            {heading('01', metric === '阅读次数' ? '阅读趋势' : '作品表现')}
            <select aria-label="切换指标与口径" value={series} onChange={(e) => filter(e.target.value)}>
              {options.map((s) => {
                const [m, u, k] = JSON.parse(s)
                return (
                  <option value={s} key={s}>
                    {m}（{u}） / {k === '累计' ? '发布至截至时间累计' : '区间'}
                  </option>
                )
              })}
            </select>
          </div>
          {latest ? (
            <div className="bigValue">
              <b>{latest.readings}</b>
              {unit}
              <small>
                {latest.from && display(latest.from) + ' 至 '}截至 {display(latest.asOf)}
              </small>
              <small>最近有效值</small>
            </div>
          ) : (
            <p className="noPoint">暂无{metric === '阅读次数' ? '阅读数据' : metric} · 可先写复盘笔记</p>
          )}
          {scope === '累计' && (
            <Trend
              points={good}
              gaps={current.filter(
                (o) => (o.missing || o.status === '待核对') && !good.some((x) => x.asOf === o.asOf),
              )}
            />
          )}
          {current[0]?.missing && (
            <p className="rvNotice">
              {short(current[0].asOf)} · {current[0].missing}。
              {latest ? '保留上次有效值。' : '暂无有效数据。'}
              <button onClick={() => open('回填详情', {}, pointKey(current[0]))}>查看原因</button>
            </p>
          )}
          {!!count && (
            <p className="rvNotice">
              同刻异值 · 整组待核对，暂不计入有效数据。
              <button
                onClick={() => open('回填详情', {}, pointKey(current.find((o) => o.status === '待核对')!))}
              >
                去核对
              </button>
            </p>
          )}
          <details className="rvHistory" open={matchMedia('(min-width:1024px)').matches || !!count}>
            <summary>
              <i>02</i> 回填记录<small>本人手填 · 上海时间</small>
            </summary>
            <div className="rvTable">
              <div className="rvRow legend">
                <span>统计截至</span>
                <span>{scope}数值</span>
                <span>录入时间</span>
                <span>记录情况</span>
              </div>
              {Array.from(grouped, ([key, group]) => {
                const first = group.find((o) => o.status === '有效' && !o.missing) || group[0]
                const old = group.filter((o) => o.status === '历史')
                const unresolved = group.some((o) => o.status === '待核对')
                return (
                  <div key={key} className="rvRow">
                    <span>
                      {first.from && short(first.from) + ' 至 '}
                      {short(first.asOf)}
                    </span>
                    <b>
                      {unresolved
                        ? group
                            .filter((o) => !o.missing)
                            .map(caption)
                            .join(' / ')
                        : caption(first)}
                    </b>
                    <span>{short(local(first.at))}</span>
                    <span>
                      {unresolved
                        ? '待核对'
                        : first.missing ||
                          (old.length ? '已纠正 · 原 ' + old.map(caption).join('、') : '有效')}
                    </span>
                    <button id={'obs-' + key} onClick={() => open('回填详情', {}, key)}>
                      {unresolved ? '核对' : '详情'}
                    </button>
                  </div>
                )
              })}
              {!grouped.size && <p className="muted">暂无回填记录</p>}
            </div>
            <details>
              <summary>按截至日期筛选{(from || until) && ' · 已筛选'}</summary>
              <div className="line">
                <Field type="date" label="从" value={from} set={start} />
                <Field type="date" label="至" value={until} set={end} />
                <button
                  onClick={() => {
                    start('')
                    end('')
                  }}
                >
                  全部日期
                </button>
              </div>
            </details>
          </details>
          <button className="phone" onClick={() => open('查看订阅号稿')}>
            查看订阅号稿 v{r.v}
          </button>
        </div>
        {tablet
          ? panel && (
              <Modal title="笔记与提醒" kind="reviewDrawer" close={() => drawer(false)}>
                {panelContent}
              </Modal>
            )
          : panelContent}
      </div>
      {dialog && (
        <Modal title={dialog} close={close} kind="reviewDialog">
          <div className="reviewIdentity">
            <strong>{r.title}</strong>
            <p>
              个人订阅号 · {r.alias} / {r.account} · {work} · 本人手填
              <br />
              实发 {display(r.proof!.when)} · 上海时间
            </p>
          </div>
          <div className="reviewFields">
            <fieldset disabled={busy || !!pending.current}>
              {dialog === '来源母稿' && master && <ReadDraft d={master} />}
              {dialog === '查看订阅号稿' && snapshot && (
                <>
                  <p>
                    对应 v{r.v} · {r.backfill ? '实际版本待核对' : '确认时版本'}
                  </p>
                  <ReadDraft d={snapshot} />
                </>
              )}
              {dialog === '回填数据' && (
                <>
                  <div className="rvSwitch">
                    {['有数据', '暂时缺数'].map((s, i) => (
                      <button
                        key={s}
                        aria-pressed={!!i === !!f.missing}
                        onClick={() => patch({ missing: i ? '暂缺' : '', readings: '' })}
                      >
                        {s}
                      </button>
                    ))}
                  </div>
                  <div className="pair">
                    <label>
                      指标原名
                      <input
                        id="rv-metric"
                        list="metricList"
                        value={f.metric}
                        onChange={(e) => patch({ metric: e.target.value })}
                      />
                      <datalist id="metricList">
                        <option value="阅读次数" />
                        <option value="点赞数" />
                        <option value="分享次数" />
                        <option value="收藏数" />
                      </datalist>
                    </label>
                    {field('unit', '单位')}
                  </div>
                  <label>
                    统计口径
                    <select
                      aria-label="统计口径"
                      value={f.scope}
                      onChange={(e) => patch({ scope: e.target.value, from: '' })}
                    >
                      <option value="累计">发布至截至时间累计</option>
                      <option>区间</option>
                    </select>
                  </label>
                  {f.scope === '区间' && field('from', '起点时间 · 上海', 'datetime-local')}
                  {field('when', '截至时间 · 上海', 'datetime-local')}
                  {f.missing ? (
                    <label>
                      缺数原因
                      <select
                        aria-label="缺数原因"
                        value={f.missing}
                        onChange={(e) => patch({ missing: e.target.value })}
                      >
                        {['暂缺', '无权限', '采集失败'].map((s) => (
                          <option key={s}>{s}</option>
                        ))}
                      </select>
                    </label>
                  ) : (
                    field('readings', '数值', 'text', '有数填写，零请填 0')
                  )}
                  <small>按后台原值填写，无需相加。录入时间由服务器记录。</small>
                  {field('source', '数据出处')}
                  {field('memo', '备注（选填）')}
                </>
              )}
              {dialog === '回填详情' && (
                <>
                  <p>
                    {metric}（{unit}） · {scope} · {selected[0]?.from && display(selected[0].from) + ' 至 '}
                    {display(selected[0]?.asOf)}
                  </p>
                  {selected.map((o) => (
                    <section key={o.id}>
                      <b>
                        {caption(o)} · {o.missing || o.status}
                      </b>
                      {o.sources.map((x, i) => (
                        <p key={i}>
                          {x.source} · 录入 {stamp(x.at)}
                          <br />
                          {x.memo}
                        </p>
                      ))}
                      {o.effective && <p>生效时间 · {stamp(o.effective)}</p>}
                    </section>
                  ))}
                  {r.history
                    .filter(
                      (h) =>
                        h.label === '已核清指标 · 保留原值' && selected.some((o) => o.id === h.fields.id),
                    )
                    .map((h, i) => (
                      <p key={i}>
                        核清 {stamp(h.at)} · 选定 {h.fields.readings} {unit} · {h.fields.note}
                      </p>
                    ))}
                  {candidates.length > 1 && (
                    <>
                      <label>
                        选择保留值
                        <select
                          id="rv-choice"
                          aria-label="选择保留值"
                          value={f.id || ''}
                          onChange={(e) => patch({ id: e.target.value })}
                        >
                          <option value="">请核实后选择</option>
                          {candidates
                            .filter((o) => o.status !== '有效')
                            .map((o) => (
                              <option key={o.id} value={o.id}>
                                {caption(o)} · {o.sources[0].source}
                              </option>
                            ))}
                        </select>
                      </label>
                      {field('note', '核对依据')}
                    </>
                  )}
                  <button onClick={() => fill(selected[0])}>补录同刻数值</button>
                </>
              )}
              {dialog === '写笔记' && (
                <label>
                  复盘笔记
                  <textarea
                    id="rv-text"
                    rows={5}
                    maxLength={4000}
                    value={f.text || ''}
                    placeholder="我注意到……"
                    onChange={(e) => patch({ text: e.target.value })}
                  />
                </label>
              )}
              {dialog === '下次查看' && (
                <>
                  {field('next', '下次查看 · 上海', 'datetime-local')}
                  {next && (
                    <button onClick={() => save('review', { clear: 'yes', next: '' })}>取消提醒</button>
                  )}
                </>
              )}
            </fieldset>
            {error && (
              <p role="alert" tabIndex={-1}>
                {error}
              </p>
            )}
            {comparison && (
              <section>
                <b>云端最新记录 · 原输入保留在上方</b>
                {comparison.records
                  ?.filter((x) => x.id === r.id)
                  .map((x) => (
                    <div key={x.id}>
                      <p>
                        {x.state} · {x.account} · {x.proof?.work || '已撤销'} · {x.history[0].label}
                      </p>
                      {x.observations
                        .filter((o) => live(x, o))
                        .map((o) => (
                          <p key={o.id}>
                            {o.metric} · {display(o.asOf)} · {caption(o)} · {o.status}
                          </p>
                        ))}
                      {x.proof?.work === work && x.proof.when === r.proof!.when ? (
                        <button
                          className="outline"
                          onClick={() => {
                            update(comparison)
                            compare(undefined)
                            err('')
                            if (dialog === '回填详情') set({})
                          }}
                        >
                          载入最新记录，重新核对
                        </button>
                      ) : (
                        <p>作品或实发时间已变更，请回发布记录重新核查。</p>
                      )}
                    </div>
                  ))}
              </section>
            )}
          </div>
          {leaving && (
            <div className="discard">
              <p role="alert">
                {pending.current ? '本次保存结果未知，请先核对并重试。' : '还有未保存的输入。'}
              </p>
              <div className="line">
                <button onClick={() => warn(false)}>继续填写</button>
                <button
                  onClick={() => {
                    warn(false)
                    changed(false)
                    show('')
                  }}
                >
                  放弃并关闭
                </button>
              </div>
            </div>
          )}
          {!leaving &&
            (dialog === '回填数据'
              ? action('observe', '保存回填')
              : dialog === '回填详情' && candidates.length > 1
                ? action('selectValue', '确认保留')
                : dialog === '写笔记'
                  ? action('review', '保存笔记')
                  : dialog === '下次查看'
                    ? action('review', '保存提醒')
                    : null)}
        </Modal>
      )}
    </div>
  )
}
