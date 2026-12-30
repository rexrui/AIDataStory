import test from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { Displays } from '../dist/sociosync/display.js'
import { sharedImage } from '../client/sociosync/ui/images.ts'

test('display variants are bounded, owner-scoped, coalesced and rebuilt after eviction or restart', async () => {
  const bytes = await sharp({ create: { width: 1600, height: 900, channels: 3, background: 'blue' } })
    .png()
    .toBuffer()
  let reads = 0
  const read = async () => {
    reads++
    return bytes
  }
  const pool = new Displays()
  const get = (cache, owner = 'A', size = 480) => cache.get(owner, 'photo', size, read)
  const [a, b] = await Promise.all([get(pool), get(pool)])
  assert.equal(a, b)
  assert.equal(await get(pool), a)
  assert.equal(reads, 1)
  assert.equal((await sharp(a.bytes).metadata()).width, 480)
  assert.equal((await sharp((await get(pool, 'A', 1200)).bytes).metadata()).width, 1200)
  await get(pool, 'B')
  await get(new Displays())
  assert.equal(reads, 4)
  const tiny = new Displays(1)
  await get(tiny)
  await get(tiny)
  assert.equal(reads, 6)
  const upload = new Displays()
  upload.warm('A', 'photo', bytes)
  await Promise.all([get(upload), get(upload, 'A', 1200)])
  assert.equal(reads, 6)
})

test('slow storage has bounded parallelism and backpressure, failed jobs release slots', async () => {
  const cache = new Displays()
  let active = 0,
    peak = 0
  const jobs = Array.from({ length: 24 }, (_, i) =>
    cache.get('A', String(i), 480, async () => {
      peak = Math.max(peak, ++active)
      await new Promise(setImmediate)
      active--
      throw Error('storage unavailable')
    }),
  )
  await assert.rejects(
    cache.get('A', '25', 480, async () => Buffer.alloc(0)),
    { statusCode: 503 },
  )
  assert.ok((await Promise.allSettled(jobs)).every((job) => job.status === 'rejected'))
  assert.equal(peak, 3)
  await assert.rejects(
    cache.get('A', '0', 480, async () => {
      throw Error('retry')
    }),
    /retry/,
  )
})

test('unmounting a thumbnail does not abort the same read for a second consumer', async (t) => {
  const fetch = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(url, 'api/display/480/demo')
    await new Promise(setImmediate)
    opts.signal.throwIfAborted()
    return new Response('image')
  })
  const a = new AbortController(),
    b = new AbortController()
  const first = sharedImage('480/demo', a.signal)
  const second = sharedImage('480/demo', b.signal)
  a.abort()
  assert.equal(await first, await second)
  assert.equal(await sharedImage('480/demo', b.signal), await second)
  assert.equal(fetch.mock.callCount(), 1)
})
