/** Single-channel float image. */
export interface Plane {
  data: Float32Array
  w: number
  h: number
}

export function plane(w: number, h: number): Plane {
  return { data: new Float32Array(w * h), w, h }
}

export function toGray(rgba: ArrayLike<number>, w: number, h: number): Plane {
  const out = plane(w, h)
  for (let i = 0, j = 0; i < w * h; i++, j += 4) {
    out.data[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2]
  }
  return out
}

/** Extracts one channel of RGBA data as a plane. */
export function channel(rgba: ArrayLike<number>, w: number, h: number, c: number): Plane {
  const out = plane(w, h)
  for (let i = 0; i < w * h; i++) out.data[i] = rgba[i * 4 + c]
  return out
}

export function downsample2(p: Plane): Plane {
  const w = Math.max(1, p.w >> 1)
  const h = Math.max(1, p.h >> 1)
  const out = plane(w, h)
  for (let y = 0; y < h; y++) {
    const y0 = Math.min(p.h - 1, y * 2)
    const y1 = Math.min(p.h - 1, y * 2 + 1)
    for (let x = 0; x < w; x++) {
      const x0 = Math.min(p.w - 1, x * 2)
      const x1 = Math.min(p.w - 1, x * 2 + 1)
      out.data[y * w + x] =
        (p.data[y0 * p.w + x0] + p.data[y0 * p.w + x1] + p.data[y1 * p.w + x0] + p.data[y1 * p.w + x1]) * 0.25
    }
  }
  return out
}

/** |d/dx| + |d/dy| with forward differences. */
export function gradient(p: Plane): Plane {
  const { w, h, data } = p
  const out = plane(w, h)
  for (let y = 0; y < h - 1; y++) {
    for (let x = 0; x < w - 1; x++) {
      const i = y * w + x
      out.data[i] = Math.abs(data[i + 1] - data[i]) + Math.abs(data[i + w] - data[i])
    }
  }
  return out
}

/** One separable box blur pass with clamped edges, radius r. */
function boxPass(src: Float32Array, dst: Float32Array, w: number, h: number, r: number, horizontal: boolean) {
  const len = horizontal ? w : h
  const lines = horizontal ? h : w
  const stride = horizontal ? 1 : w
  const step = horizontal ? w : 1
  const norm = 1 / (2 * r + 1)
  for (let l = 0; l < lines; l++) {
    const base = l * step
    let acc = 0
    for (let k = -r; k <= r; k++) acc += src[base + Math.min(len - 1, Math.max(0, k)) * stride]
    for (let i = 0; i < len; i++) {
      dst[base + i * stride] = acc * norm
      const add = Math.min(len - 1, i + r + 1)
      const sub = Math.max(0, i - r)
      acc += src[base + add * stride] - src[base + sub * stride]
    }
  }
}

export function boxBlur(p: Plane, r: number): Plane {
  r = Math.round(r)
  if (r < 1) return { data: p.data.slice(), w: p.w, h: p.h }
  const tmp = new Float32Array(p.data.length)
  const out = plane(p.w, p.h)
  boxPass(p.data, tmp, p.w, p.h, r, true)
  boxPass(tmp, out.data, p.w, p.h, r, false)
  return out
}

/** Approximate Gaussian blur via three box blurs. */
export function gaussian(p: Plane, sigma: number): Plane {
  if (sigma < 0.5) return { data: p.data.slice(), w: p.w, h: p.h }
  // Box radius whose triple convolution has the requested variance.
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2))
  return boxBlur(boxBlur(boxBlur(p, r), r), r)
}

/** Bilinear sample of a plane at fractional coordinates (clamped). */
export function sample(p: Plane, x: number, y: number): number {
  const { w, h, data } = p
  x = Math.min(w - 1, Math.max(0, x))
  y = Math.min(h - 1, Math.max(0, y))
  const x0 = Math.floor(x)
  const y0 = Math.floor(y)
  const x1 = Math.min(w - 1, x0 + 1)
  const y1 = Math.min(h - 1, y0 + 1)
  const fx = x - x0
  const fy = y - y0
  const a = data[y0 * w + x0] + (data[y0 * w + x1] - data[y0 * w + x0]) * fx
  const b = data[y1 * w + x0] + (data[y1 * w + x1] - data[y1 * w + x0]) * fx
  return a + (b - a) * fy
}

/** Resamples a plane to a new size with bilinear filtering (fine for upscaling or mild downscaling). */
export function resize(p: Plane, w: number, h: number): Plane {
  const out = plane(w, h)
  const sx = p.w / w
  const sy = p.h / h
  for (let y = 0; y < h; y++) {
    const fy = (y + 0.5) * sy - 0.5
    for (let x = 0; x < w; x++) out.data[y * w + x] = sample(p, (x + 0.5) * sx - 0.5, fy)
  }
  return out
}

/** Area-average downscale of RGBA data into per-channel planes. */
export function areaDownsampleRGB(rgba: ArrayLike<number>, w: number, h: number, ow: number, oh: number): Plane[] {
  const out = [plane(ow, oh), plane(ow, oh), plane(ow, oh)]
  const count = new Float32Array(ow * oh)
  const sx = ow / w
  const sy = oh / h
  for (let y = 0; y < h; y++) {
    const oy = Math.min(oh - 1, Math.floor((y + 0.5) * sy))
    for (let x = 0; x < w; x++) {
      const o = oy * ow + Math.min(ow - 1, Math.floor((x + 0.5) * sx))
      const i = (y * w + x) * 4
      out[0].data[o] += rgba[i]
      out[1].data[o] += rgba[i + 1]
      out[2].data[o] += rgba[i + 2]
      count[o]++
    }
  }
  for (let o = 0; o < ow * oh; o++) {
    const n = count[o] || 1
    out[0].data[o] /= n
    out[1].data[o] /= n
    out[2].data[o] /= n
  }
  return out
}

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)
