import { assetBlob, sharedImage, animations, clearImages } from './images.ts'
export { assetBlob }
import React, { useRef, useLayoutEffect } from 'react'
import type { Item, Action, Entry } from '../model.ts'
import { bindSession, currentSession, expire, suspended } from './session.ts'
// A single observer gives the top row priority even when the browser batches entries out of order.
const visible = new WeakMap<Element, () => void>()
const observer = new IntersectionObserver((entries) => {
  entries.sort(
    (a, b) =>
      a.boundingClientRect.top - b.boundingClientRect.top ||
      a.boundingClientRect.left - b.boundingClientRect.left,
  )
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting) continue
    observer.unobserve(target)
    visible.get(target)?.()
    visible.delete(target)
  }
})
const ratios = new Map<string, string>()
export const imageRatio = (hash: string) => ratios.get(hash)
export function loadImage(
  img: HTMLImageElement,
  hash: string,
  measured?: (ratio: string) => void,
  thumb = false,
) {
  let stop = observe()
  function restore() {
    stop()
    stop = observe()
  }
  window.addEventListener('sociosync-restored', restore)
  return () => {
    window.removeEventListener('sociosync-restored', restore)
    stop()
  }
  function observe() {
    if (suspended()) return () => {}
    const controller = new AbortController()
    const lifetime = currentSession().signal
    let url = ''
    const key = crypto.randomUUID()
    img.dataset.ticket = key
    visible.set(img, () => {
      void show((thumb ? '480/' : '1200/') + hash)
    })
    observer.observe(img)
    function show(keyPath: string): Promise<void> {
      return sharedImage(keyPath, controller.signal)
        .then((b) => {
          if (!controller.signal.aborted && img.dataset.ticket === key) {
            if (url) URL.revokeObjectURL(url)
            url = URL.createObjectURL(b)
            img.addEventListener(
              'load',
              () => {
                const { naturalWidth: w, naturalHeight: h } = img
                if (img.dataset.ticket !== key || img.currentSrc !== url || !w || !h) return
                const ratio = w + ' / ' + h
                ratios.set(hash, ratio)
                if (ratios.size > 256) ratios.delete(ratios.keys().next().value!)
                measured?.(ratio)
                if (!thumb && animations.has(b)) void show(hash)
              },
              { once: true, signal: controller.signal },
            )
            img.src = url
          }
        })
        .catch((error) => {
          if (controller.signal.aborted || url) return
          if (keyPath !== hash && ![401, 403, 404].includes(error.status)) return show(hash)
          if (!controller.signal.aborted && img.dataset.ticket === key) img.dispatchEvent(new Event('error'))
        })
    }
    lifetime.addEventListener('abort', dispose, { once: true })
    return dispose
    function dispose() {
      lifetime.removeEventListener('abort', dispose)
      observer.unobserve(img)
      visible.delete(img)
      controller.abort()
      if (url) URL.revokeObjectURL(url)
      img.removeAttribute('src')
    }
  }
}
export function Picture({
  hash,
  thumb,
  ...props
}: React.ImgHTMLAttributes<HTMLImageElement> & { hash: string; thumb?: boolean }) {
  const ref = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => loadImage(ref.current!, hash, undefined, thumb), [hash, thumb])
  return <img ref={ref} {...props} />
}
export async function api<T>(url: string, data: unknown = {}): Promise<T> {
  const { token: csrf, signal } = currentSession()
  const file = data instanceof File
  const r = await fetch('api/' + url, {
    method: 'POST',
    signal,
    redirect: 'error',
    credentials: 'same-origin',
    headers: { 'X-CSRF-Token': csrf, 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
    body: file ? data : JSON.stringify(data),
  })
  signal.throwIfAborted()
  if (!r.ok) {
    if (r.status === 401 || r.status === 403) expire()
    const e = (await r.json().catch(() => null))?.error
    signal.throwIfAborted()
    throw Object.assign(Error(e?.message || '会话或权限已改变，请先备份未保存的文字并重新登录'), {
      status: r.status,
      definitive: r.status < 500,
      field: e?.field,
    })
  }
  const result = url === 'package' ? await r.blob() : await r.json()
  signal.throwIfAborted()
  return url === 'upload' ? result.hash : result
}
export async function start() {
  const csrf = document.querySelector<HTMLMetaElement>('meta[name="csrf"]')!.content
  bindSession(csrf, clearImages)
  const id = new URLSearchParams(location.search).get('work')
  const [first, items] = await Promise.all([
    api<import('../../../src/sociosync/card.ts').Card[]>('cards', { first: true }),
    id
      ? api<Item>('get', { id })
          .then((item) => [item])
          .catch((error) => {
            if ([404, 409].includes(error.status)) return []
            throw error
          })
      : Promise.resolve([]),
  ])
  return { first, items }
}
export const historyOf = (item: Item) => api<Entry[]>('history', { id: item.id })
// Retry the exact original command only when the server has no evidence of it.
export function mutation(item: Item | undefined, op: string, args: Partial<Action> = {}) {
  const payload = structuredClone({
    id: item?.id ?? crypto.randomUUID(),
    base: item?.seq ?? 0,
    key: crypto.randomUUID(),
    op,
    ...args,
  })
  let unknown = false
  return {
    async run(): Promise<Item> {
      if (unknown) {
        const found = await api<Item | null>('resolve', { id: payload.id, key: payload.key })
        if (found) return found
      }
      unknown = true
      return api<Item>('command', payload)
    },
  }
}
export const command = (item: Item | undefined, op: string, args: Partial<Action> = {}) =>
  api<Item>('command', {
    id: item?.id ?? crypto.randomUUID(),
    base: item?.seq ?? 0,
    key: crypto.randomUUID(),
    op,
    ...args,
  })
export const paths: Record<string, string> = {
  home: 'M3 11 12 3l9 8v10h-6v-7H9v7H3Z',
  book: 'M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5q-5-2-10 1v15',
  calendar: 'M4 5h16v16H4z M4 10h16 M8 3v4m8-4v4M8 14h2m4 0h2m-8 3h2',
  chart: 'M4 20V9 M12 20V3 M20 20V12',
  records: 'M4 4h16v16H4z M8 8h8m-8 4h8m-8 4h4',
  plus: 'M12 4v16M4 12h16',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l4 2',
  image: 'M3 4h18v16H3zM3 17l5-5 4 4 4-5 5 6M8 8h1',
  history: 'M3 12a9 9 0 1 0 2-6L3 9m0-5v5h5m4-2v5l3 2',
  close: 'M6 6l12 12M6 18 18 6',
  undo: 'M8 5 3 10l5 5M3 10h11q7 0 6 9',
  redo: 'M16 5l5 5-5 5m5-5H10q-7 0-6 9',
  check: 'M4 12l5 5L20 6',
  menu: 'M3 6h18M3 12h18M3 18h18',
  save: 'M4 3h13l4 4v14H4z M8 3v6h8V3 M8 21v-8h9v8',
  panel: 'M3 4h18v16H3z M14 4v16',
  back: 'M20 12H4m7-7-7 7 7 7',
  settings: 'M4 7h8m4 0h4M4 17h3m4 0h9M12 5h4v4h-4zM7 15h4v4H7z',
  archive: 'M3 4h18v5H3z M5 9v11h14V9m-9 4h4',
  edit: 'm4 16 12-12 4 4L8 20H4zm10-10 4 4',
}
export function Icon({ name }: { name: string }) {
  return (
    <svg
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinejoin="round"
      strokeLinecap="round"
      aria-hidden
    >
      <path d={paths[name]} />
    </svg>
  )
}
export function Modal({
  title,
  close,
  children,
  kind = '',
}: {
  title: string
  close: () => void
  children: React.ReactNode
  kind?: string
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const d = ref.current!,
      origin = document.activeElement as HTMLElement | null
    d.showModal()
    d.querySelector<HTMLInputElement>('#linkedTitle')?.focus()
    return () => {
      d.close()
      if (origin?.isConnected) origin.focus({ preventScroll: true })
    }
  }, [])
  function trap(e: React.KeyboardEvent<HTMLDialogElement>) {
    if (e.key !== 'Tab' || (e.target instanceof Element && e.target.closest('dialog') !== e.currentTarget))
      return
    const tabs = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>(
        'button,input,textarea,select,summary,[tabindex],a[href]',
      ),
    ).filter(
      (el) =>
        el.tabIndex >= 0 &&
        !el.matches(':disabled') &&
        el.getClientRects().length &&
        getComputedStyle(el).visibility === 'visible',
    )
    const first = tabs[0],
      last = tabs.at(-1)
    if (first && last && (e.shiftKey ? document.activeElement === first : document.activeElement === last)) {
      e.preventDefault()
      ;(e.shiftKey ? last : first).focus()
    }
  }
  return (
    <dialog
      onKeyDown={trap}
      ref={ref}
      aria-label={title}
      className={kind}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
    >
      <header>
        <strong>{title}</strong>
        <button aria-label="返回检查并关闭" onClick={close}>
          <Icon name="close" />
        </button>
      </header>
      {children}
    </dialog>
  )
}
export function Field({
  label,
  value,
  set,
  type = 'text',
  hint = '',
  id,
  errorId,
  readOnly,
}: {
  label: string
  value: string
  set: (s: string) => void
  type?: string
  hint?: string
  id?: string
  errorId?: string
  readOnly?: boolean
}) {
  return (
    <label>
      {label}
      <input
        id={id}
        type={type}
        value={value}
        placeholder={hint}
        readOnly={readOnly}
        aria-invalid={errorId ? true : undefined}
        aria-describedby={errorId}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  )
}
export const message = (e: unknown) =>
  e instanceof Error && !/fetch/i.test(e.message) ? e.message : '无法连接云端服务，请检查后重试'
export type EditProps = {
  reviewReturn: 'master' | 'unavailable' | ''
  returnChild: string
  visit: (id: string, mode: string, rid?: string) => void
  derive: (origin: import('../model.ts').ReviewLink) => void
  origin: string
  mode: string
  route: (mode: string, rid?: string) => void
  rid: string
  item: Item
  all: Item[]
  update: (item: Item) => void
  back: () => void
  guard: React.MutableRefObject<null | (() => Promise<boolean>)>
}
