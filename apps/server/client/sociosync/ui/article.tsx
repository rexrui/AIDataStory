import React, { useLayoutEffect, useRef } from 'react'
import { loadImage } from './common.tsx'

export function Article({ html, className }: { html: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // All callers build fixed tags and escaped text. Replace markup and bind images together
    // so clock ticks and focus refreshes cannot reset live blob URLs or restart animated GIFs.
    const body = box.current!
    body.innerHTML = html
    const stop = Array.from(body.querySelectorAll<HTMLImageElement>('img[data-asset]'), (img) =>
      loadImage(img, img.dataset.asset!),
    )
    return () => stop.forEach((cleanup) => cleanup())
  }, [html])
  return <div ref={box} className={className} />
}
