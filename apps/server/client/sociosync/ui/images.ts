// Limit display reads through body completion, including GIF upgrades.
const pending = new Set<() => void>()
let active = 0

function acquire(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const cancel = () => {
      pending.delete(begin)
      reject(signal.reason)
    }
    const begin = () => {
      pending.delete(begin)
      signal.removeEventListener('abort', cancel)
      active++
      resolve()
    }
    if (signal.aborted) cancel()
    else if (active < 3) begin()
    else {
      pending.add(begin)
      signal.addEventListener('abort', cancel, { once: true })
    }
  })
}

async function assetResponse(hash: string, signal?: AbortSignal) {
  const response = await fetch(/^(480|1200)\//.test(hash) ? 'api/display/' + hash : 'api/asset/' + hash, {
    headers: session ? { 'X-CSRF-Token': session } : {},
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal,
  })
  if (!response.ok) {
    await response.body?.cancel()
    if (session && [401, 403].includes(response.status)) expire()
    throw Object.assign(Error('原图无法读取'), { status: response.status })
  }
  return response
}

export async function assetBlob(hash: string, signal?: AbortSignal) {
  return (await assetResponse(hash, signal)).blob()
}

export async function displayBlob(hash: string, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    await acquire(signal)
    const request = new AbortController()
    const abort = () => request.abort()
    signal.addEventListener('abort', abort, { once: true })
    // Bound header wait and each idle gap independently of total transfer time.
    let timer = setTimeout(abort, 25000)
    const resetIdle = () => {
      clearTimeout(timer)
      timer = setTimeout(abort, 25000)
    }
    try {
      signal.throwIfAborted()
      const response = await assetResponse(hash, request.signal)
      if (!response.body) return await response.blob()
      resetIdle()
      const body = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            if (chunk.byteLength) resetIdle()
            controller.enqueue(chunk)
          },
        }),
        { signal: request.signal },
      )
      const blob = await new Response(body, { headers: response.headers }).blob()
      if (response.headers.get('x-sociosync-gif') === '1') animations.add(blob)
      return blob
    } catch (error) {
      const status = (error as { status?: number }).status
      if (signal.aborted || attempt || !(request.signal.aborted || [502, 503, 504].includes(status ?? 0)))
        throw error
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      active--
      pending.values().next().value?.()
    }
    // Retry behind other images, never hold a slot during backoff.
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

export const animations = new WeakSet<Blob>()
let session = ''
const cache = new Map<string, Blob>()
let used = 0
type Job = { controller: AbortController; readers: number; result: Promise<Blob> }
const jobs = new Map<string, Job>()

function clearImages() {
  for (const job of jobs.values()) job.controller.abort()
  jobs.clear()
  cache.clear()
  used = 0
}

export function expire() {
  clearImages()
  document.body.replaceChildren()
  location.reload()
}

export function bindSession(value: string) {
  session = value
  const verify = async () => {
    try {
      const r = await fetch('api/session', {
        method: 'POST',
        headers: { 'X-CSRF-Token': session },
        redirect: 'error',
      })
      if (r.status === 401 || r.status === 403) expire()
    } catch {
      /* Offline editors keep their unsaved work. */
    }
  }
  window.addEventListener('pagehide', clearImages)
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

// A document belongs to exactly one server session. URLs remain node-local.
export function sharedImage(key: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const hit = cache.get(key)
  if (hit) {
    cache.delete(key)
    cache.set(key, hit)
    return Promise.resolve(hit)
  }
  let job = jobs.get(key)
  if (!job) {
    const controller = new AbortController()
    const result = displayBlob(key, controller.signal)
      .then((blob) => {
        controller.signal.throwIfAborted()
        cache.set(key, blob)
        used += blob.size
        while (cache.size > 64 || used > 16 * 1024 * 1024) {
          const first = cache.keys().next().value!
          used -= cache.get(first)!.size
          cache.delete(first)
        }
        return blob
      })
      .finally(() => {
        if (jobs.get(key)?.controller === controller) jobs.delete(key)
      })
    job = { controller, result, readers: 0 }
    jobs.set(key, job)
  }
  job.readers++
  const release = () => {
    if (--job.readers === 0 && jobs.get(key) === job) {
      jobs.delete(key)
      job.controller.abort()
    }
  }
  signal.addEventListener('abort', release, { once: true })
  return job.result.finally(() => signal.removeEventListener('abort', release))
}
