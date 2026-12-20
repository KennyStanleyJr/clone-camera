import type { Rect, Shift } from '../types'

/** Largest rect (base coords) that every shifted shot fully covers. */
export function commonCrop(width: number, height: number, shifts: Shift[]): Rect {
  let x0 = 0
  let y0 = 0
  let x1 = width
  let y1 = height
  for (const s of shifts) {
    x0 = Math.max(x0, -s.dx)
    y0 = Math.max(y0, -s.dy)
    x1 = Math.min(x1, width - s.dx)
    y1 = Math.min(y1, height - s.dy)
  }
  x0 = Math.ceil(x0)
  y0 = Math.ceil(y0)
  x1 = Math.floor(x1)
  y1 = Math.floor(y1)
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) }
}
