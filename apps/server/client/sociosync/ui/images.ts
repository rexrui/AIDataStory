// Limit display reads across covers, article bodies and editor nodes. No shared blobs or URLs.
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

export async function assetBlob(hash: string, signal?: AbortSignal) {
  const response = await fetch('api/asset/' + hash, {
    credentials: 'same-origin',
    redirect: 'error',
    cache: 'no-store',
    signal,
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw Object.assign(Error('原图无法读取'), { status: response.status })
  }
  return response.blob()
}

export async function displayBlob(hash: string, signal: AbortSignal) {
  for (let attempt = 0; ; attempt++) {
    await acquire(signal)
    const request = new AbortController()
    const abort = () => request.abort()
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(abort, 25000)
    try {
      signal.throwIfAborted()
      return await assetBlob(hash, request.signal)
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
