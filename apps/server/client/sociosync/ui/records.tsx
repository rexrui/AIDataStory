import { articleHtml, figureHtml } from '../article-layout.ts'
import React, { useLayoutEffect, useEffect, useState, useRef } from 'react'
import { unzipSync } from 'fflate'
import {
  stats,
  incompatible,
  failureReasons,
  receiptSource,
  recordSources,
  finalOutcomes,
  type BackfillDispute,
  local,
  display,
  nextStep,
  relatedHistory,
  locked,
  plain,
  sequence,
  num,
  type Intent,
  type Reflection,
  type Evidence,
  type Draft,
  type Item,
  type Entry,
} from '../model.ts'
import { api, command, message, Icon, Modal, Field, historyOf, type EditProps } from './common.tsx'
import { ReadDraft, Check, Order } from './preview.tsx'
const stamp = (s: string) => display(local(s))
const labels: Evidence = {
  account: '账号标识',
  title: '作品标题',
  note: '核对说明',
  draftId: '后台草稿标识',
  when: '发生时间 · 上海',
  work: '作品标识',
  matches: '冲突指向',
  link: '公开文章链接',
  receipt: '最终成功记录标识',
  scope: '范围或口径',
  checked: '本人核对',
  attempt: '对应尝试',
  failure: '最终失败回执号',
  terminal: '后台终态',
  operationTime: '原操作时间 · 上海',
  recordNumber: '后台记录号',
  failureSource: '依据来源',
  discrepancy: '矛盾说明',
  conclusion: '核实结论',
  fix: '修正',
  reason: '另发理由',
  method: '取用方式',
  readings: '回填数值',
  metric: '指标',
  unit: '单位',
  from: '区间起点',
  source: '数据出处',
  memo: '备注',
  missing: '缺数原因',
  text: '复盘笔记',
  next: '下次查看',
  result: '执行后状态',
  id: '关联编号',
}
function Values({ values }: { values: Evidence }) {
  return (
    <dl>
      {Object.entries(values)
        .filter(([k, v]) => labels[k] && v)
        .map(([k, v]) => (
          <div key={k}>
            <dt>{labels[k]}</dt>
            <dd>
              {k === 'checked'
                ? '是'
                : ['when', 'operationTime', 'from', 'next'].includes(k)
                  ? display(v)
                  : v}
            </dd>
          </div>
        ))}
    </dl>
  )
}
function Status({ r }: { r: Intent }) {
  return (
    <div className={'states ' + (locked(r) ? 'pending' : '')}>
      {stats(r).map((s, i) => (
        <div key={i}>
          <span>{['后台交接', '实际发布', '效果监控'][i]}</span>
          <strong>{s}</strong>
        </div>
      ))}
    </div>
  )
}
export function DisputeList({
  all,
  visit,
  pendingOnly = false,
}: {
  all: Item[]
  visit: (id: string, r: string) => void
  pendingOnly?: boolean
}) {
  const rows = all.flatMap((i) =>
    (i.disputes || []).filter((d) => !pendingOnly || !d.resolved).map((d) => ({ id: i.id, d })),
  )
  if (!rows.length) return null
  return (
    <section className="disputes">
      <h3>补登冲突 · {rows.filter(({ d }) => !d.resolved).length} 条待核查</h3>
      {rows.map(({ id, d }) => (
        <div key={d.id} className={d.resolved ? 'muted' : 'warn'}>
          <button className="rowtitle" onClick={() => visit(id, d.id)}>
            {d.title} · {d.resolved ? '已核清' : '核查补登冲突'}
          </button>
          <small>
            {d.account} · {d.id}
          </small>
        </div>
      ))}
    </section>
  )
}
function CurrentReferences({ all, ids, visit }: { all: Item[]; ids?: string[]; visit: EditProps['visit'] }) {
  if (!ids?.length) return null
  return (
    <div>
      {all.flatMap((i) =>
        (i.records || [])
          .filter((r) => ids.includes(r.id))
          .map((r) => (
            <button key={r.id} className="linked" onClick={() => visit(i.id, 'record', r.id)}>
              当前状态 · {r.id} 《{r.title}》 · {stats(r)[1]}
              {r.proof && ' · ' + r.proof.work} ›
            </button>
          )),
      )}
    </div>
  )
}
function DisputePage({
  issue,
  item,
  back,
  update,
  route,
  all,
  visit,
}: EditProps & { issue: BackfillDispute }) {
  const [show, setShow] = useState(false),
    [reason, setReason] = useState(''),
    [checked, check] = useState(false),
    [busy, setBusy] = useState(false),
    [err, error] = useState('')
  const original = issue.events.at(-1)!
  const close = () => {
    if (!busy) setShow(false)
  }
  async function submit() {
    if (busy) return
    setBusy(true)
    try {
      update(
        await command(item, 'resolveDispute', {
          rid: issue.id,
          fields: { checked: checked ? 'yes' : 'no', note: reason, conclusion: '撤回本次混填' },
        }),
      )
      setShow(false)
    } catch (e) {
      error(message(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="workspace">
      <header className="top">
        <button onClick={back}>
          <Icon name="back" />
          返回
        </button>
        <strong>补登冲突</strong>
        <small>{issue.id}</small>
      </header>
      <div className="list record dispute">
        <h1>{issue.title}</h1>
        <p>
          个人订阅号 · {issue.account} · 来源稿 v{issue.v}
        </p>
        <small>
          {stamp(original.at)} · {item.id}
        </small>
        {!issue.resolved && (
          <p className="warn" role="alert">
            {original.fields.matches}
          </p>
        )}
        {issue.resolved ? (
          <section>
            <h3>已核清 · 未补登</h3>
            <p>
              {stamp(issue.resolved)} · {issue.events[0].fields.note}
            </p>
            <button className="outline block" onClick={() => route('post')}>
              返回订阅号稿
            </button>
          </section>
        ) : (
          <>
            <p>本次混填已单独保留，未新增发布记录。核清前请勿重复发表或补登。</p>
            <button className="primary block" onClick={() => setShow(true)}>
              查明冲突
            </button>
          </>
        )}
        <details open={!issue.resolved}>
          <summary>原始补登依据</summary>
          <Values values={original.fields} />
          <CurrentReferences all={all} ids={issue.related} visit={visit} />
        </details>
      </div>
      {show && (
        <Modal title="核查补登冲突" close={close}>
          <p>{original.fields.matches}</p>
          <Field label="核对依据与说明" value={reason} set={setReason} />
          <Check value={checked} set={check} label="本人已核清关联记录，撤回本次混填" />
          <p className="muted">仅保留核查结论。原记录保持不变，补登须另行核对独立凭据。</p>
          {err && <p role="alert">{err}</p>}
          <button className="primary block" disabled={!checked || !reason.trim() || busy} onClick={submit}>
            保存核查结论
          </button>
        </Modal>
      )}
    </div>
  )
}
export function RecordList({ all, visit }: { all: Item[]; visit: (id: string, r: string) => void }) {
  const rs = all.flatMap((i) => (i.records || []).map((r) => ({ id: i.id, r })))
  const [q, set] = useState(''),
    [filters, F] = useState(['', '', ''])
  const show = rs.filter(
    ({ r }) =>
      [r.account, r.alias, r.title, r.id, r.proof?.work].join(' ').includes(q) &&
      filters.every((v, i) => !v || stats(r)[i] === v),
  )
  return (
    <>
      <div className="line">
        <input
          aria-label="搜索发布记录"
          placeholder="账号、标题、编号"
          value={q}
          onChange={(e) => set(e.target.value)}
        />
        {['后台交接', '实际发布', '效果监控'].map((name, i) => (
          <select
            aria-label={name}
            key={i}
            value={filters[i]}
            onChange={(e) => F(filters.map((v, n) => (n === i ? e.target.value : v)))}
          >
            <option value="">{name}</option>
            {[...new Set(rs.map((a) => stats(a.r)[i]))].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        ))}
      </div>
      <DisputeList all={all} visit={visit} />
      {!show.length && <p>暂无匹配记录。可在内容库定稿后制作订阅号稿。</p>}
      {show.map(({ id, r }) => (
        <section key={r.id} className="recordRow">
          <div>
            <button className="rowtitle" onClick={() => visit(id, r.id)}>
              {r.title} · v{r.v}
            </button>
            <small>
              {r.alias} / {r.account}　{r.id} · 已执行 {r.attempt} 次
            </small>
            <p>
              {r.history[0].label} · {stamp(r.at)}
            </p>
            <button onClick={() => visit(id, r.id)}>{nextStep(r)}</button>
          </div>
          <Status r={r} />
        </section>
      ))}
    </>
  )
}
function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
function copyHTML(d: Draft, files: Record<string, Uint8Array>) {
  return articleHtml(d, (photo, i, styled) => {
    const name = Object.keys(files).find((key) => key.startsWith(num(i + 1) + '.'))!
    const bytes = files[name]
    let bin = ''
    for (let n = 0; n < bytes.length; n += 8192) bin += String.fromCharCode(...bytes.subarray(n, n + 8192))
    return figureHtml(photo, i, 'data:image/' + name.split('.')[1] + ';base64,' + btoa(bin), undefined, styled)
  })
}
function Materials({
  i,
  r,
  update,
  repair,
}: {
  i: Item
  r: Intent
  update: (i: Item) => void
  repair: (target: string) => void
}) {
  const d = i.post!,
    [notice, N] = useState(''),
    [error, E] = useState(''),
    [busy, B] = useState(false),
    [manual, M] = useState('')
  async function take(method: string, value?: string, index?: number) {
    if (busy) return
    B(true)
    E('')
    N('')
    M('')
    try {
      const blob = await api<Blob>('package', { id: i.id, rid: r.id, base: i.seq })
      if (value !== undefined) {
        try {
          if (method === '复制图文') {
            const html = copyHTML(d, unzipSync(new Uint8Array(await blob.arrayBuffer())))
            await navigator.clipboard.write([
              new ClipboardItem({
                'text/plain': new Blob([value], { type: 'text/plain' }),
                'text/html': new Blob([html], { type: 'text/html' }),
              }),
            ])
          } else await navigator.clipboard.writeText(value)
          N('已复制到剪贴板')
        } catch {
          M(value)
          throw Error('剪贴板不可用，请手选下方文字复制。图片请取用原图。')
        }
      } else if (index) {
        const files = unzipSync(new Uint8Array(await blob.arrayBuffer()))
        const file = Object.keys(files).find((k) => k.startsWith(num(index) + '.'))!
        download(new Blob([new Uint8Array(files[file])]), file)
        N('已请求保存原图，请核对下载')
      } else {
        download(blob, '订阅号-' + r.account.replace(/[^a-z0-9_-]/gi, '_') + '-v' + d.v + '.zip')
        N('已请求下载，请按清单核对文件')
      }
      update(await command(i, 'take', { rid: r.id, fields: { method } }))
    } catch (e) {
      E(message(e))
    } finally {
      B(false)
    }
  }
  return (
    <section>
      <h3>手工交接清单</h3>
      <small>请本人前往订阅号后台粘贴并核对排版。若平台过滤图像，请按图位上传原图。</small>
      <div className="copy">
        {[
          ['复制标题', d.title],
          ['复制作者', d.author],
          ['复制摘要', d.summary],
          ['复制图文', plain(d)],
          ['复制纯文本', [d.title, d.author, d.summary, plain(d)].join('\n\n')],
        ].map(
          ([label, value]) =>
            value && (
              <button key={label} disabled={busy} onClick={() => take(label!, value)}>
                {label}
              </button>
            ),
        )}
      </div>
      <Order d={d} />
      <div className="copy">
        {sequence(d).map((a, i) => (
          <button
            key={a.photo.id}
            disabled={busy}
            onClick={() => take('取图 ' + num(i + 1), undefined, i + 1)}
          >
            原图 {num(i + 1)}
          </button>
        ))}
      </div>
      <p className="muted">原图可能含位置信息。交接包内含正文、编号原图、插图位置及版本清单。</p>
      <button className="outline block" disabled={busy} onClick={() => take('完整交接包')}>
        下载图文交接包 ZIP
      </button>
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
      {error.includes('无法读取') &&
        error.match(/图 \d+/g)?.map((target) => (
          <div key={target}>
            <button className="outline block" onClick={() => repair(target)}>
              回订阅号稿修复{target}
            </button>
            <small>补图后请重新预览、检查并确认新版本，再取用材料。</small>
          </div>
        ))}
      {manual && <textarea rows={5} value={manual} readOnly onFocus={(e) => e.target.select()} />}
    </section>
  )
}
const names: Evidence = {
  handoff: '回填后台草稿',
  uncertain: '草稿保存结果不明',
  absent: '已查明确未保存',
  reserve: '准备去后台发布',
  execute: '已执行，登记操作时间',
  cancel: '确认未执行，取消预留',
  success: '补录发布依据',
  direct: '直接补登已发布文章',
  fail: '登记明确失败',
  correct: '撤销错误关联',
  conflict: '登记依据冲突',
  resolve: '查明冲突',
  hidden: '链接暂时不可用',
  visible: '已核实恢复可见',
  remove: '登记下架',
  observe: '补记历史阅读次数',
  relink: '核对隔离数据归属',
  repeat: '另建发布意图',
}
// Reviews are prepended, never reordered. Number the original timeline, not just its remaining isolated rows.
function ReflectionTarget({ entry, number }: { entry: Reflection; number: number }) {
  const { text, next, at, id } = entry
  const kind = text ? '复盘笔记' : next ? '查看提醒' : '取消提醒'
  const chars = Array.from(text)
  const long = chars.length > 88
  return (
    <div className="isolationTarget">
      <strong>
        {kind} · 第 {number} 条
      </strong>
      <small>记录于 {stamp(at)} · 上海</small>
      {text && <p>{long ? chars.slice(0, 48).join('') + '…' + chars.slice(-20).join('') : text}</p>}
      {next !== undefined && <b>{next ? '提醒 ' + display(next) : '取消下次查看提醒'}</b>}
      <details>
        <summary>{long ? '核对全文与编号' : '查看原记录编号'}</summary>
        <code>{id}</code>
        {long && (
          <p tabIndex={0} aria-label="笔记全文" role="region">
            {text}
          </p>
        )}
      </details>
    </div>
  )
}
export function RecordPage(props: EditProps) {
  const issue = props.item.disputes?.find((d) => d.id === props.rid)
  return issue ? <DisputePage {...props} issue={issue} /> : <PublicationPage {...props} />
}
function PublicationPage({ all, item, update, rid, mode, route, back, visit }: EditProps) {
  const p = item.post!,
    r = item.records?.find((x) => x.id === rid),
    direct = mode === 'direct'
  const [op, O] = useState(direct ? 'direct' : ''),
    [f, F] = useState<Evidence>({ account: p.account || '', title: p.title, branch: 'link' }),
    [err, E] = useState(''),
    [busy, B] = useState(false)
  const [history, H] = useState<Entry[]>([]),
    [snapshot, S] = useState<Draft>(),
    [open, A] = useState(false)
  const reviews = r?.reviews ?? []
  const selected = op === 'relink' ? reviews.find((n) => n.id === f.id && n.isolated) : undefined
  const [notice, tell] = useState('')
  const [stale, markStale] = useState(false)
  const success = op === 'success' || op === 'direct'
  const [invalid, setInvalid] = useState('')
  const errorField = success && err ? invalid : ''
  const restore = useRef('')
  const errorRef = useRef<HTMLParagraphElement>(null)
  useLayoutEffect(() => {
    if (op || !restore.current) return
    const el =
      document.getElementById(restore.current) ??
      document.getElementById('isolatedHeading') ??
      document.getElementById('recordBack')
    restore.current = ''
    el?.focus({ preventScroll: true })
    el?.scrollIntoView({ block: 'center' })
  }, [op])
  useLayoutEffect(() => {
    if (busy || !err || !(op === 'relink' || success)) return
    const alert = errorRef.current
    const group = alert?.closest('.proofField')
    const target = group?.querySelector('input') ?? alert
    target?.focus({ preventScroll: true })
    ;(group ?? alert)?.scrollIntoView({ block: 'center' })
  }, [op, success, busy, err, errorField])
  async function reloadRecord() {
    if (busy) return
    B(true)
    try {
      const latest = (await api<Item[]>('list')).find((x) => x.id === item.id)
      if (!latest) throw Error('原稿不可用，请返回列表重新核对')
      restore.current = 'relink-' + f.id
      update(latest)
      tell('已载入最新记录，请重新核对。')
      choose('')
    } catch (e) {
      E(message(e))
    } finally {
      B(false)
    }
  }
  const running = useRef(false)
  const same = p.v === r?.v && !!p.approved
  const edit = () => route('post')
  const readHistory = async () => {
    try {
      const h = await historyOf(item)
      H(h)
      A(true)
    } catch (e) {
      E(message(e))
    }
  }
  function choose(op: string, extra: Evidence = {}) {
    markStale(false)
    setInvalid('')
    O(op)
    E('')
    F({
      account: r?.account || '',
      title: r?.title || '',
      ...(op === 'fail' ? {} : { branch: 'link' }),
      ...extra,
    })
  }
  const close = () => {
    if (!busy) {
      if (op === 'relink') restore.current = 'relink-' + f.id
      if (direct) route('post', 'direct-cancel')
      else choose('')
    }
  }
  const val = (k: string) => (s: string) => {
    if (success && running.current) return
    if (k !== 'checked' && !stale) E('')
    F({
      ...f,
      ...((op === 'fail' || op === 'direct' || op === 'success' || op === 'relink') && k !== 'checked'
        ? { checked: '' }
        : {}),
      [k]: s,
    })
  }
  function field(k: string, label: string, type = 'text', hint = '') {
    if (success) {
      const issue = errorField === k
      return (
        <div className="proofField">
          <Field
            label={label}
            type={type}
            hint={hint}
            value={f[k] || ''}
            set={val(k)}
            readOnly={busy}
            errorId={issue ? 'proofError' : undefined}
          />
          {issue && (
            <p id="proofError" ref={errorRef} role="alert">
              ！{err}
            </p>
          )}
        </div>
      )
    }
    return <Field label={label} type={type} hint={hint} value={f[k] || ''} set={val(k)} />
  }
  const act = (k: string, primary = false, extra: Evidence = {}) => (
    <button
      id={k === 'relink' ? 'relink-' + extra.id : undefined}
      aria-describedby={k === 'relink' ? 'target-' + extra.id : undefined}
      className={(primary ? 'primary' : 'outline') + ' block'}
      onClick={() => choose(k, extra)}
    >
      {names[k]}
    </button>
  )
  const hasConflict =
    op === 'fail' && !!(f.discrepancy?.trim() || (f.note && !failureReasons.includes(f.note)))
  function choices(key: string, label: string, options: string[]) {
    return (
      <label>
        {label}
        <select
          aria-label={label}
          value={f[key] || ''}
          onChange={(e) => {
            E('')
            const next = { ...f, [key]: e.target.value, checked: '' }
            if (key === 'failureSource') {
              delete next.failure
              delete next.terminal
              delete next.operationTime
              delete next.recordNumber
            }
            F(next)
          }}
        >
          <option value="">请选择</option>
          {options.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
    )
  }
  async function save() {
    if (running.current || stale) return
    running.current = true
    B(true)
    E('')
    try {
      const fields = { ...f }
      if (fields.branch === 'link') delete fields.receipt
      else delete fields.link
      const next = await command(item, op, { rid: r?.id, fields })
      if (op === 'relink') {
        const choices = Array.from(
          document.querySelectorAll<HTMLButtonElement>('.record button[id^="relink-"]'),
        )
        const index = choices.findIndex((el) => el.id === 'relink-' + fields.id)
        restore.current = choices[index + 1]?.id ?? 'isolatedHeading'
        tell('本条已核回。')
      }
      update(next)
      if (op === 'direct')
        route(
          'record',
          next.disputes?.find((d) => !d.resolved && d.account === p.account)?.id || next.records![0].id,
        )
      else if (op === 'repeat') edit()
      else choose('')
    } catch (e) {
      if (success) {
        const name = e instanceof Error && 'field' in e && typeof e.field === 'string' ? e.field : ''
        const fields = [
          'account',
          'title',
          'when',
          'work',
          ...(f.branch === 'link' ? ['link'] : ['receipt', 'note']),
        ]
        setInvalid(fields.includes(name) ? name : '')
      }
      if (op === 'relink' && message(e).includes('版本冲突')) {
        markStale(true)
        E('记录已有更新，本次未核回。请加载最新记录并重新选择。')
      } else E(message(e))
    } finally {
      B(false)
      running.current = false
    }
  }
  const form = op && (
    <Modal
      title={names[op]}
      close={close}
      kind={success ? 'proofDialog' : op === 'relink' ? 'relinkDialog' : ''}
    >
      {selected && <ReflectionTarget entry={selected} number={reviews.length - reviews.indexOf(selected)} />}
      <strong>
        个人微信订阅号 · {r?.alias || p.alias} / {r?.account || p.account}
      </strong>
      <p>
        {r?.title || p.title} · {direct ? '实际版本待核对' : 'v' + r?.v}
      </p>
      {direct && <p className="warn">交接未记录。只登记已核实的实际作品，不补造事前确认和提交尝试。</p>}
      {op === 'reserve' && (
        <>
          <p>本次动作 · 本人去后台发表。此处仅保存预留，仍未提交。请在后台亲自确认实际操作。</p>
          {field('scope', '本次可见范围', 'text', '例如公开')}
        </>
      )}
      {op === 'execute' && (
        <>
          {field('when', '实际操作时间 · 上海', 'datetime-local')}
          <label>
            目前结果　
            <select value={f.result || '结果未知'} onChange={(e) => val('result')(e.target.value)}>
              {['结果未知', '仅受理', '审核中', '超时'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <small>仅登记本人已执行，不判定成功。</small>
        </>
      )}
      {(success || op === 'handoff' || op === 'fail') && (
        <>
          {field('account', '实际账号标识')}
          {field('title', '实际作品标题')}
        </>
      )}
      {op === 'handoff' && (
        <>
          {field('draftId', '后台草稿标识')}
          <small>无标识时请填写保存时间和核对说明。后台如有改动，请先回写再确认。</small>
          {field('when', '草稿保存时间 · 上海', 'datetime-local')}
          {field('note', '核对说明')}
        </>
      )}
      {success && (
        <>
          {field('work', '实际作品标识', 'text', '可填后台文章 ID 或公开链接中的作品标识')}
          {field('when', '实际发布时间 · 上海', 'datetime-local')}
          <label>
            成功依据　
            <select
              value={f.branch}
              disabled={busy}
              onChange={(e) => {
                E('')
                F({ ...f, branch: e.target.value, link: '', receipt: '', note: '', checked: '' })
              }}
            >
              <option value="link">已核对的公开文章链接</option>
              <option value="receipt">后台最终成功记录</option>
            </select>
          </label>
          {f.branch === 'link' ? (
            field('link', '公开文章链接', 'text', 'https://mp.weixin.qq.com/s/…')
          ) : (
            <>
              {field('receipt', '最终成功记录标识')}
              {field('note', '核对说明')}
            </>
          )}
          <small>本人回填，不访问链接。计划、草稿、受理编号和审核中均不足以证明成功。</small>
        </>
      )}
      {op === 'fail' && (
        <>
          <p>
            尝试 {r?.attempt} · {r?.executed && display(r.executed)}。查无结果、超时或失权均不能判失败。
          </p>
          {field('attempt', '对应尝试编号')}
          {choices('failureSource', '依据来源', [receiptSource, ...recordSources])}
          {f.failureSource === receiptSource ? (
            <>
              {field('failure', '最终失败回执号')}
              <small>照录本次失败编号。没有独立回执时，请核对具体后台记录。</small>
            </>
          ) : (
            f.failureSource && (
              <>
                {field('operationTime', '后台记录中的操作时间 · 上海', 'datetime-local')}
                {field('recordNumber', '后台记录号（如有）')}
                {choices('terminal', '后台终态', finalOutcomes)}
                <small>请按同账号、同作品的原记录填写。没有明确结论请保留待核实。</small>
              </>
            )
          )}
          {field('when', '确认失败时间 · 上海', 'datetime-local')}
          {choices('note', '失败原因', [...failureReasons, '原因未明或依据冲突'])}
          {field('discrepancy', '其他矛盾依据（如有）', 'text', '例如后台另显示已成功')}
          {hasConflict && <p className="warn">将保留矛盾及原操作，继续待核实。查明后请另行补证。</p>}
        </>
      )}
      {op === 'remove' && field('when', '下架时间 · 上海', 'datetime-local')}
      {(op === 'observe' || op === 'relink') && r?.proof && (
        <p>
          当前作品 {r.proof.work}
          <br />
          实发 {display(r.proof.when)} · 上海时间
        </p>
      )}
      {op === 'relink' && r?.proof && (
        <small>发布依据 · {r.proof.receipt ? '成功记录 ' + r.proof.receipt : r.proof.link}</small>
      )}
      {op === 'relink' &&
        r?.observations
          .filter((o) => o.id === f.id)
          .map((o) => (
            <p key={o.id}>
              {o.metric} · {o.missing || o.readings + o.unit} · {o.from && display(o.from) + ' 至 '}
              {display(o.asOf)} 截至
            </p>
          ))}
      {op === 'observe' && (
        <>
          {field('readings', '阅读次数 · 本人手填')}
          {field('when', '后台累计截至时间 · 上海', 'datetime-local')}
          {field('memo', '备注（选填）')}
        </>
      )}
      {op === 'repeat' && (
        <>
          <p className="warn">
            已有作品 {r?.proof?.work} · {display(r?.proof?.when || '')}
            ，另发可能造成重复。将生成待重新核对的新修订，原记录不变。
          </p>
          {field('reason', '另发理由')}
        </>
      )}
      {['absent', 'cancel', 'correct', 'conflict', 'resolve', 'remove', 'relink'].includes(op) &&
        field('note', op === 'remove' ? '下架原因' : op === 'correct' ? '纠错原因' : '核对依据与说明')}
      {op === 'correct' && <p className="warn">原依据留存，历史数据隔离，退回待核实并继续拦截重发。</p>}
      <Check
        value={f.checked === 'yes'}
        set={(v) => val('checked')(v ? 'yes' : '')}
        label={
          success
            ? '本人已核对实际账号、作品、发布时间与最终成功依据'
            : op === 'handoff'
              ? '已核对账号、稿件与版本，并在后台保存草稿'
              : op === 'execute'
                ? '本人已在后台逐次确认并执行本次发表'
                : op === 'reserve'
                  ? '本人已核对目标、范围与后台最终预览，准备去后台操作'
                  : op === 'cancel'
                    ? '本人已查明本次确未执行'
                    : op === 'fail'
                      ? hasConflict
                        ? '本人确认保留矛盾，继续核查'
                        : '本人已核对本次最终失败或未发出依据，无冲突'
                      : op === 'repeat'
                        ? '本人已核对原记录，确认另发风险'
                        : '本人已核对上述记录与依据'
        }
      />
      {err && !errorField && (
        <p ref={errorRef} role="alert" tabIndex={-1}>
          ！{err}
        </p>
      )}
      {stale && (
        <button className="outline block" disabled={busy} onClick={reloadRecord}>
          载入最新记录，重新核对
        </button>
      )}
      <div className="line">
        <button onClick={close}>返回检查</button>
        <button
          className="primary"
          disabled={(!success && busy) || stale || f.checked !== 'yes'}
          aria-disabled={(success && busy) || undefined}
          onClick={save}
        >
          {success && busy
            ? '核对中…'
            : hasConflict
              ? '保存矛盾，保持待核实'
              : success
                ? '依据核实，登记已发布'
                : op === 'handoff'
                  ? '保存交接记录'
                  : op === 'reserve'
                    ? '保存预留'
                    : op === 'execute'
                      ? '登记已执行'
                      : '确认登记'}
        </button>
      </div>
    </Modal>
  )
  if (direct) return <div className="workspace">{form}</div>
  if (!r)
    return (
      <button id="recordBack" onClick={back}>
        返回发布记录
      </button>
    )
  return (
    <div className="workspace">
      <header className="top">
        <button id="recordBack" onClick={back}>
          <Icon name="back" />
          返回
        </button>
        <strong>{r.reserved ? '核对上次操作' : '发布记录'}</strong>
        <small>{r.id}</small>
      </header>
      <div className="list record">
        <div className="line meta">
          <strong>{nextStep(r)}</strong>
          <button onClick={readHistory}>查看历史</button>
        </div>
        <h1>{r.title}</h1>
        <p>
          {r.alias} / {r.account} · 个人订阅号 · v{r.v}
        </p>
        <Status r={r} />
        <p className="muted">
          {r.history[0].label} · {stamp(r.at)}
          <br />
          {r.backfill ? '直接补登 · 实际版本待核对' : '计划 ' + display(r.plan)}
        </p>
        {r.first && (
          <small>
            首次登记提交 {stamp(r.first)} · 第 {r.attempt} 次尝试 · 实际操作 {display(r.executed || '')}
          </small>
        )}
        {r.reserved ? (
          <>
            <h2>上次在后台执行发布了吗？</h2>
            <p>
              {stamp(r.reserved)} 准备发表 · {r.scope}。请先核对官方后台。
            </p>
            <p className="warn">不确定时请保留当前记录。再次操作可能重复发布。</p>
            {act('execute', true, { result: '结果未知' })}
            <button className="outline block" onClick={back}>
              不确定，保留预留
            </button>
            {act('cancel')}
          </>
        ) : r.state === '待核实' ? (
          <>
            <p className="warn" role={r.conflict ? 'alert' : undefined}>
              {r.backfill ? '请核对补登依据。' : '先在后台核实原操作。'}请勿重复发布。{r.conflict}
            </p>
            {r.conflict ? (
              <>
                <CurrentReferences all={all} ids={r.history[0].related} visit={visit} />
                {act('resolve', true)}
              </>
            ) : (
              <>
                {act('success', true)}
                {act('conflict')}
                {!r.backfill && act('fail')}
              </>
            )}
          </>
        ) : r.state === '已发布' ? (
          <>
            <section>
              <h3>已发布 · 本人回填</h3>
              <small>
                实际发布 {display(r.proof!.when)} · 确认登记 {stamp(r.success!)} · 未核验送达或群发
              </small>
              <Values values={r.proof!} />
            </section>
            <button className="primary block" onClick={() => route('review', r.id)}>
              作品复盘
            </button>
            {(r.observations.some((o) => o.isolated) || reviews.some((n) => n.isolated) || notice) && (
              <h3 id="isolatedHeading" tabIndex={-1}>
                数据、笔记与提醒 <small role="status">{notice}</small>
              </h3>
            )}
            {r.observations
              .filter((o) => o.isolated || o.status !== '历史')
              .map((o) => (
                <section key={o.id}>
                  <div id={'target-' + o.id}>
                    {o.work} · {o.metric === '阅读次数' ? '阅读' : o.metric} {o.missing || o.readings}{' '}
                    {o.missing ? '' : o.unit} · {o.scope} · {o.from && display(o.from) + ' 起 · '}截至{' '}
                    {display(o.asOf)} · 本人手填
                  </div>
                  {o.status === '待核对' && !o.isolated && (
                    <button onClick={() => route('review', r.id)}>待核对 · 去选择</button>
                  )}
                  {o.isolated && (
                    <p>
                      隔离中 · 当前个人订阅号 {r.alias} / {r.account} · {r.proof!.work} · 实发{' '}
                      {display(r.proof!.when)}
                      <br />
                      {incompatible(r, o)
                        ? '继续隔离 · ' + incompatible(r, o)
                        : act('relink', false, { id: o.id })}
                    </p>
                  )}
                </section>
              ))}
            {reviews.map(
              (n, index) =>
                n.isolated && (
                  <section key={n.id}>
                    <div id={'target-' + n.id}>
                      <small>已隔离 · {n.work}</small>
                      <ReflectionTarget entry={n} number={reviews.length - index} />
                    </div>
                    {n.work === r.proof!.work && local(n.at) >= r.proof!.when
                      ? act('relink', false, { id: n.id })
                      : '继续隔离 · ' + (n.work !== r.proof!.work ? '作品不同' : '记录早于实发')}
                  </section>
                ),
            )}
            {act('observe')}
            {r.visibility !== '已下架' && (
              <>
                {act(r.visibility === '可见性待核实' ? 'visible' : 'hidden')}
                {act('remove')}
              </>
            )}
            {act('correct')}
            {p.account === r.account && act('repeat')}
          </>
        ) : r.state === '明确失败' ? (
          <>
            <h3>修正后重新确认</h3>
            <Values values={r.history.find((e) => e.label.includes('最终失败'))!.fields} />
            <button className="primary block" onClick={edit}>
              修改订阅号稿
            </button>
          </>
        ) : r.uncertain ? (
          <>
            <p className="warn">先查后台同名草稿。核对后再决定是否重做。</p>
            {act('handoff', true)}
            {act('absent')}
          </>
        ) : same ? (
          <>
            <Materials i={item} r={r} update={update} repair={(target) => route('post', target)} />
            {r.hand !== '已交接' && (
              <>
                {act('handoff', true)}
                {act('uncertain')}
              </>
            )}
            <button className="block" onClick={edit}>
              后台有修改？回写并重新确认
            </button>
            {act('reserve', r.hand === '已交接')}
          </>
        ) : (
          <p className="warn">交付信息有变动，请回订阅号稿重新核对。</p>
        )}
        {r.observations
          .filter((o) => o.isolated && r.state !== '已发布')
          .map((o) => (
            <p key={o.id}>
              已隔离 · {o.work} · {o.metric} {o.missing || o.readings} · {display(o.asOf)}
            </p>
          ))}
        {!op && err && <p role="alert">{err}</p>}
        <button onClick={edit} className="block">
          查看订阅号稿 v{p.v}
        </button>
      </div>
      {form}
      {open && (
        <Modal title="操作历史 · 本人记录" close={() => A(false)}>
          {relatedHistory(all, r.id).map(({ source, record, account, title, event }, idx) => (
            <section key={record + idx}>
              <strong>关联核实 · {event.label}</strong>
              <p>
                《{title}》 · {account} · {record} · {stamp(event.at)}
              </p>
              <small>
                来源稿 {source} · v{event.v}
              </small>
              <Values values={event.fields} />
            </section>
          ))}
          {r.history.map((e, idx) => (
            <section key={idx}>
              <strong>
                {e.label} · v{e.v}
              </strong>
              <p>
                {stamp(e.at)} · 已执行 {e.attempt} 次
              </p>
              <small>
                {e.states} · {e.next}
              </small>
              {/* Older clients copied a retry fix into the separate publication reason. */}
              <Values
                values={
                  e.label === '同意取用材料' && e.attempt > 0 && e.fields.fix
                    ? { ...e.fields, reason: '' }
                    : e.fields
                }
              />
              <CurrentReferences all={all} ids={e.related} visit={visit} />
              {!r.backfill && (
                <button onClick={() => S(history.find((h) => h.item.post?.v === e.v)?.item.post)}>
                  查看当时版本
                </button>
              )}
            </section>
          ))}
        </Modal>
      )}
      {snapshot && (
        <Modal title={'订阅号稿 v' + snapshot.v} close={() => S(undefined)}>
          <p>
            {snapshot.alias} / {snapshot.account} · {display(snapshot.plan)} · {snapshot.summary}
          </p>
          <Order d={snapshot} />
          <ReadDraft d={snapshot} />
        </Modal>
      )}
    </div>
  )
}
