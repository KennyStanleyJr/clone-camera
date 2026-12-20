import { boxBlur, gaussian, plane, type Plane } from '../lib/image'

/** Per-pixel max channel difference between two RGBA images, lightly blurred to suppress noise. */
export function colorDiff(a: ArrayLike<number>, b: ArrayLike<number>, w: number, h: number): Plane {
  const out = plane(w, h)
  for (let p = 0, i = 0; p < w * h; p++, i += 4) {
    const dr = Math.abs(a[i] - b[i])
    const dg = Math.abs(a[i + 1] - b[i + 1])
    const db = Math.abs(a[i + 2] - b[i + 2])
    out.data[p] = dr > dg ? (dr > db ? dr : db) : dg > db ? dg : db
  }
  return boxBlur(out, 1)
}

/** Per-pixel, per-channel median across images: an estimate of the empty background. */
export function medianImage(images: ArrayLike<number>[], w: number, h: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(w * h * 4)
  const vals = new Float64Array(images.length)
  const n = images.length
  for (let i = 0; i < w * h * 4; i++) {
    if ((i & 3) === 3) {
      out[i] = 255
      continue
    }
    for (let k = 0; k < n; k++) vals[k] = images[k][i]
    vals.sort()
    out[i] = n % 2 ? vals[n >> 1] : (vals[n / 2 - 1] + vals[n / 2]) / 2
  }
  return out
}

function percentile(p: Plane, q: number): number {
  const hist = new Uint32Array(256)
  for (let i = 0; i < p.data.length; i++) hist[Math.min(255, Math.max(0, Math.round(p.data[i])))]++
  const target = q * p.data.length
  let acc = 0
  for (let v = 0; v < 256; v++) {
    acc += hist[v]
    if (acc >= target) return v
  }
  return 255
}

/** A difference level that sits well above the noise between two shots. */
function changeThreshold(diff: Plane) {
  return Math.max(24, percentile(diff, 0.5) * 3.5 + 8)
}

// ---- clone placement ----

/** Rough horizontal position of a person, normalized 0..1. */
export interface Person {
  x: number
  x0: number
  x1: number
  strength: number
}

/** Share of a column's height that must change before it can mark a person. */
const MIN_COLUMN = 0.06
/** A "person" wider than this is really a lighting change across the frame. */
const MAX_WIDTH = 0.6

/** Share of each column that changed, smoothed so a body reads as one bump. */
function changeProfile(diff: Plane, t: number): Float32Array {
  const { w, h, data } = diff
  const prof: Plane = plane(w, 1)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) if (data[y * w + x] > t) prof.data[x] += 1 / h
  }
  return boxBlur(boxBlur(prof, Math.max(1, Math.round(w / 80))), Math.max(1, Math.round(w / 80))).data
}

/** The strongest bump in a column profile outside `skip`, with the columns it spans. */
function findPerson(prof: Float32Array, skip?: [number, number]): Person | null {
  const w = prof.length
  const skipped = (x: number) => !!skip && x >= skip[0] && x <= skip[1]
  let best = -1
  let peak = MIN_COLUMN
  for (let x = 0; x < w; x++) {
    if (!skipped(x) && prof[x] > peak) {
      peak = prof[x]
      best = x
    }
  }
  if (best < 0) return null
  const floor = peak * 0.3
  let x0 = best
  let x1 = best
  while (x0 > 0 && prof[x0 - 1] > floor && !skipped(x0 - 1)) x0--
  while (x1 < w - 1 && prof[x1 + 1] > floor && !skipped(x1 + 1)) x1++
  if ((x1 + 1 - x0) / w > MAX_WIDTH) return null
  return { x: (best + 0.5) / w, x0: x0 / w, x1: (x1 + 1) / w, strength: peak }
}

/**
 * Positive where the layer, rather than the base, looks like the odd one out against the
 * surrounding background. The background inside changed areas is filled in from the
 * unchanged pixels around them (normalized convolution).
 */
function layerLean(diff: Plane, t: number, base: ArrayLike<number>, layer: ArrayLike<number>, w: number, h: number): Plane {
  const sigma = Math.min(w, h) / 12
  const weight = plane(w, h)
  const chans = [plane(w, h), plane(w, h), plane(w, h)]
  for (let p = 0; p < w * h; p++) {
    if (diff.data[p] > t) continue
    weight.data[p] = 1
    for (let c = 0; c < 3; c++) chans[c].data[p] = base[p * 4 + c]
  }
  const gw = gaussian(weight, sigma).data
  const bg = chans.map((ch) => gaussian(ch, sigma).data)
  const lean = plane(w, h)
  for (let p = 0; p < w * h; p++) {
    if (diff.data[p] <= t || gw[p] < 1e-3) continue
    let dl = 0
    let db = 0
    for (let c = 0; c < 3; c++) {
      const b = bg[c][p] / gw[p]
      dl = Math.max(dl, Math.abs(layer[p * 4 + c] - b))
      db = Math.max(db, Math.abs(base[p * 4 + c] - b))
    }
    lean.data[p] = dl - db
  }
  return lean
}

function leanWithin(lean: Plane, person: Person) {
  const { w, h, data } = lean
  const x0 = Math.floor(person.x0 * w)
  const x1 = Math.ceil(person.x1 * w)
  let sum = 0
  for (let y = 0; y < h; y++) for (let x = x0; x < x1; x++) sum += data[y * w + x]
  return sum
}

/**
 * Roughly where the person in each shot stands. Only a horizontal position is needed to place
 * straight cuts, which is far more dependable than tracing outlines. `images` are aligned RGBA
 * buffers of equal size; index 0 is the base. Unknown positions are null.
 */
export function findPeople(images: ArrayLike<number>[], w: number, h: number): (Person | null)[] {
  if (images.length < 2) return images.map(() => null)
  if (images.length >= 3) {
    const background = medianImage(images, w, h)
    return images.map((img) => {
      const diff = colorDiff(img, background, w, h)
      return findPerson(changeProfile(diff, changeThreshold(diff)))
    })
  }
  // With two shots both people show up in one difference map; work out whose is whose.
  const [base, layer] = images
  const diff = colorDiff(layer, base, w, h)
  const t = changeThreshold(diff)
  const prof = changeProfile(diff, t)
  const a = findPerson(prof)
  if (!a) return [null, null]
  const pad = Math.round(w * 0.02)
  const b = findPerson(prof, [Math.floor(a.x0 * w) - pad, Math.ceil(a.x1 * w) + pad])
  const lean = layerLean(diff, t, base, layer, w, h)
  if (!b || b.strength < a.strength * 0.35) return leanWithin(lean, a) > 0 ? [null, a] : [a, null]
  return leanWithin(lean, a) >= leanWithin(lean, b) ? [b, a] : [a, b]
}

const VERTICAL = Math.PI / 2
/** Gap left between a clone and a cut when no other clone is nearby. */
const MARGIN = 0.04

const clamp01 = (v: number) => Math.min(0.98, Math.max(0.02, v))

/**
 * A straight cut for each non-base shot (index 0 is null) that shows its person without hiding
 * the people of the shots beneath it. Later shots stack on top of earlier ones, so only earlier
 * people need to be kept clear.
 */
export function placeCuts(people: (Person | null)[]): (SplitLine | null)[] {
  const n = people.length
  return people.map((me, i) => {
    if (i === 0) return null
    if (!me) return { x: n === 2 ? 0.5 : i / n, y: 0.5, angle: VERTICAL, side: -1 }
    const lower = people.slice(0, i).filter((p): p is Person => !!p)
    const leftOf = lower.filter((p) => p.x < me.x)
    const rightOf = lower.filter((p) => p.x >= me.x)
    const rightCut = leftOf.length ? (Math.max(...leftOf.map((p) => p.x1)) + me.x0) / 2 : me.x0 - MARGIN
    const leftCut = rightOf.length ? (me.x1 + Math.min(...rightOf.map((p) => p.x0))) / 2 : me.x1 + MARGIN
    const revealRight = rightOf.length !== leftOf.length ? rightOf.length < leftOf.length : me.x >= 0.5
    return revealRight
      ? { x: clamp01(rightCut), y: 0.5, angle: VERTICAL, side: -1 }
      : { x: clamp01(leftCut), y: 0.5, angle: VERTICAL, side: 1 }
  })
}

// ---- split lines ----

export interface SplitLine {
  /** Point on the line, normalized 0..1 in the mask frame. */
  x: number
  y: number
  /** Direction of the line in radians (0 = horizontal, PI/2 = vertical). */
  angle: number
  /** Which side of the line shows the layer: +1 or -1. */
  side: 1 | -1
}

/** Half-plane mask with a soft edge of `feather` pixels. */
export function splitMask(w: number, h: number, line: SplitLine, feather: number): Plane {
  const out = plane(w, h)
  const nx = -Math.sin(line.angle)
  const ny = Math.cos(line.angle)
  const cx = line.x * w
  const cy = line.y * h
  const f = Math.max(0.5, feather)
  for (let y = 0; y < h; y++) {
    const base = (y + 0.5 - cy) * ny
    for (let x = 0; x < w; x++) {
      const d = ((x + 0.5 - cx) * nx + base) * line.side
      const t = Math.min(1, Math.max(0, 0.5 + d / f))
      out.data[y * w + x] = t * t * (3 - 2 * t)
    }
  }
  return out
}

/** Center of mass of a soft mask in normalized coordinates, or null when empty. */
export function centroid(p: Plane): { x: number; y: number } | null {
  let sx = 0
  let sy = 0
  let s = 0
  for (let y = 0; y < p.h; y++) {
    for (let x = 0; x < p.w; x++) {
      const v = p.data[y * p.w + x]
      sx += v * x
      sy += v * y
      s += v
    }
  }
  return s > 1 ? { x: (sx / s + 0.5) / p.w, y: (sy / s + 0.5) / p.h } : null
}
