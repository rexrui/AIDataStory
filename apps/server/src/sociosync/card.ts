import { phase, slots, type Item } from './model.js'

// Keep the list projection separate from editable drafts and publication snapshots.
export function card({ id, seq, archived, master, records }: Item) {
  const { title, summary, photos, cover, tags, final, at } = master
  const excerpt =
    summary ||
    master.body.content
      .find((b) => b.type === 'paragraph' && b.content?.some((t) => t.text.trim()))
      ?.content?.map((t) => t.text)
      .join('')
  const slot = cover || slots(master)[0]
  const photo = photos.find((p) => p.id === slot)
  return {
    id,
    seq,
    archived,
    title,
    tags,
    final,
    at,
    excerpt: excerpt?.slice(0, 320),
    state: archived ? '已归档' : phase(master),
    photo: photo && { hash: photo.hash, name: photo.name, caption: photo.caption },
    published: (records ?? [])
      .filter((r) => r.state === '已发布' && r.proof?.work && r.success)
      .map((r) => JSON.stringify([r.account, r.proof!.work])),
  }
}
export type Card = ReturnType<typeof card>
