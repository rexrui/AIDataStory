import sharp from 'sharp'
import { ensure, format, Problem } from './store.js'
import { maxImageBytes } from './local-protocol.js'

export async function checkImage(bytes: Buffer) {
  ensure(bytes.length <= maxImageBytes, '单张图片限 16 MiB')
  const ext = format(bytes)
  const animated = ext === 'gif'
  const pixelLimit = animated ? 64_000_000 : 32_000_000
  try {
    const image = sharp(bytes, { animated, limitInputPixels: pixelLimit, failOn: 'warning' })
    const meta = await image.metadata()
    const pages = meta.pages ?? 1
    ensure(meta.format === ext && pages <= (animated ? 200 : 1))
    if (animated) {
      ensure(meta.width * meta.height <= pixelLimit)
      // Force decoding all pages. Only the original bytes go to the asset store.
      const { info } = await image.greyscale().extractChannel(0).raw().toBuffer({ resolveWithObject: true })
      ensure(info.height === meta.height)
    } else {
      await image.resize({ width: 640, withoutEnlargement: true }).png().toBuffer()
    }
  } catch {
    throw new Problem(
      animated ? 'GIF 损坏、超过 200 帧或合计 6400 万像素' : '图片损坏、含动画或超过 3200 万像素',
    )
  }
}
