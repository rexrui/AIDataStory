import { recordReview, reviewActions } from './review.js'
import { randomUUID } from 'node:crypto'
import { strToU8, zipSync } from 'fflate'
import {
  checks,
  receiptSource,
  recordSources,
  finalOutcomes,
  failureReasons,
  locked,
  stats,
  nextStep,
  local,
  words,
  plain,
  sequence,
  num,
  type Intent,
  type Draft,
  type Item,
  type Action,
  type Evidence,
} from './model.js'
import { ensure, digest, format, validTime, type Library } from './store.js'
const failedEvent = '本人核对最终失败'
const successEvent = '本人核实已发布'
const backfillEvent = '本人直接补登 · 实际版本待核对'
// Read only confirmed outcomes. A rejected input or linked conflict is never itself a final fact.
// History retains previous attempts and corrected attribution even after proof is replaced.
function terminalMatches(records: Intent[], id: string | undefined) {
  if (!id) return []
  const key = id.toUpperCase()
  return records.flatMap((r) =>
    r.history.flatMap((e) => {
      const failed = e.label === failedEvent
      if (!failed && e.label !== successEvent && e.label !== backfillEvent) return []
      const f = e.fields
      const value = failed ? f.recordNumber || f.failure : f.receipt
      if (!value || value.toUpperCase() !== key) return []
      const source = failed ? f.failureSource || receiptSource : '成功记录标识'
      const outcome = failed
        ? f.terminal || '明确失败'
        : r.proof?.receipt === value
          ? '已发布'
          : '历史成功依据，当前关联已撤销'
      const attempt = e.attempt ? '尝试 ' + e.attempt : '直接补登'
      const detail =
        (value !== id ? '编号仅大小写不同，' : '') +
        source +
        ' ' +
        value +
        '（' +
        outcome +
        '）指向 ' +
        r.id +
        ' 《' +
        (f.title || r.title) +
        '》 · v' +
        e.v +
        ' · ' +
        attempt
      return [{ id: r.id, failed, detail, caseOnly: value !== id }]
    }),
  )
}
const handoffEvent = '本人回填后台草稿'
const signature = (p: Draft) =>
  digest(
    words(p).normalize('NFKC').replace(/\s/g, '') +
      '|' +
      sequence(p)
        .map((a) => a.photo.hash)
        .sort()
        .join('|'),
  )
export function missing(lib: Library, p: Draft) {
  const order = sequence(p)
  const cover = p.photos.find((photo) => photo.id === p.cover)
  return [
    ...order.flatMap(({ photo }, i) => lib.read(photo.hash) ? [] : ['图 ' + num(i + 1) + ' 无法读取 · 重新选择']),
    ...(cover && !order.some(({ photo }) => photo.id === cover.id) && !lib.read(cover.hash) ? ['封面无法读取 · 重新选择'] : []),
  ]
}
function verify(lib: Library, p: Draft) {
  const problems = [...checks(p), ...missing(lib, p)]
  ensure(!problems.length, problems.join('、'))
}
function revise(i: Item, d: Draft, at: string) {
  const p = i.post
  for (const k of ['alias', 'account', 'summary', 'author', 'cover', 'crop', 'spacing'] as const)
    ensure(typeof d[k] === 'string')
  d.account = d.account!.normalize('NFKC').trim()
  d.alias = d.alias!.trim()
  ensure(!/[\s\u0000-\u001f]/u.test(d.account), '账号标识不能包含空格或控制字符')
  i.post = { ...d, v: (p?.v || 0) + 1, approved: '', final: false, at }
}
export function reschedule(i: Item, at: string) {
  if (i.post && i.post.plan !== i.master.plan) revise(i, { ...i.post, plan: i.master.plan }, at)
}
export function publicLink(raw: string) {
  const invalid = '请填写 mp.weixin.qq.com 的公开文章 HTTPS 链接，不能用后台或预览地址。'
  ensure(/^https:\/\/mp\.weixin\.qq\.com\/s(?:\/|\?)/i.test(raw) && !/[\\\s]/.test(raw), invalid, 'link')
  const u = new URL(raw)
  const q = u.searchParams
  ensure(
    !Array.from(q.keys()).some((k) =>
      /preview|draft|token|cookie|pass_ticket|auth|session|key|temp|frommsgid|appmsg_token|^time$|^isappinstalled$|^sceneid$/i.test(
        k,
      ),
    ),
    invalid,
    'link',
  )
  if (u.pathname === '/s') {
    ensure(
      ['__biz', 'mid', 'idx', 'sn'].every((k) => q.getAll(k).length === 1 && q.get(k)?.trim()),
      invalid,
      'link',
    )
    return '/s?' + ['__biz', 'mid', 'idx'].map((k) => k + '=' + encodeURIComponent(q.get(k)!)).join('&')
  }
  ensure(
    /^\/s\/[\w-]{6,}\/?$/.test(u.pathname) && !/\/s\/(?:preview|draft|temp)/i.test(u.pathname),
    invalid,
    'link',
  )
  return u.pathname.replace(/\/$/, '')
}
function time(s: string, earliest = '', label = '实际时间') {
  ensure(validTime(s), '请填写' + label + '。', 'when')
  ensure(s <= local(), label + '不能在未来。', 'when')
  ensure(s >= earliest, label + '不能早于对应操作时间。', 'when')
}
function note(s: string, msg: string) {
  ensure(s?.trim(), msg)
}
// Do not parse a narrative into a publication outcome. An unnumbered entry
// is located by source, account, title, original operation time and attempt.
function checkFailure(f: Evidence, r: Intent) {
  const shared = ['account', 'title', 'attempt', 'when', 'checked', 'note', 'failureSource']
  if (f.failureSource === receiptSource) {
    ensure(
      /^(?:F|FAIL|FAILURE|REJECT|REJECTED)[-_:][0-9]+$/i.test(f.failure),
      '请填写独立的本次最终失败回执号。没有可核对的回执时请保持待核实。若依据矛盾，可返回检查并选择「登记依据冲突」保留原文。',
    )
    shared.push('failure')
  } else {
    ensure(recordSources.includes(f.failureSource), '请选择本次依据来源，无法核对时保持待核实。')
    ensure(f.operationTime === r.executed, '后台记录操作时间与本次尝试不符，请保持待核实。')
    ensure(finalOutcomes.includes(f.terminal), '尚无明确终态，请保持待核实。')
    if (f.recordNumber && !/^[a-z0-9._-]*[0-9]$/i.test(f.recordNumber)) return false
    shared.push('terminal', 'operationTime', 'recordNumber')
  }
  // Do not discard contradictory details, even when accompanied by a valid receipt.
  return (
    failureReasons.includes(f.note) &&
    !Object.entries(f).some(([key, value]) => value && !shared.includes(key))
  )
}
export function deliver(lib: Library, i: Item, c: Action, at: string, validate: (d: Draft) => void) {
  const records = (i.records ??= [])
  const p = i.post
  const f: Evidence = {}
  for (const [k, v] of Object.entries(c.fields || {})) {
    ensure(typeof v === 'string' && /^[a-zA-Z]+$/.test(k) && v.length < 5000)
    f[k] = v.trim()
  }
  const op = c.op
  if (op === 'derive') {
    ensure(!p, '已有独立订阅号稿')
    const m = c.v ? lib.history(i.id).find((e) => e.item.master.v === c.v)?.item.master : i.master
    ensure(m?.final, '请先定稿并选择来源版本')
    revise(
      i,
      {
        ...m,
        from: m.v,
        plan: i.master.plan,
        alias: f.alias || '',
        account: f.account || '',
        summary: '',
        author: '',
        cover: m.cover || '',
        repeat: undefined,
        reason: undefined,
        crop: '居中',
        spacing: '舒展',
      },
      at,
    )
    return '派生订阅号稿'
  }
  ensure(p, '请先制作订阅号稿')
  if (op === 'savePost' || op === 'restorePost' || op === 'repeat') {
    const d =
      op === 'restorePost'
        ? lib.history(i.id).find((e) => e.item.post?.v === c.v)?.item.post
        : op === 'repeat'
          ? { ...p }
          : c.draft
    ensure(d)
    validate(d)
    if (op === 'savePost') d.from = f.sync === 'yes' ? i.master.v : p.from
    if (op === 'repeat') {
      const old = records.find((a) => a.id === c.rid)
      ensure(
        old?.state === '已发布' &&
          old.account === p.account &&
          !records.some((a) => a.account === p.account && a.state !== '已发布'),
        '请先核对已有记录',
      )
      note(f.reason, '请填写另发理由')
      ensure(f.checked === 'yes', '先核对重复风险')
      d.repeat = old.id
      d.reason = f.reason
    } else {
      d.repeat = d.account === p.account ? p.repeat : undefined
      d.reason = d.account === p.account ? p.reason : undefined
    }
    d.plan = i.master.plan
    revise(i, d, at)
    return op === 'repeat'
      ? '另发申请 · ' + f.reason
      : op === 'restorePost'
        ? '恢复订阅号稿 v' + c.v
        : '编辑订阅号稿'
  }
  if (op === 'approve') {
    verify(lib, p)
    ensure(!p.approved && f.facts === 'yes' && f.rights === 'yes', '请核实事实、数字、引语与图片使用权')
    p.approved = at
    return '本人确认订阅号稿 · 事实与权利已核对'
  }
  let r = records.find((a) => a.id === c.rid)
  if (op === 'resolveDispute') {
    const issue = i.disputes?.find((d) => d.id === c.rid)
    ensure(issue && !issue.resolved, '请重开待核查的补登冲突')
    ensure(f.checked === 'yes' && f.conclusion === '撤回本次混填', '请本人核对关联记录及结论')
    note(f.note, '请登记查明冲突的依据')
    issue.resolved = at
    issue.events.unshift({ at, label: '已核清 · 撤回混填，未补登', v: issue.v, fields: f })
    return '已核清补登冲突'
  }
  const items = lib.list()
  const all = items.flatMap((a) => (a.records || []).map((b) => ({ item: a.id, r: b })))
  if (['consent', 'direct'].includes(op)) {
    const direct = op === 'direct'
    ensure(p.alias && p.account && p.title.trim(), '请补齐账号名称、标识及文章标题')
    if (!direct) {
      verify(lib, p)
      ensure(p.approved && f.checked === 'yes', '请先确认版本和材料')
    }
    const target = p.account
    const prior = records.find((a) => a.account === target && a.state !== '已发布')
    const published = records.find((a) => a.account === target && a.state === '已发布')
    const hash = signature(p)
    ensure(!i.archived, '请从内容库恢复归档后再操作')
    checkDisputes(items, i.id, target, hash)
    const duplicate = all.find(
      (a) =>
        a.item !== i.id &&
        a.r.account === target &&
        a.r.hash === hash &&
        (locked(a.r) || a.r.state === '已发布'),
    )
    ensure(!duplicate, '已有相同图文，请回到发布记录 ' + duplicate?.r.id)
    ensure(!prior || (!locked(prior) && !prior.uncertain), '请先核对原记录 ' + prior?.id)
    ensure(
      !published ||
        prior ||
        (!direct && p.repeat === published.id && p.reason && !records.some((x) => x.original === p.repeat)),
      '该稿已发布，请核对记录 ' + published?.id + '。有意另发须单独登记理由并重新确认',
    )
    ensure(!direct || !prior, '请先处理原意图 ' + prior?.id)
    if (prior?.failed) {
      ensure(p.v > prior.invalidV! && p.approved! > prior.failed, '请修正稿件并再次确认版本')
      note(f.fix, '请记录本次修正')
    }
    if (prior && prior.v === p.v) {
      ensure(!prior.failed, '请修正重新确认')
      return '再次核对材料'
    }
    const base = {
      account: target,
      alias: p.alias,
      title: p.title,
      v: p.v,
      plan: p.plan,
      hash,
      hand: direct ? ('交接未记录' as const) : ('未交接' as const),
      state: '未提交' as const,
      at,
      failed: '',
      draftId: '',
      scope: '',
      executed: '',
      backfill: direct,
    }
    if (prior) {
      Object.assign(prior, base)
      r = prior
    } else {
      r = {
        ...base,
        id: 'R-' + randomUUID().slice(0, 12),
        attempt: 0,
        history: [],
        observations: [],
        original: p.repeat,
      }
      if (!direct) records.unshift(r)
    }
  }
  ensure(r, '请打开对应发布记录')
  const record = r
  function event(label: string, data = f, related?: string[]) {
    record.at = at
    record.history.unshift({
      at,
      label,
      fields: data,
      ...(related && { related }),
      v: record.v,
      attempt: record.attempt,
      states: stats(record).join(' / '),
      next: nextStep(record),
    })
    return label
  }
  const agree = () => ensure(f.checked === 'yes', '请本人核对本次账号、作品和操作')
  const match = () => {
    ensure(f.account === record.account, '实际账号标识不匹配，请核实原操作使用的账号。', 'account')
    ensure(f.title === record.title.trim(), '实际作品标题不匹配，请核实原操作对应的标题。', 'title')
  }
  if (op === 'consent') {
    const fields = { ...f }
    delete fields.reason
    if (p.repeat && p.reason && !record.attempt) fields.reason = p.reason
    return event('同意取用材料', fields)
  }
  if (['take', 'handoff', 'uncertain', 'absent', 'reserve'].includes(op)) {
    ensure(!i.archived || op === 'absent' || op === 'handoff', '请从内容库恢复归档后再操作')
    const historical = r.uncertain && (op === 'absent' || op === 'handoff')
    ensure(
      (historical || (r.v === p.v && p.approved)) && r.state === '未提交' && !r.reserved,
      '旧版本或已有操作，请回原记录核对',
    )
    if (!historical) {
      assertUnique(lib, i, r)
      verify(lib, p)
    }
    if (op === 'absent') {
      ensure(r.uncertain)
      note(f.note, '请记录查明未保存的依据')
      agree()
      r.uncertain = false
      return event('核实未保存')
    }
    if (op === 'handoff') {
      agree()
      match()
      if (f.when) time(f.when)
      if (!f.draftId) {
        time(f.when)
        note(f.note, '无标识时须填写核对说明')
      }
      r.draftId = f.draftId
      r.hand = '已交接'
      r.uncertain = false
      return event(handoffEvent)
    }
    ensure(!r.uncertain, '先查后台同名草稿')
    if (op === 'take') {
      if (r.hand !== '已交接') r.hand = '材料已备'
      return event('本人取用材料')
    }
    if (op === 'uncertain') {
      r.uncertain = true
      return event('草稿保存结果不明')
    }
    agree()
    note(f.scope, '请填写本次可见范围')
    r.scope = f.scope
    r.reserved = at
    return event('本人准备去后台发表 · 仅预留')
  }
  if (op === 'cancel' || op === 'execute') {
    ensure(r.reserved && r.state === '未提交', '请先核对预留操作')
    agree()
    r.reserved = ''
    if (op === 'cancel') {
      note(f.note, '请登记未操作的核对依据')
      return event('确认未执行 · 解除预留')
    }
    time(f.when)
    if (r.hand !== '已交接') r.hand = '交接未记录'
    r.state = '待核实'
    r.attempt++
    r.executed = f.when
    r.first ||= at
    return event('本人确认已在后台执行')
  }
  if (op === 'correct') {
    ensure(
      r.state === '已发布' &&
        !records.some((a) => a.id !== r!.id && a.account === r!.account && a.state !== '已发布'),
      '已有其他活动意图，请先处理',
    )
    agree()
    note(f.note, '请记录纠错原因')
    r.observations.forEach((o) => (o.isolated = true))
    r.reviews?.forEach((n) => (n.isolated = true))
    r.proof = undefined
    r.success = ''
    r.visibility = ''
    r.state = '待核实'
    return event('撤销误报 · 关联数据已隔离')
  }
  if (reviewActions.includes(op)) return event(recordReview(r, op, f, at))
  if (op === 'hidden' || op === 'remove' || op === 'visible') {
    ensure(r.state === '已发布' && r.proof, '仅已发布作品可登记')
    agree()
    ensure(r.visibility !== '已下架', '已下架，保留历史')
    if (op === 'remove') {
      time(f.when, r.proof.when)
      note(f.note, '下架原因必填')
      r.visibility = '已下架'
    } else r.visibility = op === 'hidden' ? '可见性待核实' : '可见'
    return event(r.visibility)
  }
  ensure(op === 'direct' || r.state === '待核实', '请先核对是否执行，不能重复操作')
  if (op === 'conflict' || op === 'resolve') {
    agree()
    note(f.note, '请记录查证依据')
    ensure(op === 'conflict' || r.conflict)
    if (op === 'conflict') {
      ensure(!r.conflict, '请先查明已有冲突')
      r.conflict = f.note
      return event('依据冲突 · 保持锁定')
    }
    r.conflict = ''
    return event('本人已查明冲突 · 仍需补证', f, r.history[0]?.related)
  }
  ensure(!r.conflict, '请先查明冲突并登记依据')
  agree()
  match()
  const knownDraft = (id: string) =>
    all.some(
      ({ r: prior }) =>
        prior.account === record.account &&
        (prior.draftId === id ||
          prior.history.some((e) => e.label === handoffEvent && e.fields.draftId === id)),
    )
  const accountHistory = all.filter(({ r }) => r.account === record.account).map(({ r }) => r)
  function conflict(data: Evidence, hits: { id: string; detail: string }[], incoming: string) {
    const direct = op === 'direct'
    const id = direct ? 'C-' + randomUUID().slice(0, 12) : record.id
    const context =
      id + ' 《' + record.title + '》 · v' + record.v + (direct ? ' · 直接补登' : ' · 尝试 ' + record.attempt)
    const matches =
      '依据冲突。本次 ' + context + '，' + incoming + '。' + hits.map((h) => h.detail).join('。')
    const fields = { ...data, checked: 'yes', matches }
    // A later attempt on the same intent already sees its own history.
    const related = [...new Set(hits.map((h) => h.id).filter((other) => other !== id))]
    if (direct) {
      const same = i.disputes?.find((d) => {
        const original = d.events.at(-1)!.fields
        return (
          d.account === record.account &&
          original.work === data.work &&
          original.receipt === data.receipt &&
          original.canonical === data.canonical
        )
      })
      ensure(!same, '同一补登冲突已核清，请核对实际凭据。' + same?.events.at(-1)?.fields.matches)
      const label = '补登凭据冲突 · 待核查'
      ;(i.disputes ??= []).unshift({
        id,
        v: record.v,
        account: record.account,
        title: record.title,
        hash: record.hash,
        related,
        events: [{ at, label, v: record.v, fields }],
      })
      return label
    }
    record.conflict = matches
    return event('凭据冲突 · 保持锁定', fields, related)
  }
  if (op === 'fail') {
    ensure(
      f.attempt === String(r.attempt) && r.attempt > 0 && r.executed && !r.backfill,
      '请核对本次尝试编号',
    )
    time(f.when, r.executed)
    note(f.note, '请填写失败原因')
    const consistent = checkFailure(f, r)
    const ref = f.failureSource === receiptSource ? f.failure : f.recordNumber
    const prior = terminalMatches(accountHistory, ref)
    const conflicts = prior.filter((h) => !h.failed || h.caseOnly)
    if (conflicts.length)
      return conflict(f, conflicts, f.failureSource + ' ' + ref + '（' + (f.terminal || '明确失败') + '）')
    if (!consistent) {
      r.conflict = '回填信息与终态依据不一致。请查看历史，查明冲突后另行补证。'
      return event('终态依据有矛盾 · 保持待核实')
    }
    if (ref) ensure(!knownDraft(ref) && !prior.length, '该依据已属于草稿或先前尝试，请保持待核实。')
    r.state = '明确失败'
    r.failed = at
    r.invalidV = p.v
    return event(failedEvent)
  }
  ensure(op === 'success' || op === 'direct', '无效操作')
  time(f.when, r.executed, '实际发布时间')
  ensure(f.work?.trim(), '请填写实际作品标识。', 'work')
  const proof: Evidence = { account: f.account, title: f.title, work: f.work, when: f.when }
  if (f.branch === 'link') {
    proof.canonical = publicLink(f.link || '')
    proof.link = f.link
  } else {
    ensure(f.branch === 'receipt')
    ensure(f.receipt?.trim(), '请填写后台最终成功记录标识。', 'receipt')
    ensure(f.note?.trim(), '请在核对说明中写明如何确认发布成功。', 'note')
    proof.receipt = f.receipt
    proof.note = f.note
  }
  const keys = { work: '作品标识', canonical: '公开链接', receipt: '成功记录标识' }
  const hits = all.flatMap(({ r: prior }) => {
    if (prior.account !== record.account || !prior.proof) return []
    const key = (Object.keys(keys) as (keyof typeof keys)[]).find(
      (k) => proof[k] && proof[k] === prior.proof![k],
    )
    return key ? [{ r: prior, field: keys[key], key }] : []
  })
  const opposite = terminalMatches(accountHistory, proof.receipt).filter((h) => h.failed || h.caseOnly)
  if (hits.length > 1 || opposite.length) {
    const linked = hits.map(({ field, r }) => ({
      id: r.id,
      detail: field + '指向 ' + r.id + ' 《' + r.title + '》 · v' + r.v,
    }))
    return conflict(
      proof,
      [...opposite, ...linked],
      proof.receipt ? '成功记录标识 ' + proof.receipt : '公开文章链接与作品标识不一致',
    )
  }
  if (proof.receipt) {
    ensure(
      !knownDraft(proof.receipt),
      '该账号的当前或历史草稿标识不能作为发布依据，请核对后台最终成功记录。',
      'receipt',
    )
    const pending = /草稿|受理|审核中|失败|未知|超时|^D-|draft|pending|accepted/i
    ensure(
      !pending.test(proof.receipt + ' ' + proof.note),
      '草稿、仅受理、审核中等记录不能作为成功依据，请核对最终结果。',
      pending.test(proof.receipt) ? 'receipt' : 'note',
    )
  }
  const hit = hits[0]
  ensure(
    !hit,
    '已有作品，请查看发布记录 ' + hit?.r.id + ' 《' + hit?.r.title + '》',
    hit?.key === 'canonical' ? 'link' : hit?.key,
  )
  // Pending operations saved before this change may still say 材料已备 or 未交接.
  if (r.hand !== '已交接') r.hand = '交接未记录'
  if (op === 'direct') records.unshift(r)
  r.proof = proof
  r.success = at
  r.state = '已发布'
  return event(op === 'direct' ? backfillEvent : successEvent, {
    ...proof,
    checked: 'yes',
  })
}
function checkDisputes(items: Item[], id: string, account: string, hash: string) {
  const issue = items.flatMap((item) =>
    (item.disputes || []).filter(
      (d) => !d.resolved && d.account === account && (item.id === id || d.hash === hash),
    ),
  )[0]
  ensure(!issue, '请先核查补登冲突 ' + issue?.id)
}
function assertUnique(lib: Library, item: Item, record: Intent) {
  const items = lib.list()
  checkDisputes(items, item.id, record.account, record.hash)
  const duplicate = items
    .flatMap((i) => (i.id === item.id ? [] : i.records || []))
    .find(
      (a) => a.account === record.account && a.hash === record.hash && (locked(a) || a.state === '已发布'),
    )
  ensure(!duplicate, '已有相同图文，请核对发布记录 ' + duplicate?.id)
}
export function packageFor(lib: Library, id: string, rid: string, base: number) {
  const i = lib.list().find((a) => a.id === id)
  const r = i?.records?.find((a) => a.id === rid),
    p = i?.post
  ensure(
    i &&
      !i.archived &&
      i.seq === base &&
      r &&
      p &&
      r.v === p.v &&
      p.approved &&
      r.state === '未提交' &&
      !r.reserved &&
      !r.uncertain,
    '交接信息已变，请回原记录核对',
  )
  assertUnique(lib, i, r)
  verify(lib, p)
  const files: Record<string, Uint8Array> = {}
  const order = sequence(p).map(({ index, after, photo }, n) => {
    const b = lib.read(photo.hash)
    ensure(b, '素材失效')
    const file = num(n + 1) + '.' + format(b)
    files[file] = b
    return {
      file,
      after,
      block: index,
      caption: photo.caption,
      cover: photo.id === p.cover,
      sha256: photo.hash,
    }
  })
  const cover = p.photos.find((photo) => photo.id === p.cover)!
  let coverFile = order.find((entry) => entry.cover)?.file
  if (!coverFile) {
    const bytes = lib.read(cover.hash)
    ensure(bytes, '封面无法读取')
    coverFile = '封面.' + format(bytes)
    files[coverFile] = bytes
  }
  const manifest = {
    platform: '个人微信订阅号',
    account: r.account,
    alias: r.alias,
    version: p.v,
    master: p.from,
    confirmed: p.approved,
    planShanghai: p.plan,
    title: p.title,
    author: p.author,
    summary: p.summary,
    spacing: p.spacing,
    coverCrop: p.crop,
    coverFile,
    order,
  }
  files['manifest.json'] = strToU8(JSON.stringify(manifest, null, 2))
  files['图文.txt'] = strToU8([p.title, p.author, p.summary, plain(p)].join('\n\n'))
  files['插图位置.txt'] = strToU8(
    order
      .map(
        (o) =>
          o.file + (o.cover ? '（封面 · ' + p.crop + '）' : '') + ' · 第 ' + o.after + ' 段后 · ' + o.caption,
      )
      .join('\n'),
  )
  return zipSync(files, { level: 0 })
}
