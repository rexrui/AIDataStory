import React, { useLayoutEffect, useRef } from 'react'
import { EditorView } from 'prosemirror-view'
import type { Node as DocNode } from 'prosemirror-model'
import { EditorState, Selection, TextSelection, type Command } from 'prosemirror-state'
import { baseKeymap, toggleMark, setBlockType } from 'prosemirror-commands'
import { history, undo, redo, closeHistory, isHistoryTransaction } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import { schema, type Body, type Draft, type Photo } from '../model.ts'
import { followSelection, stopFollowing } from './resume.ts'
import { Icon, imageRatio, loadImage } from './common.tsx'
export type View = React.MutableRefObject<EditorView | null>
// ProseMirror defaults to a node selection when a document begins with an image.
// Only automatic entry should choose a caret. An explicit click on an image still selects it.
function textEntry(v: EditorView) {
  if (v.state.selection instanceof TextSelection) return
  const tr = v.state.tr
  let caret = Selection.findFrom(tr.doc.resolve(0), 1, true)
  if (!caret) {
    tr.insert(0, schema.nodes.paragraph.create())
    tr.setMeta('entryParagraph', true).setMeta('addToHistory', false)
    caret = TextSelection.create(tr.doc, 1)
  }
  v.dispatch(tr.setSelection(caret))
}
export function focusBody(v: EditorView) {
  if (v.composing) return
  textEntry(v)
  v.focus()
  followSelection(v)
}
export function Rich({ draft, onChange, view }: { draft: Draft; onChange: (b: Body) => void; view: View }) {
  const el = useRef<HTMLDivElement>(null)
  const change = useRef(onChange)
  change.current = onChange
  const photos = useRef(draft.photos)
  photos.current = draft.photos
  useLayoutEffect(() => {
    let temporary: DocNode | null = null
    // On a cold open the intrinsic ratios may still be unknown. Allow initial sizing
    // only until the author takes control. Never move a selection to compensate.
    const initial = new AbortController()
    const freeze = () => initial.abort()
    for (const event of ['pointerdown', 'wheel', 'scroll', 'keydown', 'beforeinput', 'compositionstart'])
      window.addEventListener(event, freeze, { capture: true, passive: true, signal: initial.signal })
    const v = new EditorView(el.current!, {
      state: EditorState.create({
        schema,
        doc: schema.nodeFromJSON(draft.body),
        plugins: [
          history(),
          keymap({
            'Ctrl-z': undo,
            'Mod-z': undo,
            'Shift-Mod-z': redo,
            'Mod-y': redo,
            'Mod-b': toggleMark(schema.marks.strong),
          }),
          keymap(baseKeymap),
        ],
      }),
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': '正文',
        spellcheck: 'false',
        'data-placeholder': '写下第一段…',
      },
      handleDOMEvents: {
        paste: (v, e) => {
          e.preventDefault()
          v.pasteText(e.clipboardData?.getData('text/plain') || '')
          return true
        },
        drop: (_, e) => {
          e.preventDefault()
          return true
        },
      },
      nodeViews: {
        picture: (n) => {
          const dom = document.createElement('figure')
          dom.dataset.slot = n.attrs.slot
          paint(dom, photos.current, initial.signal)
          return { dom, destroy: () => cleanup.get(dom)?.(), ignoreMutation: () => true }
        },
      },
      dispatchTransaction(tr) {
        v.updateState(v.state.apply(tr))
        if (tr.getMeta('entryParagraph')) {
          temporary = v.state.doc.firstChild
          return
        }
        if (!tr.docChanged) return
        const body: Body = v.state.doc.toJSON()
        // Undo of the first input restores the editing position, not an extra saved paragraph.
        const first = v.state.doc.firstChild
        if (temporary && first && body.content.length > 1) {
          // History can reconstruct the empty node with a new identity.
          if (
            isHistoryTransaction(tr) &&
            first.eq(temporary) &&
            body.content.every((b, i) => !i || b.type === 'picture')
          )
            temporary = first
          if (first === temporary) body.content.shift()
        }
        change.current(body)
      },
    })
    textEntry(v)
    view.current = v
    return () => {
      freeze()
      stopFollowing(v)
      v.destroy()
      view.current = null
    }
  }, [])
  useLayoutEffect(() => {
    el.current?.querySelectorAll('figure').forEach((f) => paint(f, draft.photos))
  }, [draft.photos])
  return <div ref={el} className="prose" />
}
const cleanup = new WeakMap<HTMLElement, () => void>()
const painted = new WeakMap<HTMLElement, Photo>()
function paint(el: HTMLElement, photos: Photo[], initial?: AbortSignal) {
  const p = photos.find((p) => p.id === el.dataset.slot)
  // Autosave returns a fresh photos array. Keep decoded images in place instead of
  // collapsing the article and expanding it again on every save.
  const previous = painted.get(el)
  if (
    p &&
    previous?.hash === p.hash &&
    previous.name === p.name &&
    previous.caption === p.caption &&
    el.querySelector('img')
  )
    return
  cleanup.get(el)?.()
  painted.delete(el)
  if (p) painted.set(el, p)
  const frame = document.createElement('div'),
    img = document.createElement('img'),
    caption = document.createElement('figcaption')
  frame.className = 'editorImage'
  const previousRatio =
    previous?.hash === p?.hash && el.querySelector<HTMLElement>('.editorImage')?.style.aspectRatio
  const known = previousRatio || (p && imageRatio(p.hash))
  frame.style.aspectRatio = known || '16 / 9'
  frame.append(img)
  img.alt = p?.caption || p?.name || '插图'
  img.onerror = () => {
    img.replaceWith(document.createTextNode('无法读取 · 请在素材栏重新选择'))
  }
  if (p)
    cleanup.set(
      el,
      loadImage(img, p.hash, (ratio) => {
        if (
          !known &&
          initial &&
          !initial.aborted &&
          !el.parentElement?.contains(getSelection()?.focusNode ?? null)
        )
          frame.style.aspectRatio = ratio
      }),
    )
  caption.textContent = p?.caption || ''
  el.replaceChildren(frame, caption)
}
export function insert(v: EditorView, text?: string, slot?: string) {
  let tr = closeHistory(v.state.tr)
  if (!tr.selection.empty) tr.setSelection(Selection.near(tr.doc.resolve(tr.selection.to), 1))
  if (slot) {
    tr.replaceSelectionWith(schema.nodes.picture.create({ slot }))
    let after = 0
    tr.doc.forEach((n, pos) => {
      if (n.attrs.slot === slot) after = pos + n.nodeSize
    })
    if (after === tr.doc.content.size || tr.doc.nodeAt(after)?.type.name === 'picture')
      tr.insert(after, schema.nodes.paragraph.create())
    tr.setSelection(Selection.near(tr.doc.resolve(after), 1))
  } else if (text) tr.insertText(text)
  v.dispatch(tr.scrollIntoView())
  v.dispatch(closeHistory(v.state.tr))
  v.focus()
  if (slot) followSelection(v, true)
}
export function Toolbar({
  view,
  tab,
  save,
  focus,
  toggle,
}: {
  focus: boolean
  toggle: () => void
  view: View
  tab: (s: string) => void
  save: () => void
}) {
  function run(cmd: Command) {
    let v = view.current!
    cmd(v.state, v.dispatch, v)
    v.focus()
  }
  const tool = (label: string, icon: string, cmd: Command) => (
    <button aria-label={label} title={label} onClick={() => run(cmd)}>
      <Icon name={icon} />
    </button>
  )
  return (
    <div
      className="tools"
      role="group"
      aria-label="排版工具"
      onMouseDown={(e) => {
        if ((e.target as Element).closest('button')) e.preventDefault()
      }}
    >
      {tool('撤销', 'undo', undo)}
      {tool('重做', 'redo', redo)}
      <i />
      <select
        aria-label="段落样式"
        value=""
        onChange={(e) => run(setBlockType(schema.nodes[e.target.value]))}
      >
        <option value="" disabled>
          段落
        </option>
        <option value="paragraph">正文</option>
        <option value="heading">小标题</option>
        <option value="quote">引用</option>
      </select>
      <button title="加粗" aria-label="加粗" onClick={() => run(toggleMark(schema.marks.strong))}>
        <b>B</b>
      </button>
      <button
        className="secondary"
        title="斜体"
        aria-label="斜体"
        onClick={() => run(toggleMark(schema.marks.em))}
      >
        <em>I</em>
      </button>
      <i />
      <button aria-label="素材" onClick={() => tab('素材')}>
        <Icon name="image" />
        <span>图片</span>
      </button>
      <button className="secondary" onClick={() => tab('提纲')}>
        提纲
      </button>
      <button className="save" title="保存 ⌘ S" aria-label="保存" onClick={save}>
        <Icon name="save" />
        <span>保存</span>
      </button>
      <button className="secondary" onClick={toggle}>
        <Icon name="panel" />
        {focus ? '退出专注' : '专注写作'}
      </button>
    </div>
  )
}
