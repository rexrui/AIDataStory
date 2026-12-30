import { randomUUID } from 'node:crypto'
import { ensure, validTime } from './store.js'
import { local, live, pointKey, type Evidence, type Intent, type Observation } from './model.js'

// datetime-local is minute precision. Accept equivalent ISO instants at that precision.
function businessTime(s: string) {
  if (
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::00(?:\.000)?)?(Z|[+-]\d\d:\d\d)$/.test(s) ||
    !validTime(s.slice(0, 16)) ||
    !Number.isFinite(Date.parse(s))
  )
    return s
  return local(s)
}
export const reviewActions = ['observe', 'relink', 'selectValue', 'review']
export function recordReview(r: Intent, op: string, f: Evidence, at: string) {
  const work = r.proof?.work,
    published = r.proof?.when
  ensure(r.state === '已发布' && work && published, '须先核实实际作品')
  ensure(f.checked === 'yes', '请核对本次记录')
  const now = local(at)
  const base = { id: randomUUID(), work, at, isolated: false }
  if (op === 'review') {
    const text = f.text || '',
      next = f.next || ''
    ensure(text || next || f.clear === 'yes', '请填写复盘笔记或下次查看时间')
    ensure(!next || (validTime(next) && next > now), '下次查看须晚于当前时间')
    ;(r.reviews ??= []).unshift({ ...base, text, ...(next || f.clear === 'yes' ? { next } : {}) })
    return text ? '本人记录复盘笔记' : next ? '安排下次查看' : '取消查看提醒'
  }
  if (op === 'relink') {
    const item = [...r.observations, ...(r.reviews || [])].find((n) => n.id === f.id && n.isolated)
    ensure(item && item.work === work, '仅允许复核同一作品的隔离记录')
    ensure(f.note, '请说明归属依据')
    if ('asOf' in item) {
      ensure(
        item.asOf <= local(item.at) &&
          item.asOf >= published &&
          (!item.from || (item.from >= published && item.from <= item.asOf)),
        '截至或区间起点早于更正后的实发时间，继续隔离',
      )
      ensure(item.status !== '历史', '历史候选不再生效')
      const others = r.observations.filter(
        (x) => live(r, x) && pointKey(x) === pointKey(item) && x.status !== '历史' && !x.missing,
      )
      if (!item.missing && others.length) {
        ensure(!others.some((x) => x.readings === item.readings), '已存在相同有效记录')
        for (const o of [...others, item]) o.status = '待核对'
      }
    } else ensure(local(item.at) >= published, '笔记或提醒早于更正后的实发时间，继续隔离')
    item.isolated = false
    item.effective = at
    return '已核对数据归属'
  }
  if (op === 'selectValue') {
    const chosen = r.observations.find((o) => o.id === f.id && live(r, o) && !o.missing)
    ensure(chosen && f.note, '请选择保留值并填写核对依据')
    const group = r.observations.filter((o) => live(r, o) && pointKey(o) === pointKey(chosen) && !o.missing)
    ensure(
      chosen.asOf >= published &&
        chosen.asOf <= local(chosen.at) &&
        (!chosen.from || (chosen.from >= published && chosen.from <= chosen.asOf)),
      '请选择符合实发时间的数值',
    )
    ensure(group.length > 1 && chosen.status !== '有效', '请核对不同的候选值')
    for (const o of group) o.status = o === chosen ? '有效' : '历史'
    chosen.effective = at
    Object.assign(f, {
      metric: chosen.metric,
      unit: chosen.unit,
      scope: chosen.scope,
      when: chosen.asOf,
      from: chosen.from,
      readings: chosen.readings,
    })
    return '已核清指标 · 保留原值'
  }
  const when = businessTime(f.when),
    from = businessTime(f.from || '')
  const {
    metric = '阅读次数',
    unit = '次',
    scope = '累计',
    missing = '',
    source = '订阅号后台',
    memo = '',
  } = f
  ensure(
    metric && unit && source && metric.length <= 40 && unit.length <= 12 && source.length <= 120,
    '请填写指标原名、单位与来源',
  )
  ensure(validTime(when) && when >= published && when <= now, '截至须在实际发布与当前时间之间')
  ensure(scope === '累计' || scope === '区间', '请选择累计或区间')
  if (scope === '区间')
    ensure(
      validTime(from) && from >= published && from <= when,
      '区间起点不得早于实发时间，且不得晚于截至时间',
    )
  else ensure(!from, '累计快照不填写区间起点')
  const value = f.readings || ''
  if (missing) ensure(['暂缺', '无权限', '采集失败'].includes(missing) && !value, '缺数时不要同时填写数值')
  else
    ensure(
      (['次', '人', '个', '篇', '条'].includes(unit) ? /^\d+$/ : /^\d+(?:\.\d+)?$/).test(value) &&
        value.length <= 40,
      '请填写非负数值，计数须为整数，零请填 0',
    )
  const readings = value
    .replace(/^0+(?=\d)/, '')
    .replace(/(\.\d*?)0+$/, '$1')
    .replace(/\.$/, '')
  const evidence = { source, memo, at }
  const o: Observation = {
    ...base,
    metric,
    unit,
    scope,
    from,
    asOf: when,
    readings,
    missing,
    sources: [evidence],
    status: '有效',
  }
  const others = r.observations.filter((x) => pointKey(x) === pointKey(o))
  const duplicate = others.find((x) => !x.isolated && x.readings === o.readings && x.missing === missing)
  if (duplicate) {
    f.id = duplicate.id
    if (!duplicate.sources.some((x) => x.source === source && x.memo === memo))
      duplicate.sources.push(evidence)
    return '相同快照 · 未重复计数'
  }
  if (!missing) {
    const existing = others.filter((x) => !x.missing && live(r, x))
    if (existing.length) for (const x of [...existing, o]) x.status = '待核对'
  }
  Object.assign(f, { metric, unit, scope, source, id: o.id })
  r.observations.push(o)
  return missing ? '登记缺数 · ' + missing : o.status === '待核对' ? '同刻异值 · 待核对' : '本人手填表现数据'
}
