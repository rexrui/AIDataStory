// The mounted editor can outlive its login, but requests cannot cross that boundary.
let token = ''
let lifetime = new AbortController()
let recovery: AbortController | undefined
let protect: (() => boolean) | undefined
let clearImages = () => {}

export function protectDraft(check: () => boolean) {
  protect = check
  return () => {
    if (protect === check) protect = undefined
  }
}

export const suspended = () => lifetime.signal.aborted

export function currentSession() {
  lifetime.signal.throwIfAborted()
  return { token, signal: lifetime.signal }
}

async function probe(csrf: string, signal: AbortSignal) {
  const response = await fetch('api/session', {
    method: 'POST',
    headers: { 'X-CSRF-Token': csrf },
    redirect: 'error',
    signal,
  })
  signal.throwIfAborted()
  return response
}

export function expire() {
  recovery?.abort()
  if (lifetime.signal.aborted) return
  const keep = protect?.()
  lifetime.abort()
  clearImages()
  const root = document.getElementById('root')!
  const dialogs = Array.from(root.querySelectorAll<HTMLDialogElement>('dialog[open]'))
  for (const dialog of dialogs) dialog.close()
  root.remove()
  if (!keep) {
    location.reload()
    return
  }

  const alert = document.createElement('div')
  alert.setAttribute('role', 'alert')
  alert.textContent = '登录状态已改变，未保存内容仅保留在此标签页。请在另一标签页登录原账号后重试。'
  const retry = document.createElement('button')
  retry.textContent = '重试'
  alert.append(retry)
  document.body.append(alert)
  retry.focus()
  retry.onclick = async () => {
    if (recovery || !alert.isConnected) return
    const attempt = new AbortController()
    recovery = attempt
    retry.disabled = true
    try {
      const response = await fetch('/assistant/bootstrap', {
        cache: 'no-store',
        redirect: 'error',
        signal: attempt.signal,
      })
      if (!response.ok) return
      const { account, csrf } = await response.json()
      const owner = document.querySelector<HTMLMetaElement>('meta[name="sociosync-owner"]')?.content
      if (!owner || account !== owner || !csrf) return
      // Verify the new CSRF against the live cookie again, even after a matching bootstrap.
      const verified = await probe(csrf, attempt.signal)
      if (!verified.ok || (await verified.json()).ok !== true) return
      attempt.signal.throwIfAborted()
      token = csrf
      lifetime = new AbortController()
      alert.replaceWith(root)
      for (const dialog of dialogs) if (dialog.isConnected) dialog.showModal()
      window.dispatchEvent(new Event('sociosync-restored'))
    } catch {
      // Offline, signed out or superseded: stay detached and allow another attempt.
    } finally {
      recovery = undefined
      retry.disabled = false
      if (alert.isConnected)
        alert.firstChild!.textContent =
          '未能验证原账号。请检查网络，并在另一标签页重新登录原账号后重试。关闭本页会丢失未保存内容。'
    }
  }
}

export function bindSession(value: string, clear: () => void) {
  token = value
  clearImages = clear
  const verify = async () => {
    if (lifetime.signal.aborted) {
      recovery?.abort()
      return
    }
    try {
      const r = await probe(token, lifetime.signal)
      if (r.status === 401 || r.status === 403) expire()
    } catch {
      /* Offline editors keep their unsaved work. */
    }
  }
  window.addEventListener('pagehide', () => {
    recovery?.abort()
    clearImages()
  })
  window.addEventListener('pageshow', (e) => {
    if (e.persisted) expire()
  })
  window.addEventListener('focus', verify)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void verify()
  })
  window.addEventListener('storage', (e) => {
    if (e.key === 'assistant:session-change') void verify()
  })
  if (typeof BroadcastChannel !== 'undefined') {
    const changes = new BroadcastChannel('assistant:session')
    changes.onmessage = verify
  }
}
