import sharp from 'sharp'
import { format } from './store.js'

type Display = { bytes: Buffer; gif: boolean }
type Size = 480 | 1200

// One pool per application. The caller must authorize the original before every lookup.
export class Displays {
  private cache = new Map<string, Display>()
  private jobs = new Map<string, Promise<Display>>()
  private waiting: (() => void)[] = []
  private used = 0
  private active = 0

  constructor(private budget = 32 * 1024 * 1024) {}

  async get(owner: string, hash: string, size: Size, source: () => Promise<Buffer>) {
    const key = [owner, hash, size].join('/')
    const hit = this.cache.get(key)
    if (hit) {
      this.cache.delete(key)
      this.cache.set(key, hit)
      return hit
    }
    const job = this.jobs.get(key)
    if (job) return job
    if (this.jobs.size >= 24) throw Object.assign(Error(), { statusCode: 503 })
    const work = this.render(source, size)
      .then((result) => {
        this.used += result.bytes.length
        this.cache.set(key, result)
        while (this.used > this.budget || this.cache.size > 256) {
          const oldest = this.cache.keys().next().value!
          this.used -= this.cache.get(oldest)!.bytes.length
          this.cache.delete(oldest)
        }
        return result
      })
      .finally(() => this.jobs.delete(key))
    this.jobs.set(key, work)
    return work
  }

  private async render(source: () => Promise<Buffer>, width: Size) {
    if (this.active >= 3) await new Promise<void>((resolve) => this.waiting.push(resolve))
    else this.active++
    try {
      const original = await source()
      const gif = format(original) === 'gif'
      const bytes = await sharp(original, { pages: 1, limitInputPixels: gif ? 64000000 : 32000000 })
        .rotate()
        .resize({ width, height: width * 3, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: width === 480 ? 74 : 83, effort: 2 })
        .toBuffer()
      return { bytes, gif }
    } finally {
      const next = this.waiting.shift()
      if (next) next()
      else this.active--
    }
  }

  warm(owner: string, hash: string, bytes: Buffer) {
    // Never queue upload buffers behind storage reads.
    for (const size of [480, 1200] as const) {
      if (this.active >= 3) break
      void this.get(owner, hash, size, async () => bytes).catch(() => {})
    }
  }
}
