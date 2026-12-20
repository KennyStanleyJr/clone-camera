import { boxBlur, gaussian, gradient, plane, toGray, type Plane } from '../lib/image'

type Binary = Uint8Array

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

export function threshold(p: Plane, t: number): Binary {
  const out = new Uint8Array(p.data.length)
  for (let i = 0; i < out.length; i++) out[i] = p.data[i] > t ? 1 : 0
  return out
}

/** Square dilation with radius r using running window counts. */
export function dilate(src: Binary, w: number, h: number, r: number): Binary {
  if (r <= 0) return src.slice()
  const tmp = new Uint8Array(src.length)
  const out = new Uint8Array(src.length)
  for (let y = 0; y < h; y++) {
    let count = 0
    const row = y * w
    for (let x = 0; x <= Math.min(w - 1, r); x++) count += src[row + x]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = count > 0 ? 1 : 0
      const add = x + r + 1
      const sub = x - r
      if (add < w) count += src[row + add]
      if (sub >= 0) count -= src[row + sub]
    }
  }
  for (let x = 0; x < w; x++) {
    let count = 0
    for (let y = 0; y <= Math.min(h - 1, r); y++) count += tmp[y * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = count > 0 ? 1 : 0
      const add = y + r + 1
      const sub = y - r
      if (add < h) count += tmp[add * w + x]
      if (sub >= 0) count -= tmp[sub * w + x]
    }
  }
  return out
}

export function erode(src: Binary, w: number, h: number, r: number): Binary {
  const inv = new Uint8Array(src.length)
  for (let i = 0; i < src.length; i++) inv[i] = src[i] ? 0 : 1
  const d = dilate(inv, w, h, r)
  for (let i = 0; i < d.length; i++) d[i] = d[i] ? 0 : 1
  return d
}

/** 8-connected component labels (0 = background) and their pixel counts. */
export function labelComponents(bin: Binary, w: number, h: number): { labels: Int32Array; areas: number[] } {
  const labels = new Int32Array(bin.length)
  const areas = [0]
  const stack: number[] = []
  let next = 1
  for (let start = 0; start < bin.length; start++) {
    if (!bin[start] || labels[start]) continue
    let area = 0
    labels[start] = next
    stack.push(start)
    while (stack.length) {
      const p = stack.pop()!
      area++
      const x = p % w
      const y = (p - x) / w
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy
        if (ny < 0 || ny >= h) continue
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx
          if (nx < 0 || nx >= w) continue
          const q = ny * w + nx
          if (bin[q] && !labels[q]) {
            labels[q] = next
            stack.push(q)
          }
        }
      }
    }
    areas.push(area)
    next++
  }
  return { labels, areas }
}

/** Fills enclosed holes (background regions not connected to the image border). */
export function fillHoles(bin: Binary, w: number, h: number): Binary {
  const reach = new Uint8Array(bin.length)
  const stack: number[] = []
  const push = (p: number) => {
    if (!bin[p] && !reach[p]) {
      reach[p] = 1
      stack.push(p)
    }
  }
  for (let x = 0; x < w; x++) {
    push(x)
    push((h - 1) * w + x)
  }
  for (let y = 0; y < h; y++) {
    push(y * w)
    push(y * w + w - 1)
  }
  while (stack.length) {
    const p = stack.pop()!
    const x = p % w
    if (x > 0) push(p - 1)
    if (x < w - 1) push(p + 1)
    if (p >= w) push(p - w)
    if (p < (h - 1) * w) push(p + w)
  }
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < out.length; i++) out[i] = reach[i] ? 0 : 1
  return out
}

/** Pixels above `hi`, plus every pixel above `lo` connected to one of them. */
export function hysteresis(p: Plane, hi: number, lo: number): Binary {
  const { w, h, data } = p
  const out = new Uint8Array(w * h)
  const stack = new Int32Array(w * h)
  let top = 0
  for (let i = 0; i < out.length; i++) {
    if (data[i] > hi) {
      out[i] = 1
      stack[top++] = i
    }
  }
  const visit = (q: number) => {
    if (!out[q] && data[q] > lo) {
      out[q] = 1
      stack[top++] = q
    }
  }
  while (top) {
    const p = stack[--top]
    const x = p % w
    if (x > 0) visit(p - 1)
    if (x < w - 1) visit(p + 1)
    if (p >= w) visit(p - w)
    if (p < (h - 1) * w) visit(p + w)
  }
  return out
}

/** Cleans a raw change map into solid blobs: joins body parts, drops tiny regions, fills holes. */
function cleanBinary(bin: Binary, w: number, h: number): Binary {
  const unit = Math.max(1, Math.round(Math.min(w, h) / 160))
  const b = erode(dilate(bin, w, h, unit * 2), w, h, unit * 2)
  const { labels, areas } = labelComponents(b, w, h)
  const minArea = w * h * 0.0008
  for (let i = 0; i < b.length; i++) if (b[i] && areas[labels[i]] < minArea) b[i] = 0
  return fillHoles(b, w, h)
}

/**
 * Turns each shot's person region into a soft mask with a little breathing room, without ever
 * spilling onto another shot's person: where two regions overlap, the stronger change wins, and
 * the soft margin only grows into plain background.
 */
function exclusiveMasks(regions: Binary[], evidence: Plane[], w: number, h: number): Plane[] {
  const owner = new Int8Array(w * h).fill(-1)
  for (let p = 0; p < owner.length; p++) {
    let best = -Infinity
    for (let i = 0; i < regions.length; i++) {
      if (regions[i][p] && evidence[i].data[p] > best) {
        best = evidence[i].data[p]
        owner[p] = i
      }
    }
  }
  const unit = Math.min(w, h) / 160
  const margin = Math.max(1, Math.round(unit * 2))
  return regions.map((_, i) => {
    const own = new Uint8Array(w * h)
    for (let p = 0; p < own.length; p++) own[p] = owner[p] === i ? 1 : 0
    const grown = dilate(own, w, h, margin)
    const f = plane(w, h)
    for (let p = 0; p < own.length; p++) f.data[p] = grown[p] && owner[p] < 0 ? 1 : own[p]
    const soft = gaussian(f, Math.max(1, unit * 1.5))
    for (let p = 0; p < own.length; p++) {
      if (own[p]) soft.data[p] = 1
      else if (owner[p] >= 0) soft.data[p] = 0
    }
    return soft
  })
}

/**
 * Of the regions that differ between base and layer, keeps those where the person appears in the layer.
 * The image that actually contains the person at a region shows a strong silhouette edge along its border;
 * the other image just shows continuous background there.
 */
function regionsOwnedByLayer(
  changed: Binary,
  base: ArrayLike<number>,
  layer: ArrayLike<number>,
  w: number,
  h: number,
): Binary {
  const gBase = boxBlur(gradient(toGray(base, w, h)), 2)
  const gLayer = boxBlur(gradient(toGray(layer, w, h)), 2)
  const { labels, areas } = labelComponents(changed, w, h)
  const lean = layerLean(changed, base, layer, w, h)
  const leanPos = new Float64Array(areas.length)
  const scoreBase = new Float64Array(areas.length)
  const scoreLayer = new Float64Array(areas.length)
  const count = new Float64Array(areas.length)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const p = y * w + x
      const l = labels[p]
      if (!l) continue
      if (labels[p - 1] && labels[p + 1] && labels[p - w] && labels[p + w]) continue
      scoreBase[l] += gBase.data[p]
      scoreLayer[l] += gLayer.data[p]
      count[l]++
    }
  }
  for (let i = 0; i < changed.length; i++) if (labels[i] && lean.data[i] > 0) leanPos[labels[i]]++

  // A region holding both people (they stood close together) is split pixel by pixel;
  // otherwise the whole region goes to whichever image shows the person's outline.
  const out = new Uint8Array(changed.length)
  const split = new Uint8Array(changed.length)
  let anySplit = false
  for (let i = 0; i < out.length; i++) {
    const l = labels[i]
    if (!l) continue
    const f = leanPos[l] / areas[l]
    if (f > MIXED && f < 1 - MIXED) {
      split[i] = lean.data[i] > 0 ? 1 : 0
      anySplit = true
    } else if (scoreLayer[l] >= scoreBase[l]) {
      out[i] = 1
    }
  }
  if (anySplit) {
    const cleaned = cleanBinary(split, w, h)
    for (let i = 0; i < out.length; i++) if (cleaned[i] && changed[i]) out[i] = 1
  }
  return out
}

/** Share of a region that must belong to each image before the region is treated as two people. */
const MIXED = 0.2

/**
 * Positive where the layer, rather than the base, looks like the odd one out against the
 * surrounding background. The background inside changed regions is filled in from the
 * unchanged pixels around them (normalized convolution).
 */
function layerLean(changed: Binary, base: ArrayLike<number>, layer: ArrayLike<number>, w: number, h: number): Plane {
  const sigma = Math.min(w, h) / 12
  const weight = plane(w, h)
  const chans = [plane(w, h), plane(w, h), plane(w, h)]
  for (let p = 0; p < w * h; p++) {
    if (changed[p]) continue
    weight.data[p] = 1
    for (let c = 0; c < 3; c++) chans[c].data[p] = base[p * 4 + c]
  }
  const gw = gaussian(weight, sigma).data
  const bg = chans.map((ch) => gaussian(ch, sigma).data)
  const lean = plane(w, h)
  for (let p = 0; p < w * h; p++) {
    if (!changed[p] || gw[p] < 1e-3) continue
    let dl = 0
    let db = 0
    for (let c = 0; c < 3; c++) {
      const b = bg[c][p] / gw[p]
      dl = Math.max(dl, Math.abs(layer[p * 4 + c] - b))
      db = Math.max(db, Math.abs(base[p * 4 + c] - b))
    }
    lean.data[p] = dl - db
  }
  const smooth = boxBlur(lean, Math.max(1, Math.round(Math.min(w, h) / 100)))
  for (let p = 0; p < w * h; p++) if (!changed[p]) smooth.data[p] = 0
  return smooth
}

/**
 * Where two images differ. Clear differences seed the region, which then grows through fainter
 * ones connected to it, so low-contrast parts of a person (clothes close to the background
 * color, thin arms) stay attached.
 */
function changedRegion(a: ArrayLike<number>, b: ArrayLike<number>, w: number, h: number) {
  const diff = colorDiff(a, b, w, h)
  const t = Math.max(24, percentile(diff, 0.5) * 3.5 + 8)
  const region = cleanBinary(hysteresis(diff, t, Math.max(10, t * 0.45)), w, h)
  return { region, diff }
}

/**
 * Detects where the person in each shot is. `images` are RGBA buffers of equal size, already
 * aligned; index 0 is the base. Returns one soft mask per image.
 */
export function autoMasks(images: ArrayLike<number>[], w: number, h: number): Plane[] {
  if (images.length < 2) return [plane(w, h)]
  if (images.length >= 3) {
    const background = medianImage(images, w, h)
    const found = images.map((img) => changedRegion(img, background, w, h))
    return exclusiveMasks(
      found.map((f) => f.region),
      found.map((f) => f.diff),
      w,
      h,
    )
  }
  const { region: changed, diff } = changedRegion(images[1], images[0], w, h)
  const owned = regionsOwnedByLayer(changed, images[0], images[1], w, h)
  const baseOwned = new Uint8Array(changed.length)
  for (let i = 0; i < changed.length; i++) baseOwned[i] = changed[i] && !owned[i] ? 1 : 0
  return exclusiveMasks([baseOwned, owned], [diff, diff], w, h)
}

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
