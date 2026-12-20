import { areaDownsampleRGB, gaussian, plane, type Plane } from '../lib/image'

export interface BlendInput {
  /** Output (full-res) size. Every layer returned by getLayer is RGBA at this size. */
  width: number
  height: number
  /**
   * Mask resolution and per-layer alpha bytes. Index 0 is the base's "in front" mask; it may be
   * empty when the base is only a backdrop.
   */
  maskW: number
  maskH: number
  alphas: Uint8Array[]
  /** Band scales in output pixels, small to large. */
  bandSigmas?: number[]
}

/** Precomputed bilinear lookups from output pixels into the mask grid. */
function axisMap(outLen: number, srcLen: number) {
  const i0 = new Int32Array(outLen)
  const i1 = new Int32Array(outLen)
  const f = new Float32Array(outLen)
  const k = srcLen / outLen
  for (let o = 0; o < outLen; o++) {
    const s = Math.min(srcLen - 1, Math.max(0, (o + 0.5) * k - 0.5))
    const a = Math.floor(s)
    i0[o] = a
    i1[o] = Math.min(srcLen - 1, a + 1)
    f[o] = s - a
  }
  return { i0, i1, f }
}

export function defaultBandSigmas(width: number, height: number) {
  const L = Math.max(width, height)
  return [L / 400, L / 100, L / 25]
}

/**
 * Multiband blend of a stack of aligned layers.
 *
 * Each layer is split into frequency bands (detail, mid, coarse). Detail is blended with the
 * user's mask as drawn, while coarser bands are blended with progressively blurred masks, which
 * hides seams and lighting differences without ghosting fine detail. The full-res work is a
 * plain alpha composite; the band corrections are computed at mask resolution and upsampled,
 * so only two full-res buffers are ever alive at once.
 */
export async function multibandBlend(
  input: BlendInput,
  getLayer: (index: number) => Promise<Uint8ClampedArray>,
  onProgress?: (f: number) => void,
): Promise<Uint8ClampedArray> {
  const { width: W, height: H, maskW: mw, maskH: mh, alphas } = input
  const n = alphas.length
  const sigmas = (input.bandSigmas ?? defaultBandSigmas(W, H)).map((s) => (s * mw) / W)
  const xm = axisMap(W, mw)
  const ym = axisMap(H, mh)

  // Stacking weights: later layers sit on top of earlier ones, and the base's own mask marks
  // where it is brought back in front of everything.
  const front = alphas[0]?.length === mw * mh ? alphas[0] : null
  const alphaPlanes: Plane[] = alphas.map((a, i) => {
    const p = plane(mw, mh)
    if (i > 0) {
      for (let k = 0; k < p.data.length; k++) p.data[k] = front ? (a[k] / 255) * (1 - front[k] / 255) : a[k] / 255
    }
    return p
  })
  const weights: Plane[] = alphas.map(() => plane(mw, mh))
  const remaining = new Float32Array(mw * mh).fill(1)
  for (let i = n - 1; i >= 1; i--) {
    const a = alphaPlanes[i].data
    const w = weights[i].data
    for (let k = 0; k < remaining.length; k++) {
      w[k] = a[k] * remaining[k]
      remaining[k] *= 1 - a[k]
    }
  }
  weights[0].data.set(remaining)

  const correction = [plane(mw, mh), plane(mw, mh), plane(mw, mh)]
  let out: Uint8ClampedArray | null = null
  let baseSmall: Plane[] | null = null

  for (let i = 0; i < n; i++) {
    const img = await getLayer(i)
    const small = areaDownsampleRGB(img, W, H, mw, mh)
    if (i === 0) {
      out = new Uint8ClampedArray(img)
      baseSmall = small
      onProgress?.(1 / (n + 1))
      continue
    }
    compositeLayer(out!, img, alphaPlanes[i], W, H, xm, ym)

    // Because each band's weights sum to 1 across layers, the coarse-band correction only
    // depends on how each layer differs from the base. Measure that difference where the two
    // images agree (shared background, so lighting only) and fill it in smoothly elsewhere;
    // otherwise a revealed person's color would bleed into the surrounding background.
    const { diff, conf } = lightingDifference(small, baseSmall!)
    let prevW = weights[i]
    for (const sigma of sigmas) {
      const bandW = gaussian(weights[i], sigma)
      const gc = gaussian(conf, sigma).data
      for (let c = 0; c < 3; c++) {
        const gd = gaussian(diff[c], sigma).data
        const acc = correction[c].data
        for (let k = 0; k < acc.length; k++) {
          if (gc[k] > 0.02) acc[k] += ((bandW.data[k] - prevW.data[k]) * gd[k]) / gc[k]
        }
      }
      prevW = bandW
    }
    onProgress?.((i + 1) / (n + 1))
  }

  applyCorrection(out!, correction, W, H, xm, ym)
  onProgress?.(1)
  return out!
}

/** Differences below this many levels count as lighting; above `CONTENT_DIFF` as different content. */
const LIGHT_DIFF = 12
const CONTENT_DIFF = 30

/**
 * Per-channel (layer - base) at mask resolution, weighted by a confidence that is high where
 * the images show the same thing and zero where the content differs.
 */
function lightingDifference(layer: Plane[], base: Plane[]) {
  const len = layer[0].data.length
  const { w, h } = layer[0]
  const conf = plane(w, h)
  const diff = [plane(w, h), plane(w, h), plane(w, h)]
  for (let k = 0; k < len; k++) {
    const dr = layer[0].data[k] - base[0].data[k]
    const dg = layer[1].data[k] - base[1].data[k]
    const db = layer[2].data[k] - base[2].data[k]
    const m = Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db))
    const c = m <= LIGHT_DIFF ? 1 : m >= CONTENT_DIFF ? 0 : (CONTENT_DIFF - m) / (CONTENT_DIFF - LIGHT_DIFF)
    conf.data[k] = c
    diff[0].data[k] = dr * c
    diff[1].data[k] = dg * c
    diff[2].data[k] = db * c
  }
  return { diff, conf }
}

type AxisMap = ReturnType<typeof axisMap>

function compositeLayer(out: Uint8ClampedArray, img: Uint8ClampedArray, alpha: Plane, W: number, H: number, xm: AxisMap, ym: AxisMap) {
  const a = alpha.data
  const mw = alpha.w
  for (let y = 0; y < H; y++) {
    const r0 = ym.i0[y] * mw
    const r1 = ym.i1[y] * mw
    const fy = ym.f[y]
    for (let x = 0; x < W; x++) {
      const x0 = xm.i0[x]
      const x1 = xm.i1[x]
      const fx = xm.f[x]
      const top = a[r0 + x0] + (a[r0 + x1] - a[r0 + x0]) * fx
      const bot = a[r1 + x0] + (a[r1 + x1] - a[r1 + x0]) * fx
      const al = top + (bot - top) * fy
      if (al <= 0.001) continue
      const p = (y * W + x) * 4
      out[p] += (img[p] - out[p]) * al
      out[p + 1] += (img[p + 1] - out[p + 1]) * al
      out[p + 2] += (img[p + 2] - out[p + 2]) * al
    }
  }
}

function applyCorrection(out: Uint8ClampedArray, corr: Plane[], W: number, H: number, xm: AxisMap, ym: AxisMap) {
  const mw = corr[0].w
  for (let y = 0; y < H; y++) {
    const r0 = ym.i0[y] * mw
    const r1 = ym.i1[y] * mw
    const fy = ym.f[y]
    for (let x = 0; x < W; x++) {
      const x0 = xm.i0[x]
      const x1 = xm.i1[x]
      const fx = xm.f[x]
      const p = (y * W + x) * 4
      for (let c = 0; c < 3; c++) {
        const d = corr[c].data
        const top = d[r0 + x0] + (d[r0 + x1] - d[r0 + x0]) * fx
        const bot = d[r1 + x0] + (d[r1 + x1] - d[r1 + x0]) * fx
        out[p + c] += top + (bot - top) * fy
      }
      out[p + 3] = 255
    }
  }
}
