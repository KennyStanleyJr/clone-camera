/** Deterministic test images. */

export function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

/** A textured "scene" sampled at any (possibly shifted) position, so shifted copies are exact. */
export function scene(x: number, y: number): [number, number, number] {
  const v =
    110 +
    50 * Math.sin(x * 0.13) * Math.cos(y * 0.09) +
    30 * Math.sin((x + 2 * y) * 0.041) +
    25 * Math.cos(x * 0.31 + y * 0.07)
  return [v, v * 0.9 + 12, v * 0.75 + 30]
}

export function makeImage(
  w: number,
  h: number,
  opts: { dx?: number; dy?: number; person?: { x: number; y: number; w: number; h: number }; gain?: number } = {},
): Uint8ClampedArray {
  const { dx = 0, dy = 0, person, gain = 1 } = opts
  const out = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      let [r, g, b] = scene(x - dx, y - dy)
      if (person && x >= person.x && x < person.x + person.w && y >= person.y && y < person.y + person.h) {
        r = 220
        g = 60
        b = 50
      }
      out[i] = r * gain
      out[i + 1] = g * gain
      out[i + 2] = b * gain
      out[i + 3] = 255
    }
  }
  return out
}
