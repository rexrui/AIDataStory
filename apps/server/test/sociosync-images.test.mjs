import test from 'node:test'
import assert from 'node:assert/strict'
import { displayBlob } from '../client/sociosync/ui/images.ts'

test('SocioSync display reads bound concurrency through body completion and skip cancelled entries', async t => {
  const release = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(options.cache, 'no-store')
    assert.equal(options.credentials, 'same-origin')
    return { ok: true, blob: () => new Promise(resolve => release.push(() => resolve(url))) }
  })
  const controllers = Array.from({ length: 5 }, () => new AbortController())
  const jobs = controllers.map((c, i) => displayBlob(String(i), c.signal))
  await new Promise(setImmediate)
  assert.equal(release.length, 3)
  controllers[3].abort()
  await assert.rejects(jobs[3], { name: 'AbortError' })
  release.shift()()
  assert.equal(await jobs[0], 'api/asset/0')
  await new Promise(setImmediate)
  assert.equal(release.length, 3)
  release.forEach(finish => finish())
  assert.equal(await jobs[4], 'api/asset/4')
  await Promise.all(jobs.slice(1, 3))
})

test('only one retry for gateway errors, none for access failures or unmount', async t => {
  const counts = {}
  t.mock.method(globalThis, 'fetch', async url => {
    const key = url.split('/').pop()
    counts[key] = (counts[key] ?? 0) + 1
    if (key === 'gif' && counts[key] === 2) return new Response('GIF89a')
    return new Response(null, { status: Number(key) || 504 })
  })
  const c = new AbortController()
  const read = key => displayBlob(key, c.signal)
  const gif = read('gif'), failed = assert.rejects(read('504'), { status: 504 })
  await assert.rejects(read('404'), { status: 404 })
  await assert.rejects(read('403'), { status: 403 })
  const cancelled = new AbortController()
  const aborted = assert.rejects(displayBlob('cancel', cancelled.signal), { name: 'AbortError' })
  await new Promise(setImmediate)
  cancelled.abort()
  await Promise.all([failed, aborted])
  assert.equal(await (await gif).text(), 'GIF89a')
  assert.deepEqual(counts, { gif: 2, 504: 2, 404: 1, 403: 1, cancel: 1 })
})

test('a stalled image releases its slot and stops after two timed attempts', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const fetch = t.mock.method(globalThis, 'fetch', (_, { signal }) =>
    new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
  )
  const result = assert.rejects(displayBlob('slow', new AbortController().signal), { name: 'AbortError' })
  for (const ms of [25000, 500, 25000]) {
    await new Promise(setImmediate)
    t.mock.timers.tick(ms)
  }
  await result
  assert.equal(fetch.mock.callCount(), 2)
})
