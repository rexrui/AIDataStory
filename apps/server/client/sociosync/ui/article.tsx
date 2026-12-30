import React, { useLayoutEffect, useRef } from 'react'
import { loadImage } from './common.tsx'

export function Article({ html, className }: { html: string; className?: string }) {
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const stop = Array.from(box.current!.querySelectorAll<HTMLImageElement>('img[data-asset]'), (img) =>
      loadImage(img, img.dataset.asset!),
    )
    return () => stop.forEach((cleanup) => cleanup())
  }, [html])
  // All callers pass markup built from fixed tags and escaped text.
  return <div ref={box} className={className} dangerouslySetInnerHTML={{ __html: html }} />
}
