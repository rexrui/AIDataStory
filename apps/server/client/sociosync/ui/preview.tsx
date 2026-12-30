import { PublishOptionsForm } from './publish-options.tsx'
import { CopyBody } from './copy-body.tsx'
import { articleHtml } from '../article-layout.ts'
import { Article } from './article.tsx'
import { WeChatDraft } from './wechat.tsx'
import React, { useState, useEffect } from 'react'
import {
  checks,
  local,
  display,
  num,
  sequence,
  activeFor,
  plain,
  locked,
  nextStep,
  type Draft,
  type Intent,
  type Item,
  type Photo,
} from '../model.ts'
import { Picture, api, command, Field, message, Modal, Icon, historyOf, type EditProps } from './common.tsx'

export function PostFields({ d, patch, masterCover }: {
  d: Draft; patch: (p: Partial<Draft>) => void; masterCover?: Photo
}) {
  const order = sequence(d)
  const cover = d.photos.find((photo) => photo.id === d.cover)
  const coverOptions = [...order.map(({ photo }) => photo), ...d.photos.filter((photo) => !order.some((a) => a.photo.id === photo.id))]
  return (
    <>
      <small>仅手填名称和稳定标识。修改将另存一版，需要重新确认。</small>
      <Field id="post-alias" label="账号名称" value={d.alias || ''} set={(alias) => patch({ alias })} />
      <Field
        id="post-account"
        label="账号标识"
        hint="用于区分同名账号"
        value={d.account || ''}
        set={(account) => patch({ account })}
      />
      <Field label="作者" value={d.author || ''} set={(author) => patch({ author })} />
      <label>
        摘要
        <textarea rows={3} value={d.summary} onChange={(e) => patch({ summary: e.target.value })} />
      </label>
      <label>
        封面　
        <select
          id="post-cover"
          aria-label="封面"
          value={d.cover}
          onChange={(e) => patch({ cover: e.target.value })}
        >
          <option value="">请选择库中素材</option>
          {coverOptions.map((photo, i) => (
            <option key={photo.id} value={photo.id}>
              {i < order.length ? num(i + 1) : '独立素材'} · {photo.name}
            </option>
          ))}
        </select>
      </label>
      {masterCover && (
        <button onClick={() => {
          const existing = d.photos.find((photo) => photo.id === masterCover.id && photo.hash === masterCover.hash)
          if (existing) patch({ cover: existing.id })
          else {
            const photo = d.photos.some((p) => p.id === masterCover.id)
              ? { ...masterCover, id: crypto.randomUUID() } : masterCover
            patch({ cover: photo.id, photos: [...d.photos, photo] })
          }
        }}>沿用母稿封面</button>
      )}
      {cover && (
        <>
          <Picture
            className="crop"
            alt="封面裁切示意"
            hash={cover.hash}
            style={{
              objectPosition: d.crop === '靠上' ? 'top' : d.crop === '靠下' ? 'bottom' : 'center',
            }}
          />
          <label>
            裁切意向　
            <select value={d.crop} onChange={(e) => patch({ crop: e.target.value })}>
              {['靠上', '居中', '靠下'].map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <small>仅作示意，保留原图。请在后台核对实际裁切。</small>
        </>
      )}
      <label>
        段落间距　
        <select value={d.spacing} onChange={(e) => patch({ spacing: e.target.value })}>
          <option>舒展</option>
          <option>紧凑</option>
        </select>
      </label>
      <label>
        正文排版
        <select value={d.layout ?? ''} onChange={(e) => patch({ layout: e.target.value === 'wechat-v1' ? 'wechat-v1' : undefined })}>
          <option value="">普通</option>
          <option value="wechat-v1">公众号 · 蓝红分节</option>
        </select>
      </label>
      <PublishOptionsForm value={d.publishOptions} change={(publishOptions) => patch({ publishOptions })} />
      <small>计划时间 · {display(d.plan)}，在母稿或日历改期。</small>
    </>
  )
}
export function Compare({ m, d, apply }: { m: Draft; d: Draft; apply: (p: Partial<Draft>) => void }) {
  const [title, T] = useState(false),
    [body, B] = useState(false),
    [images, I] = useState(false)
  return (
    <>
      <p>分别选择要同步的部分。正文同步将采用母稿段落和图位，保留订阅号素材库。</p>
      {[m, d].map((x, i) => (
        <section key={i}>
          <b>
            {i ? '订阅号稿' : '母稿'} v{x.v} · {x.title}
          </b>
          <pre>{plain(x)}</pre>
          <small>{x.photos.map((a) => a.name).join('、')}</small>
        </section>
      ))}
      <Check label="同步标题" value={title} set={T} />
      <Check label="同步正文、排版与插图位置" value={body} set={B} />
      <Check label="同步图片和图注" value={images} set={I} />
      <button
        className="primary block"
        disabled={!title && !body && !images}
        onClick={() => {
          const photos = new Map(
            (images ? [...d.photos, ...m.photos] : [...m.photos, ...d.photos]).map((a) => [a.id, a]),
          )
          apply({
            title: title ? m.title : d.title,
            body: body ? m.body : d.body,
            layout: body ? m.layout : d.layout,
            photos: body || images ? [...photos.values()] : d.photos,
            from: m.v,
          })
        }}
      >
        同步所选并重新检查
      </button>
    </>
  )
}
export function Check({ value, set, label }: { value: boolean; set: (b: boolean) => void; label: string }) {
  return (
    <label className="tick">
      <input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} />
      {label}
    </label>
  )
}
export function ReadDraft({ d }: { d: Draft }) {
  return (
    <div className="paper">
      <h1>{d.title || '待填写标题'}</h1>
      <p className="by">
        {d.alias}　{d.author}　{d.plan && display(d.plan).slice(5, 10)}
      </p>
      <DraftBody d={d} />
    </div>
  )
}
export function DraftBody({ d }: { d: Draft }) {
  return <Article html={articleHtml(d)} className={'prose ' + (d.spacing === '紧凑' ? 'tight' : '')} />
}
export function Order({ d }: { d: Draft }) {
  return (
    <div className="order">
      {sequence(d).map(({ photo }, i) => (
        <div key={photo.id}>
          <Picture
            alt={photo.caption || photo.name}
            hash={photo.hash}
            onError={(e) => (e.currentTarget.alt = '缺图')}
          />
          <small>
            {num(i + 1)} {d.cover === photo.id ? '封面' : ''} · {photo.caption || photo.name}
          </small>
        </div>
      ))}
    </div>
  )
}
export function Preview({ item, route, update }: EditProps) {
  const p = item.post!,
    r = activeFor(item)
  const published = item.records?.find((a) => a.account === p.account && a.state === '已发布')
  const [wide, W] = useState(false),
    [tab, T] = useState(0),
    [facts, F] = useState(false),
    [rights, R] = useState(false),
    [ok, K] = useState(false)
  const [modal, M] = useState(''),
    [err, E] = useState(''),
    [files, S] = useState(['正在核对原图']),
    [fix, G] = useState(''),
    [previous, H] = useState<Draft[]>([]),
    [busy, B] = useState(false)
  useEffect(() => {
    api<string[]>('check', { id: item.id, base: item.seq })
      .then(S)
      .catch((e) => S([message(e)]))
  }, [item.seq])
  const problems = [...checks(p), ...files]
  const dispute = item.disputes?.find((d) => !d.resolved && d.account === p.account)
  const lockedRecord = r && (locked(r) || r.uncertain)
  const repeat = published && !r && p.repeat !== published.id
  const modalClose = () => {
    M('')
    K(false)
    E('')
  }
  async function act(op: string) {
    if (busy) return
    B(true)
    E('')
    try {
      const i = await command(item, op, {
        fields: {
          facts: facts ? 'yes' : '',
          rights: rights ? 'yes' : '',
          checked: ok ? 'yes' : '',
          ...(op === 'consent' && r?.failed ? { fix } : {}),
        },
        rid: published?.id,
      })
      update(i)
      modalClose()
      if (op === 'consent') route('record', activeFor(i)!.id)
      if (op === 'repeat') route('post')
    } catch (e) {
      E(message(e))
    } finally {
      B(false)
    }
  }
  const edit = (where = '') => route('post', where)
  function repair(issue: string) {
    if (issue.includes('账号')) return edit(p.alias?.trim() ? 'post-account' : 'post-alias')
    if (issue.includes('标题')) return edit('标题')
    if (issue === '填写正文') return edit('正文')
    if (issue.includes('封面')) return edit('post-cover')
    const number = issue.match(/^图 (\d+)/)?.[1]
    edit(number ? '图 ' + number : '图片')
  }
  const alert = err && <div role="alert">！{err}</div>
  return (
    <div className="workspace">
      <header className="top">
        <button onClick={() => edit()}>
          <Icon name="back" />
          返回编辑
        </button>
        <strong>订阅号稿 v{p.v}</strong>
        <small>来源母稿 v{p.from}</small>
        <button
          aria-label="版本历史"
          onClick={async () => {
            try {
              const prev = (await historyOf(item))
                .map((e) => e.item.post!)
                .filter((d, i, a) => d && (!i || a[i - 1]?.v !== d.v))
              H(prev)
              M('历史')
            } catch (e) {
              E(message(e))
            }
          }}
        >
          <Icon name="history" />
          <span>版本历史</span>
        </button>
      </header>
      <div className="mobile switch">
        <button aria-pressed={!tab} onClick={() => T(0)}>
          预览
        </button>
        <button aria-pressed={!!tab} onClick={() => T(1)}>
          检查
        </button>
      </div>
      <div className={'preview tab' + tab}>
        <div className="reader">
          <div className="reading">
            <div className="switch">
              <button aria-pressed={!wide} onClick={() => W(false)}>
                窄屏
              </button>
              <button aria-pressed={wide} onClick={() => W(true)}>
                宽屏
              </button>
            </div>
            <div className={wide ? 'wide' : ''}>
              <ReadDraft d={p} />
            </div>
          </div>
          <small>近似预览　·　实际效果请在公众号后台确认</small>
          <CopyBody key={p.v} d={p} cover={p.photos.find((photo) => photo.id === p.cover) ??
            (!p.cover ? item.master.photos.find((photo) => photo.id === item.master.cover) : undefined)} showBody={false} />
        </div>
        <aside className="checklist">
          <div className="line">
            <h2>预览与检查</h2>
            <small>手工交接</small>
          </div>
          <section>
            <strong className="rust">交付目标</strong>
            {!item.archived && <WeChatDraft key={item.seq} item={item} draft={p} kind="post" />}
            <div className="line">
              <b>
                {p.alias || '未填账号'}　{p.account}
              </b>
              <button onClick={() => edit('资料')}>修改</button>
            </div>
            <div className="line">
              <small>个人微信订阅号</small>
              <small>{display(p.plan)}</small>
            </div>
          </section>
          {problems.map((t) => (
            <div role="alert" key={t}>
              ！{t}
              {t !== '正在核对原图' && <button onClick={() => repair(t)}>去修正</button>}
            </div>
          ))}
          <section>
            <div className="line">
              <b>标题与摘要</b>
              <button onClick={() => edit('资料')} aria-label="修改摘要">
                <Icon name="edit" />
              </button>
            </div>
            <strong>{p.title}</strong>
            <p className="muted">{p.summary || '未填写摘要'}</p>
            <div className="line">
              <b>封面与插图顺序</b>
              <button onClick={() => edit('图片')}>调整</button>
            </div>
            <Order d={p} />
          </section>
          {p.approved ? (
            <section>
              <strong>
                已确认 v{p.v} · {display(local(p.approved))}
              </strong>
              <p>已核对事实与素材权利。编辑后需重新确认。</p>
              {dispute ? (
                <button className="primary block" onClick={() => route('record', dispute.id)}>
                  核查补登冲突
                </button>
              ) : lockedRecord ? (
                <button className="primary block" onClick={() => route('record', r.id)}>
                  {nextStep(r)}
                </button>
              ) : repeat ? (
                <button className="primary block" onClick={() => route('record', published.id)}>
                  查看已经发布的记录
                </button>
              ) : r?.v === p.v ? (
                <button className="primary block" onClick={() => route('record', r.id)}>
                  查看交接记录
                </button>
              ) : (
                <button
                  className="primary block"
                  disabled={!!problems.length}
                  onClick={() => M('核对交接材料')}
                >
                  准备材料
                </button>
              )}
            </section>
          ) : (
            <>
              <section>
                <b>本人核对</b>
                <Check label="已核实文中的事实、数字和引语" value={facts} set={F} />
                <Check label="已确认封面与配图的使用权" value={rights} set={R} />
              </section>
              <section>
                <strong>确认后保留本版快照</strong>
                <p>仅确认此稿，不会上传或发布。平台限制请在后台核对。</p>
                {(!facts || !rights || !!problems.length) && <small>请修正缺项并完成两项核对。</small>}
                <button
                  className="primary block"
                  disabled={!facts || !rights || !!problems.length || busy}
                  onClick={() => act('approve')}
                >
                  确认此版本
                </button>
              </section>
            </>
          )}
          {!modal && alert}
        </aside>
      </div>
      {modal === '历史' && (
        <Modal title="历次订阅号稿" close={modalClose}>
          {previous.map((m) => (
            <details key={m.v}>
              <summary>
                v{m.v} · {m.approved ? '已确认' : '草稿'} · {m.alias} / {m.account} · {m.title}
              </summary>
              <p>
                {m.summary} · {display(m.plan)}
              </p>
              <Order d={m} />
              <ReadDraft d={m} />
            </details>
          ))}
        </Modal>
      )}
      {modal === '核对交接材料' && (
        <Modal title={modal} close={modalClose}>
          <b>
            个人微信订阅号 · {p.alias} / {p.account} · v{p.v}
          </b>
          <p>
            {p.title} · {display(p.plan)}
          </p>
          <p>{p.summary}</p>
          <Order d={p} />
          <p className="warn">原图可能含拍摄位置等元数据。本人自行粘贴、上传并核对最终排版。</p>
          {r && r.v !== p.v && (
            <p>
              将重新关联交付，旧版 v{r.v}「{r.title}」的定位信息仅保留在历史。
            </p>
          )}
          {r?.failed && <Field label="上次失败后的修正" value={fix} set={G} />}
          <Check label="本人已核对目标与图文，同意取用这些材料" value={ok} set={K} />
          {alert}
          <button className="primary block" disabled={!ok || busy} onClick={() => act('consent')}>
            同意并进入取用
          </button>
        </Modal>
      )}
    </div>
  )
}
