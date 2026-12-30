import React, { useLayoutEffect, useState } from 'react'
import { Selection } from 'prosemirror-state'
import type { Draft } from '../model.ts'
import type { View } from './rich.tsx'

type Entry = { index: number; label: string }
type Section = Entry & { children: Entry[] }

export function contents(draft: Draft): Section[] {
  const sections: Section[] = []
  const blocks = draft.body.content.map((block, index) => ({
    index,
    label:
      block.content
        ?.map((part) => part.text)
        .join('')
        .trim() ?? '',
    type: block.type,
  }))
  const chapter = (entry: (typeof blocks)[number]) =>
    /^(?:开篇|最后|尾声|参考资料)(?=$|[\s　:：—-])/.test(entry.label) ||
    (entry.type === 'heading' &&
      /^(?:[0-9]+(?=[\s　.．、:：—-]|$)|第[0-9一二三四五六七八九十百千零〇]+章)/.test(entry.label))
  const hierarchical = blocks.some(chapter)
  let section: Section | undefined
  for (const entry of blocks) {
    const { index, label, type } = entry
    if (!label && type !== 'picture') continue
    if (chapter(entry) || (type === 'heading' && (!hierarchical || !section))) {
      section = { index, label, children: [] }
      sections.push(section)
    } else if (!section) {
      section = { index, label: '开篇', children: [] }
      sections.push(section)
    } else if (type === 'heading') {
      section.children.push({ index, label })
    }
  }
  return sections
}

export function Outline({ draft, view, hide }: { draft: Draft; view: View; hide: () => void }) {
  const sections = contents(draft)
  const entries = sections.flatMap((s) => [s, ...s.children])
  const [active, setActive] = useState(-1)
  const [closed, setClosed] = useState<Set<number>>(new Set())
  useLayoutEffect(() => {
    const editor = view.current
    const scroll = editor?.dom.closest('.scroll')
    if (!editor || !scroll) return
    const indexed = new Set(entries.map((e) => e.index))
    const update = () => {
      const top = scroll.getBoundingClientRect().top + 48
      let current = entries[0]?.index ?? -1
      editor.state.doc.forEach((_node, pos, index) => {
        if (!indexed.has(index)) return
        const node = editor.nodeDOM(pos)
        if (node instanceof HTMLElement && node.getBoundingClientRect().top <= top) current = index
      })
      setActive(current)
    }
    const observer = new ResizeObserver(update)
    observer.observe(editor.dom)
    scroll.addEventListener('scroll', update, { passive: true })
    update()
    return () => {
      observer.disconnect()
      scroll.removeEventListener('scroll', update)
    }
  }, [draft.body, view])
  function jump(index: number) {
    const editor = view.current
    if (!editor || editor.composing) return
    editor.state.doc.forEach((_node, pos, i) => {
      if (i !== index) return
      hide()
      editor.dispatch(editor.state.tr.setSelection(Selection.near(editor.state.doc.resolve(pos + 1))))
      editor.focus()
      const node = editor.nodeDOM(pos)
      if (node instanceof HTMLElement) node.scrollIntoView({ block: 'start' })
      setActive(index)
    })
  }
  const link = (e: Entry, current: boolean) => (
    <button aria-current={current ? 'location' : undefined} onClick={() => jump(e.index)}>
      {e.label}
    </button>
  )
  return sections.length ? (
    <ol className="live-outline" aria-label="正文目录">
      {sections.map((s) => (
        <li key={s.index}>
          <div>
            {link(
              s,
              active === s.index || (closed.has(s.index) && s.children.some((e) => e.index === active)),
            )}
            {!!s.children.length && (
              <button
                aria-label={(closed.has(s.index) ? '展开 ' : '折叠 ') + s.label}
                aria-expanded={!closed.has(s.index)}
                onClick={() =>
                  setClosed((old) => {
                    const next = new Set(old)
                    if (next.has(s.index)) next.delete(s.index)
                    else next.add(s.index)
                    return next
                  })
                }
              >
                {closed.has(s.index) ? '＋' : '−'}
              </button>
            )}
          </div>
          {!!s.children.length && !closed.has(s.index) && (
            <ol>
              {s.children.map((e) => (
                <li key={e.index}>{link(e, active === e.index && e.index !== s.index)}</li>
              ))}
            </ol>
          )}
        </li>
      ))}
    </ol>
  ) : (
    <p className="muted">正文为空，开始写作后会生成目录。</p>
  )
}
