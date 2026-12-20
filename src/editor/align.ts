import { downsample2, gradient, type Plane } from '../lib/image'

export interface ShiftEstimate {
  dx: number
  dy: number
  /** 0..1, how clearly the best shift beats the alternatives. */
  confidence: number
}

function buildPyramid(p: Plane, minSize: number): Plane[] {
  const levels = [p]
  while (Math.min(levels[levels.length - 1].w, levels[levels.length - 1].h) / 2 >= minSize) {
    levels.push(downsample2(levels[levels.length - 1]))
  }
  return levels
}

/**
 * Truncated L1 distance between ref(p) and mov(p + s) over a fixed inner region.
 * Truncation keeps people who moved between shots from dominating the cost.
 */
function cost(ref: Plane, mov: Plane, sx: number, sy: number, margin: number, cap: number): number {
  const { w, h } = ref
  let sum = 0
  let n = 0
  for (let y = margin; y < h - margin; y++) {
    const my = y + sy
    if (my < 0 || my >= mov.h) continue
    const rowR = y * w
    const rowM = my * mov.w
    for (let x = margin; x < w - margin; x++) {
      const mx = x + sx
      if (mx < 0 || mx >= mov.w) continue
      const d = Math.abs(ref.data[rowR + x] - mov.data[rowM + mx])
      sum += d < cap ? d : cap
      n++
    }
  }
  return n ? sum / n : Infinity
}

/** Truncated sum of squared differences; smooth (near-quadratic) around the true shift. */
function costSq(ref: Plane, mov: Plane, sx: number, sy: number, margin: number, cap: number): number {
  const { w, h } = ref
  const cap2 = cap * cap
  let sum = 0
  let n = 0
  for (let y = margin; y < h - margin; y++) {
    const rowR = y * w
    const rowM = (y + sy) * mov.w
    for (let x = margin; x < w - margin; x++) {
      const d = ref.data[rowR + x] - mov.data[rowM + x + sx]
      const d2 = d * d
      sum += d2 < cap2 ? d2 : cap2
      n++
    }
  }
  return n ? sum / n : Infinity
}

/**
 * Fits a 2D quadratic to the 3x3 cost neighborhood and returns the offset of its minimum.
 * A full 2D fit follows diagonal valleys (strongly oriented textures) that per-axis fits miss.
 */
function subpixel(ref: Plane, mov: Plane, cx: number, cy: number, margin: number, cap: number) {
  const c: number[][] = []
  for (let j = -1; j <= 1; j++) {
    const row: number[] = []
    for (let i = -1; i <= 1; i++) row.push(costSq(ref, mov, cx + i, cy + j, margin, cap))
    c.push(row)
  }
  let b = 0
  let e = 0
  let f = 0
  let d = 0
  let g = 0
  for (let j = -1; j <= 1; j++) {
    for (let i = -1; i <= 1; i++) {
      const v = c[j + 1][i + 1]
      b += i * v
      e += j * v
      f += i * j * v
      d += (i * i - 2 / 3) * v
      g += (j * j - 2 / 3) * v
    }
  }
  b /= 6
  e /= 6
  f /= 4
  d /= 2
  g /= 2
  // Minimize d x^2 + f x y + g y^2 + b x + e y.
  const det = 4 * d * g - f * f
  if (d > 0 && det > 1e-12) {
    const x = (-2 * g * b + f * e) / det
    const y = (-2 * d * e + f * b) / det
    if (Math.abs(x) <= 1 && Math.abs(y) <= 1) return { x, y }
  }
  return { x: 0, y: 0 }
}

function meanOf(p: Plane): number {
  let s = 0
  for (let i = 0; i < p.data.length; i++) s += p.data[i]
  return s / p.data.length
}

/**
 * Estimates the translation s such that mov(p + s) matches ref(p).
 * Both planes are grayscale images of the same size. Works coarse-to-fine on gradient images
 * so exposure differences between shots matter less.
 */
export function estimateShift(refGray: Plane, movGray: Plane, maxShiftFrac = 0.08): ShiftEstimate {
  const refPyr = buildPyramid(refGray, 40).map(gradient)
  const movPyr = buildPyramid(movGray, 40).map(gradient)
  const top = refPyr.length - 1

  let cx = 0
  let cy = 0
  let confidence = 0
  for (let level = top; level >= 0; level--) {
    const ref = refPyr[level]
    const mov = movPyr[level]
    const cap = Math.max(6, 3 * meanOf(ref))
    const range = level === top ? Math.ceil(maxShiftFrac * Math.max(ref.w, ref.h)) + 1 : 2
    if (level !== top) {
      cx *= 2
      cy *= 2
    }
    const maxMargin = Math.floor(Math.min(ref.w, ref.h) / 3)
    let best = Infinity
    let bx = cx
    let by = cy
    let margin = 0
    const costs: number[] = []
    // Coarse levels can land a little off along elongated valleys, so finer levels keep
    // re-centering while the best match sits on the edge of the search window.
    for (let round = 0; round < (level === top ? 1 : 6); round++) {
      const ox = bx
      const oy = by
      margin = Math.min(maxMargin, Math.max(Math.abs(ox), Math.abs(oy)) + range + 1)
      best = Infinity
      for (let dy = -range; dy <= range; dy++) {
        for (let dx = -range; dx <= range; dx++) {
          const c = cost(ref, mov, ox + dx, oy + dy, margin, cap)
          if (level === top) costs.push(c)
          if (c < best) {
            best = c
            bx = ox + dx
            by = oy + dy
          }
        }
      }
      if (Math.abs(bx - ox) < range && Math.abs(by - oy) < range) break
    }
    if (level === top) {
      const sorted = costs.filter(Number.isFinite).sort((a, b) => a - b)
      const median = sorted[Math.floor(sorted.length / 2)] ?? best
      confidence = median > 0 ? Math.max(0, Math.min(1, 1 - best / median)) : 0
    }
    cx = bx
    cy = by

    if (level === 0) {
      const sub = subpixel(ref, mov, cx, cy, margin + 1, cap)
      return { dx: cx + sub.x, dy: cy + sub.y, confidence }
    }
  }
  return { dx: cx, dy: cy, confidence }
}
