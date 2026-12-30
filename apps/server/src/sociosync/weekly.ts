import { completeAt, local, validPoints, type Intent, type Item } from './model.js'

export const rates = {
  H: {
    title: '发布确认率',
    start: '首次登记交接',
    hours: 48,
    help: '按首次登记可定位的后台草稿起算。截止时已有有效发布确认才计入。取材料或交接未知不计。',
  },
  U: {
    title: '仍待核实率',
    start: '首次登记提交',
    hours: 24,
    help: '按每条意图首次登记执行起算。重试不重置，预留不算提交。晚到的依据不改写截止时的结果。',
  },
  D: {
    title: '数据覆盖率',
    start: '实际发布',
    hours: 48,
    help: '按账号和作品去重。有效零计入，缺数与待核值不计。更正后按仍有效的数据重新计算，早截至不能抵迟录。',
  },
}
export type Rate = keyof typeof rates
export type Row = {
  id: string
  r: Intent
  start: number
  end: number
  result: string
  hit: boolean
  open: boolean
  basis?: string
}
export const monday = (day: string) => {
  const d = new Date(day + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7))
  return d.toISOString().slice(0, 10)
}
export const datePlus = (day: string, n: number) =>
  new Date(Date.parse(day) + 86400000 * n).toISOString().slice(0, 10)
export const whenShanghai = (s: string) => Date.parse(s + '+08:00')
// History is newest first, including commands committed in the same second.
// Only an actual submission can reopen the result of a confirmed failure.
function resultAt(r: Intent, cut: number) {
  for (const h of r.history) {
    if (Date.parse(h.at) > cut) continue
    if (h.label === '本人核实已发布') return '已确认'
    if (h.label === '本人核对最终失败') return '明确失败'
    if (h.label === '本人确认已在后台执行' || h.label === '撤销误报 · 关联数据已隔离') return '仍待核实'
  }
  return '未提交'
}
export function weekly(items: Item[], observed: string, day = local(observed).slice(0, 10), account = '') {
  const now = Date.parse(observed),
    week = monday(day),
    begin = whenShanghai(week + 'T00:00'),
    next = begin + 7 * 86400000
  const within = (n: number) => n >= begin && n < next && n <= now
  const core: { id: string; r: Intent; at: string }[] = [],
    direct: { id: string; r: Intent }[] = []
  const rows: Record<Rate, Row[]> = { H: [], U: [], D: [] }
  const seen = new Set<string>()
  for (const { id, records } of items)
    for (const r of records || []) {
      if (account && r.account !== account) continue
      if (!r.backfill) {
        const hand = r.history.findLast((h) => h.label === '本人回填后台草稿')
        for (const key of ['H', 'U'] as const) {
          const start = Date.parse((key === 'H' ? hand?.at : r.first) || '')
          if (!within(start)) continue
          const end = start + rates[key].hours * 3600000,
            open = now < end
          const result = resultAt(r, Math.min(now, end))
          rows[key].push({
            id,
            r,
            start,
            end,
            result,
            open,
            hit: !open && result === (key === 'H' ? '已确认' : '仍待核实'),
          })
        }
      }
      if (!r.proof || r.state !== '已发布' || !r.success || Date.parse(r.success) > now) continue
      const work = JSON.stringify([r.account, r.proof.work])
      if (seen.has(work)) continue
      seen.add(work)
      const at = completeAt(r)
      if (at && within(Date.parse(at))) core.push({ id, r, at })
      const start = whenShanghai(r.proof.when)
      if (!within(start)) continue
      if (r.backfill) direct.push({ id, r })
      const end = start + 48 * 3600000,
        open = now < end
      const first = validPoints(r)
        .map((o) => o.effective || o.at)
        .sort()[0]
      const covered = !!first && Date.parse(first) <= end
      rows.D.push({
        id,
        r,
        start,
        end,
        open,
        hit: !open && covered,
        basis: first,
        result: covered ? '按时录入' : first ? '逾期生效' : '暂无有效数',
      })
    }
  function summarize(key: Rate) {
    const list = rows[key].sort((a, b) => a.start - b.start || a.r.id.localeCompare(b.r.id))
    const count = list.filter((x) => !x.open).length,
      hit = list.filter((x) => x.hit).length
    return {
      key,
      list,
      count,
      hit,
      waiting: list.length - count,
      ratio: count ? hit + ' / ' + count : '不适用',
    }
  }
  return {
    core: core.sort((a, b) => a.at.localeCompare(b.at)),
    direct,
    week,
    metrics: (['H', 'U', 'D'] as const).map(summarize),
  }
}
