import { useEffect, useState, type RefObject } from 'react'

export interface FitRect {
  left: number
  top: number
  width: number
  height: number
}

/** Largest rect with the given aspect ratio (w / h) that fits centered inside the element. */
export function useFitRect(ref: RefObject<HTMLElement | null>, aspect: number): FitRect | null {
  const [rect, setRect] = useState<FitRect | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !aspect) return
    const update = () => {
      const W = el.clientWidth
      const H = el.clientHeight
      let width = W
      let height = W / aspect
      if (height > H) {
        height = H
        width = H * aspect
      }
      setRect({ left: (W - width) / 2, top: (H - height) / 2, width, height })
    }
    update()
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref, aspect])
  return rect
}
