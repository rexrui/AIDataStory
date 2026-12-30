import { Published } from './published.tsx'
import { WeChatDraft } from './wechat.tsx'
import React, { useState } from 'react'
import {
  display,
  local,
  phase,
  seriesKey,
  slots,
  stats,
  tagList,
  validPoints,
  type Draft,
  type Entry,
  type Item,
  type Photo,
} from '../model.ts'
import { historyOf, message, Modal, Picture, type EditProps } from './common.tsx'
import { CopyBody } from './copy-body.tsx'

const time = (at: string) => (at ? display(local(at)) : '未保存')
const stateOf = (item: Item) => (item.archived ? '已归档' : phase(item.master))

function Cover({ photo }: { photo?: Photo }) {
  const [failed, fail] = useState(false)
  return photo && !failed ? (
    <Picture hash={photo.hash} alt={photo.caption || photo.name} onError={() => fail(true)} />
  ) : (
    <span className="ow-no-cover">{photo ? '封面无法读取' : '无封面'}</span>
  )
}

export function Assets({
  visible,
  all,
  open,
  create,
  refresh,
  error,
}: {
  visible: boolean
  all: Item[]
  open: (id: string) => void
  create: () => void
  refresh: () => void
  error: string
}) {
  const [query, setQuery] = useState('')
  const [tag, setTag] = useState('')
  const [state, setState] = useState('全部')
  const active = all.filter((item) => !item.archived)
  const published = new Set(
    active.flatMap(({ records }) =>
      (records ?? [])
        .filter((r) => r.state === '已发布' && r.proof?.work && r.success)
        .map((r) => JSON.stringify([r.account, r.proof!.work])),
    ),
  )
  const rows = all
    .filter(
      (item) =>
        (state === '已归档'
          ? item.archived
          : !item.archived && (state === '全部' || stateOf(item) === state)) &&
        item.master.title.toLowerCase().includes(query.trim().toLowerCase()) &&
        (!tag.trim() ||
          tagList(item.master.tags).some((label) => label.toLowerCase() === tag.trim().toLowerCase())),
    )
    .sort((a, b) => b.master.at.localeCompare(a.master.at))

  const clear = () => {
    setQuery('')
    setTag('')
    setState('全部')
  }
  return (
    <div className="ow-inner">
      <header className="ow-head">
        <h1>作品库</h1>
        <div>
          <button onClick={refresh}>刷新</button>
          <button className="primary" onClick={create}>
            新建草稿
          </button>
        </div>
      </header>
      <dl className="ow-overview" aria-label="未归档作品概览">
        <div>
          <dt>未归档作品</dt>
          <dd>{active.length}</dd>
        </div>
        <div>
          <dt>草稿</dt>
          <dd>{active.filter((item) => !item.master.final).length}</dd>
        </div>
        <div>
          <dt>已确认发布 · 未归档范围</dt>
          <dd>{published.size}</dd>
        </div>
      </dl>
      <div className="ow-filters">
        <input
          aria-label="标题关键词"
          placeholder="搜索标题"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <input
          aria-label="筛选标签"
          placeholder="输入完整标签"
          value={tag}
          onChange={(e) => setTag(e.target.value)}
        />
        <select aria-label="筛选状态" value={state} onChange={(e) => setState(e.target.value)}>
          {['全部', '选题', '写作中', '已定稿', '已归档'].map((label) => (
            <option key={label}>{label}</option>
          ))}
        </select>
      </div>
      {error && <p role="alert">{error}</p>}
      {!rows.length && (
        <section className="ow-empty">
          <h2>{all.length ? '没有匹配的作品' : '暂无作品'}</h2>
          {all.length ? (
            <button onClick={clear}>清除筛选</button>
          ) : (
            <>
              <p>可在 Orca 对话中创建草稿。</p>
              <button onClick={create}>写第一篇</button>
            </>
          )}
        </section>
      )}
      <section className="ow-grid" aria-label="作品">
        {rows.map((item) => {
          const d = item.master
          const photo = d.photos.find((p) => p.id === (d.cover || slots(d)[0]))
          const excerpt =
            d.summary ||
            d.body.content
              .find((b) => b.type === 'paragraph' && b.content?.some((t) => t.text.trim()))
              ?.content?.map((t) => t.text)
              .join('')
          return (
            <button id={item.id} key={item.id} className="ow-card" onClick={() => open(item.id)}>
              <span className="ow-cover">
                {visible && <Cover key={photo?.hash} photo={photo} />}
              </span>
              <span className="ow-cardtext">
                <strong>{d.title || '无标题'}</strong>
                <span className="ow-excerpt">{excerpt || '暂无摘要'}</span>
                {d.tags && <span className="ow-tags">{tagList(d.tags).join(' · ')}</span>}
                <small>
                  {stateOf(item)} · {time(d.at)}
                </small>
              </span>
            </button>
          )
        })}
      </section>
    </div>
  )
}

export function AssetDetail({
  item,
  back,
  visit,
  refresh,
  update,
  archive,
  error,
}: EditProps & {
  refresh: () => void
  archive: () => void
  error: string
}) {
  const [entries, setEntries] = useState<Entry[]>()
  const [snapshot, setSnapshot] = useState<Entry>()
  const [historyError, setHistoryError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const d = snapshot?.item.master ?? item.master
  const cover = d.photos.find((p) => p.id === d.cover)
  const readHistory = async () => {
    setHistoryError('')
    try {
      setEntries(await historyOf(item))
    } catch (e) {
      setHistoryError(message(e))
    }
  }
  return (
    <div className="ow-page ow-reading">
      <div className="ow-inner">
        <header className="ow-head">
          <button onClick={back}>← 作品库</button>
          <div>
            <button onClick={refresh}>刷新</button>
            <button className="primary" onClick={() => visit(item.id, 'asset-edit')}>
              编辑
            </button>
          </div>
        </header>
        {error && <p role="alert">{error}</p>}
        <div className="ow-detail">
          <article className="ow-article">
            <h1>{d.title || '无标题'}</h1>
            {d.summary && <p className="ow-summary">{d.summary}</p>}
            {d.tags && <p className="ow-tags">{tagList(d.tags).join(' · ')}</p>}
            <p className="muted">
              {stateOf(snapshot?.item ?? item)} · 母稿 v{d.v} · 作品版本 {snapshot?.item.seq ?? item.seq} ·{' '}
              {time(d.at)} 上海
            </p>
            {snapshot && <button onClick={() => setSnapshot(undefined)}>返回当前版本</button>}
            {cover && (
              <figure className="ow-inline-cover">
                <span>封面</span>
                <Cover key={cover.hash} photo={cover} />
                <figcaption>{cover.caption}</figcaption>
              </figure>
            )}
            {d.body.content.some((b) => b.type === 'picture' || b.content?.some((t) => t.text.trim())) ? (
              <CopyBody key={d.v} d={d} cover={cover} />
            ) : (
              <p>暂无正文</p>
            )}
          </article>
          <aside className="ow-aside" aria-label="作品管理">
            <Published key={(snapshot?.item ?? item).seq} item={snapshot?.item ?? item} update={update} historical={!!snapshot} />
            <section>
              <h2>版本与关联</h2>
              {!snapshot && !item.archived && <WeChatDraft key={item.seq} item={item} draft={d} kind="master" />}
              {d.reader && <p>读者 · {d.reader}</p>}
              {d.purpose && <p>写作目的 · {d.purpose}</p>}
              {d.reference && <p>参考来源 · {d.reference}</p>}
              {d.plan && <p>计划 · {display(d.plan)} 上海</p>}
              <button onClick={readHistory}>版本历史</button>
              {item.post && <button onClick={() => visit(item.id, 'post')}>订阅号稿 v{item.post.v}</button>}
              {item.origin && (
                <button onClick={() => visit(item.origin!.item, 'review', item.origin!.record)}>
                  来源笔记
                </button>
              )}
              <button onClick={() => setConfirming(true)}>{item.archived ? '恢复归档' : '归档'}</button>
              {historyError && <p role="alert">{historyError}</p>}
            </section>
            <section>
              <h2>发布与复盘</h2>
              {!item.records?.length && <p>暂无记录</p>}
              {item.records?.map((record) => {
                const points = validPoints(record)
                const latest = new Map<string, (typeof points)[number]>()
                for (const point of points) {
                  const key = JSON.stringify([
                    seriesKey(point),
                    point.scope === '区间' ? [point.from, point.asOf] : [],
                  ])
                  if (!latest.has(key)) latest.set(key, point)
                }
                return (
                  <div className="ow-record" key={record.id}>
                    <button onClick={() => visit(item.id, 'record', record.id)}>
                      {record.alias || record.account} · 发布记录
                    </button>
                    <p>{stats(record).join(' · ')}</p>
                    {record.state === '已发布' && record.proof && (
                      <button onClick={() => visit(item.id, 'review', record.id)}>查看作品复盘</button>
                    )}
                    <p>{points.length ? '有效样本 ' + points.length + ' 条' : '暂无有效数据'}</p>
                    {[...latest].map(([key, point]) => (
                      <div className="ow-point" key={key}>
                        <strong>
                          {point.metric} {point.readings} {point.unit}
                        </strong>
                        <small>
                          {point.scope} · {point.from ? display(point.from) + ' 至 ' : '截至 '}
                          {display(point.asOf)}
                        </small>
                        <small>{point.sources.map((source) => source.source).join('、')}</small>
                      </div>
                    ))}
                  </div>
                )
              })}
            </section>
          </aside>
        </div>
      </div>
      {entries && (
        <Modal title="版本历史" close={() => setEntries(undefined)}>
          {entries.map((entry) => (
            <div className="line" key={entry.item.seq}>
              <span>
                作品 {entry.item.seq} · 母稿 v{entry.item.master.v} · {entry.label} · {time(entry.at)}
              </span>
              <button
                onClick={() => {
                  setSnapshot(entry)
                  setEntries(undefined)
                }}
              >
                阅读此版本
              </button>
            </div>
          ))}
        </Modal>
      )}
      {confirming && (
        <Modal title={item.archived ? '恢复归档' : '归档作品'} close={() => setConfirming(false)}>
          <p>{item.master.title || '无标题'}</p>
          <button
            className="primary"
            onClick={() => {
              setConfirming(false)
              archive()
            }}
          >
            确认
          </button>
        </Modal>
      )}
    </div>
  )
}
