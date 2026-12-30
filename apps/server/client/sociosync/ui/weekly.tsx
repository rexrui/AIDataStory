import React, { useState } from 'react'
import { local, type Item } from '../model.ts'
import { datePlus, monday, weekly, rates, type Rate } from '../weekly.ts'
import { Picture, Modal, Icon, Field } from './common.tsx'
import { stamp } from './review.tsx'
export type Selection = { day: string; account: string; expanded: Rate[] }
const months = (s: string) => Number(s.slice(5, 7)) + ' 月 ' + Number(s.slice(8)) + ' 日'
const year = (s: string) => s.slice(0, 4)
function time(ms: number) {
  const at = new Date(ms).toISOString()
  return stamp(at).replaceAll('-', '/') + (ms % 1000 ? at.slice(19, 23) : '')
}
export function Weekly({
  items,
  at,
  selection,
  choose,
  menu,
  home,
  open,
  refresh,
  error,
}: {
  items: Item[]
  at: string
  selection: Selection
  choose: (v: Selection) => void
  menu: () => void
  home: () => void
  refresh: () => void
  error: string
  open: (id: string, r: string, mode: string) => void
}) {
  const today = local(at).slice(0, 10)
  const { day, account, expanded } = selection
  const { week, metrics, core, direct } = weekly(items, at, day || today, account)
  const end = datePlus(week, 6)
  const [modal, show] = useState(''),
    [selected, date] = useState(week),
    [filter, set] = useState(account)
  const accounts = new Map(
    items.flatMap((i) => (i.records || []).map((r) => [r.account, r.alias + ' · ' + r.account] as const)),
  )
  const title = account ? accounts.get(account) : accounts.size === 1 ? [...accounts.values()][0] : '全部账号'
  const label = (n: string, s: string) => (
    <h2>
      <i>{n}</i>
      {s}
    </h2>
  )
  const close = () => show('')
  const update = (next: string, account: string) => {
    choose({ day: monday(next), account, expanded })
    close()
    refresh()
  }
  const toggle = (k: Rate) =>
    choose({
      ...selection,
      day: week,
      expanded: expanded.includes(k) ? expanded.filter((x) => x !== k) : [...expanded, k],
    })
  return (
    <div className="library report">
      <header className="top">
        <button className="phone" aria-label="导航" onClick={menu}>
          <Icon name="menu" />
        </button>
        <button className="homeLink" onClick={home}>
          <Icon name="back" />
          工作台
        </button>
        <strong>订阅号周报</strong>
        <button
          className="outline switchWeek"
          onClick={() => {
            date(week)
            set(account)
            show('切换周次')
          }}
        >
          切换周次
        </button>
      </header>
      <div className="list">
        <div className="observed">
          <span>观察时刻 {time(Date.parse(at))} · 上海时间</span>
          <button onClick={refresh}>刷新</button>
        </div>
        {error && <p role="alert">{error}</p>}
        <h1 className="summaryTitle" tabIndex={-1} aria-live="polite">
          {months(week)} — {months(end)}
        </h1>
        <p className="weekIdentity">
          {year(week)}
          {year(week) !== year(end) && ' — ' + year(end)} / 个人订阅号 / {title} / 本人手填
        </p>
        <section>
          <div className="rvHead">{label('01', '本周完成复盘')}</div>
          <div className="core">
            <div className="coreCount">
              <strong>{core.length}</strong>篇
            </div>
            <div>
              首次集齐已确认发布、有效数据和人工笔记<small>同一账号的同一作品只计一次</small>
            </div>
            <div className="coreList">
              {core.length ? (
                core.map(({ id, r, at }) => {
                  const post = items.find((i) => i.id === id)?.post
                  const cover = post?.v === r.v && post.photos.find((x) => x.id === post.cover)
                  return (
                    <div className="work" key={r.id}>
                      {cover && <Picture hash={cover.hash} alt="" />}
                      <div>
                        <b>{r.title}</b>
                        <small>
                          {time(Date.parse(at))} 集齐 · <span className="workKey">{r.proof!.work}</span>
                          {accounts.size > 1 && ' · ' + r.account}
                        </small>
                      </div>
                      <button
                        id={'core-' + r.id}
                        className="outline"
                        onClick={() => open(id, r.id, 'review')}
                      >
                        回看复盘
                      </button>
                    </div>
                  )
                })
              ) : (
                <small>本周还没有集齐三项的作品。</small>
              )}
            </div>
          </div>
        </section>
        <section>
          <div className="rvHead">
            {label('02', '发布与回填')}
            <small>仅统计已满观察期的记录，截止时刻计入。</small>
          </div>
          <div className="measure legend">
            <span>指标</span>
            <span>起点与观察期</span>
            <span>分子 / 分母</span>
            <span>未满窗</span>
          </div>
          {metrics.map(({ key, list, ratio, waiting }) => {
            const rule = rates[key],
              shown = expanded.includes(key)
            return (
              <div className={'measureGroup ' + (shown ? 'expanded' : '')} key={key}>
                <button
                  className="measure"
                  aria-expanded={shown}
                  aria-controls={'rows-' + key}
                  onClick={() => toggle(key)}
                >
                  <b>{rule.title}</b>
                  <span>
                    {rule.start} · {rule.hours} 小时
                  </span>
                  <strong>{ratio}</strong>
                  <span>
                    <span className="narrowLabel">未满窗 </span>
                    {waiting} {key === 'D' ? '篇' : '条'}
                  </span>
                  <em>
                    {shown ? '收起' : '明细'}
                    <i />
                  </em>
                </button>
                <div id={'rows-' + key} className="windowDetails" hidden={!shown}>
                  <p>{rule.help}</p>
                  {!list.length && <p>本周没有符合该起点的{key === 'D' ? '已确认作品' : '意图'}。</p>}
                  {list.map((row) => {
                    const { id, r, start, end, result, open: early, hit, basis } = row
                    return (
                      <button
                        id={key + r.id}
                        className="detail"
                        key={r.id}
                        onClick={() => open(id, r.id, key === 'D' ? 'review' : 'record')}
                      >
                        <span>
                          <b>{r.title}</b>
                          <small>
                            {key === 'D' ? r.proof!.work : r.id} · v{r.v}
                            {accounts.size > 1 && ' · ' + r.account}
                          </small>
                        </span>
                        <span>
                          {rule.start} <br />
                          {time(start)}
                        </span>
                        <span>
                          截止 <br />
                          {time(end)}
                        </span>
                        <span className={key === 'U' && hit ? 'attention' : ''}>
                          {early ? '未满窗 · 暂不计入' : result + (hit ? ' · 计入分子' : ' · 不计分子')}
                          {early && <small>当前{result}</small>}
                          {basis && <small>生效 {time(Date.parse(basis))}</small>}
                        </span>
                        <em>{key === 'D' ? '回看作品' : key === 'U' && hit ? '核对原操作' : '查看记录'}</em>
                      </button>
                    )
                  })}
                </div>
              </div>
            )
          })}
          <div className="line">
            <small>直接补登且未交接 {direct.length} 篇 · 观察期只用于统计，不会解除发布限制。</small>
            <button onClick={() => show('周报口径')}>查看周报口径</button>
          </div>
          {direct.map(({ id, r }) => (
            <button
              className="directEntry"
              key={r.id}
              id={'direct-' + r.id}
              onClick={() => open(id, r.id, 'record')}
            >
              {r.title} · {r.account} · {r.proof!.work} · 直接补登，未计交接或提交
            </button>
          ))}
        </section>
      </div>
      {modal && (
        <Modal title={modal} close={close}>
          {modal === '切换周次' ? (
            <>
              <Field label="选择周内任一天" type="date" value={selected} set={date} />
              <label>
                稳定账号
                <select value={filter} onChange={(e) => set(e.target.value)}>
                  <option value="">全部账号</option>
                  {[...accounts].map(([key, title]) => (
                    <option value={key} key={key}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              <p>周一至周日 · 上海时间</p>
              <div className="line">
                <button onClick={() => update(datePlus(week, -7), filter)}>上一周</button>
                <button onClick={() => update(today, filter)}>本周</button>
                <button disabled={week >= monday(today)} onClick={() => update(datePlus(week, 7), filter)}>
                  下一周
                </button>
              </div>
              <button
                className="block primary"
                disabled={!/^\d{4}-\d\d-\d\d$/.test(selected) || selected < '1900-01-01' || selected > today}
                onClick={() => update(selected, filter)}
              >
                查看所选周
              </button>
            </>
          ) : (
            <>
              <p>个人订阅号 · 本人手填 · S3 规则 1</p>
              <p>上海周一零点起，至下周一零点前。观察时刻达到每条截止才计入分母。分母为零时不适用。</p>
              {Object.values(rates).map((rule) => (
                <p key={rule.title}>
                  <strong>{rule.title}</strong>　{rule.help}
                </p>
              ))}
              <p>
                复盘按首次集齐的时间归周，数据和笔记被隔离后重新计算。直接补登按实发周单列，可参与复盘和覆盖率。所有结果均为本人登记，未连接平台。
              </p>
            </>
          )}
        </Modal>
      )}
    </div>
  )
}
