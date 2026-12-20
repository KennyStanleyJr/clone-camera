import type { ColorParams, RGB } from '../types'

export const IDENTITY_COLOR: ColorParams = { gain: [1, 1, 1], bias: [0, 0, 0] }

const luma = (r: number, g: number, b: number) => 0.299 * r + 0.587 * g + 0.114 * b

/**
 * Finds a per-channel gain/bias that maps `layer` onto `base`, measured only on pixels that look like
 * shared background (so the person who moved doesn't skew the result).
 */
export function matchColor(
  base: ArrayLike<number>,
  layer: ArrayLike<number>,
  pixelCount: number,
  step = 1,
): ColorParams {
  let params: ColorParams = IDENTITY_COLOR
  // Start from a mean offset, then refine twice on the pixels that agree.
  for (let pass = 0; pass < 3; pass++) {
    const threshold = pass === 0 ? Infinity : 22
    const sumB = [0, 0, 0]
    const sumL = [0, 0, 0]
    const sqB = [0, 0, 0]
    const sqL = [0, 0, 0]
    let n = 0
    for (let p = 0; p < pixelCount; p += step) {
      const i = p * 4
      const br = base[i]
      const bg = base[i + 1]
      const bb = base[i + 2]
      const lr = layer[i]
      const lg = layer[i + 1]
      const lb = layer[i + 2]
      const yb = luma(br, bg, bb)
      const yl = luma(lr, lg, lb)
      if (yb < 4 || yb > 251 || yl < 4 || yl > 251) continue
      if (threshold !== Infinity) {
        const d = Math.max(
          Math.abs(params.gain[0] * lr + params.bias[0] - br),
          Math.abs(params.gain[1] * lg + params.bias[1] - bg),
          Math.abs(params.gain[2] * lb + params.bias[2] - bb),
        )
        if (d > threshold) continue
      }
      sumB[0] += br
      sumB[1] += bg
      sumB[2] += bb
      sumL[0] += lr
      sumL[1] += lg
      sumL[2] += lb
      sqB[0] += br * br
      sqB[1] += bg * bg
      sqB[2] += bb * bb
      sqL[0] += lr * lr
      sqL[1] += lg * lg
      sqL[2] += lb * lb
      n++
    }
    if (n < 64) break
    const gain = [0, 0, 0] as RGB
    const bias = [0, 0, 0] as RGB
    for (let c = 0; c < 3; c++) {
      const mb = sumB[c] / n
      const ml = sumL[c] / n
      const sb = Math.sqrt(Math.max(0, sqB[c] / n - mb * mb))
      const sl = Math.sqrt(Math.max(0, sqL[c] / n - ml * ml))
      gain[c] = pass === 0 || sl < 1 ? 1 : Math.min(1.35, Math.max(0.75, sb / sl))
      bias[c] = mb - gain[c] * ml
    }
    params = { gain, bias }
  }
  return params
}

export function applyColor(data: Uint8ClampedArray, params: ColorParams) {
  const [gr, gg, gb] = params.gain
  const [br, bg, bb] = params.bias
  for (let i = 0; i < data.length; i += 4) {
    data[i] = gr * data[i] + br
    data[i + 1] = gg * data[i + 1] + bg
    data[i + 2] = gb * data[i + 2] + bb
  }
}

export const isIdentity = (p: ColorParams) =>
  p.gain.every((g) => Math.abs(g - 1) < 1e-3) && p.bias.every((b) => Math.abs(b) < 0.25)
