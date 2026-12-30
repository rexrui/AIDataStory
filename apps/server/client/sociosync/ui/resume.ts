import { useLayoutEffect, type MutableRefObject } from 'react'
import { Selection, TextSelection } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import type { Item } from '../model.ts'
import type { View } from './rich.tsx'

// Keep numeric positions only, scoped to this tab, draft and revision. Never cache text or note content.
type Place = { version: number; selection: unknown; top: number }
const places = new Map<string, Place>()
const key = (id: string) => 'sociosync-place-' + id
function read(id: string): Place | undefined {
  const current = places.get(id)
  if (current) return current
  try {
    return JSON.parse(sessionStorage.getItem(key(id)) || 'null')
  } catch {
    return undefined
  }
}
function store(id: string, place: Place) {
  places.set(id, place)
  try {
    sessionStorage.setItem(key(id), JSON.stringify(place))
  } catch {
    /* memory remains available */
  }
}
function reveal(v: EditorView, pane: HTMLElement) {
  const box = pane.getBoundingClientRect()
  const viewport = window.visualViewport
  const start = Math.max(box.top, viewport?.offsetTop ?? 0)
  const end = Math.min(box.bottom, viewport ? viewport.offsetTop + viewport.height : innerHeight)
  if (end <= start) return
  const { head, empty } = v.state.selection
  // Empty paragraphs and collapsed DOM ranges can have a zero-height bounding box.
  const caret = v.coordsAtPos(head)
  const sel = getSelection()
  const range =
    !empty && sel?.rangeCount && v.dom.contains(sel.focusNode)
      ? sel.getRangeAt(0).getBoundingClientRect()
      : null
  const pad = Math.min(32, (end - start) / 6)
  const rect = range && range.height && range.height <= end - start - pad * 2 ? range : caret
  if (rect.top < start + pad || rect.bottom > end - pad) {
    pane.scrollTop += Math.round((rect.top + rect.bottom - start - end) / 2)
  }
}

const activeViews = new WeakMap<EditorView, () => void>()
export function stopFollowing(v: EditorView) {
  activeViews.get(v)?.()
}

// Insertion and reopening can focus the correct position before the images above it have a size.
export function followSelection(v: EditorView, afterInsert = false) {
  stopFollowing(v)
  const pane = v.dom.closest<HTMLElement>('.scroll')!
  if (!pane) return () => {}
  const starting = v.state

  let active = true,
    frame = 0,
    settling = afterInsert,
    steady = 0
  const article = v.dom.closest('article')!
  const resize = new ResizeObserver(align)
  const controller = new AbortController()
  function stop() {
    active = false
    cancelAnimationFrame(frame)
    resize.disconnect()
    controller.abort()
    if (activeViews.get(v) === stop) activeViews.delete(v)
  }
  function align() {
    if (!active) return
    if (v.isDestroyed || !v.dom.isConnected || !v.hasFocus() || v.composing || v.state !== starting)
      return stop()
    reveal(v, pane)
    expected = pane.scrollTop
    extent = pane.scrollHeight
  }
  // Align before typing, then recheck after native focus, wrapping, font and image layout.
  // A late callback may scroll only this view; it never reapplies a selection or steals focus.
  for (const event of [
    'pointerdown',
    'wheel',
    'touchstart',
    'keydown',
    'beforeinput',
    'compositionstart',
    'focusout',
  ]) {
    window.addEventListener(event, stop, { capture: true, passive: true, signal: controller.signal })
  }
  window.addEventListener(
    'pointermove',
    (event) => {
      if (event.buttons) stop()
    },
    { capture: true, passive: true, signal: controller.signal },
  )
  activeViews.set(v, stop)
  // Scrollbar drags may bypass pointerdown. Ignore our own scroll and layout anchoring.
  let expected = pane.scrollTop,
    extent = pane.scrollHeight
  pane.addEventListener(
    'scroll',
    () => {
      if (pane.scrollTop === expected || extent !== pane.scrollHeight) return
      if (!settling) return stop()
      steady = 0
      align()
    },
    { passive: true, signal: controller.signal },
  )
  v.dom.addEventListener('load', align, { capture: true, signal: controller.signal })
  for (const figure of v.dom.querySelectorAll('figure')) resize.observe(figure)
  resize.observe(article)
  resize.observe(pane)
  window.visualViewport?.addEventListener('resize', align, { signal: controller.signal })
  align()
  // Chromium may finish a previous End-key scroll after the click, even after scrollend.
  // Until two still frames, follow that motion. Any new input above takes priority.
  function settle() {
    if (!active) return
    if (pane.scrollTop !== expected) steady = 0
    align()
    if (++steady >= 2) settling = false
    else if (active) frame = requestAnimationFrame(settle)
  }
  frame = requestAnimationFrame(settle)
  return stop
}

export function useResume(view: View, saved: MutableRefObject<Item>, linked: boolean, reset: number) {
  useLayoutEffect(() => {
    const v = view.current,
      pane = v?.dom.closest<HTMLElement>('.scroll')
    if (!linked || !v || !pane) return
    const { id, master } = saved.current
    const last = read(id)
    if (last?.version === master.v && Number.isFinite(last.top)) {
      try {
        const selection = Selection.fromJSON(v.state.doc, last.selection)
        if (selection instanceof TextSelection) {
          v.dispatch(v.state.tr.setSelection(selection))
          pane.scrollTop = last.top
        }
      } catch {
        /* A stale bookmark must never prevent opening a draft. */
      }
    }
    v.focus()
    const stop = followSelection(v)
    const remember = () => {
      if (v.composing || view.current !== v) return
      const current = saved.current.master
      if (JSON.stringify(v.state.doc.toJSON()) !== JSON.stringify(current.body)) return
      store(id, { version: current.v, selection: v.state.selection.toJSON(), top: pane.scrollTop })
    }
    window.addEventListener('pagehide', remember)
    return () => {
      stop()
      window.removeEventListener('pagehide', remember)
      remember()
    }
  }, [linked, reset])
}
