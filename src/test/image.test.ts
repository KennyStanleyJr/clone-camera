import { describe, expect, it } from 'vitest'
import { estimateShift } from '../editor/align'
import { multibandBlend } from '../editor/blend'
import { applyColor, matchColor } from '../editor/colorMatch'
import { commonCrop } from '../editor/geometry'
import { autoMasks, centroid, dilate, erode, fillHoles, splitMask } from '../editor/masks'
import { MaskHistory } from '../editor/history'
import { gaussian, plane, toGray } from '../lib/image'
import { makeImage, rng } from './synthetic'

const W = 240
const H = 180

describe('estimateShift', () => {
  it('recovers a translation between shots', () => {
    const ref = toGray(makeImage(W, H), W, H)
    // Content moved right/down by (7, -4): mov(p + s) == ref(p).
    const mov = toGray(makeImage(W, H, { dx: 7, dy: -4 }), W, H)
    const s = estimateShift(ref, mov)
    expect(s.dx).toBeCloseTo(7, 0)
    expect(s.dy).toBeCloseTo(-4, 0)
    expect(s.confidence).toBeGreaterThan(0.2)
  })

  it('is not thrown off by a person who moved', () => {
    const ref = toGray(makeImage(W, H, { person: { x: 30, y: 40, w: 40, h: 100 } }), W, H)
    const mov = toGray(makeImage(W, H, { dx: -5, dy: 3, person: { x: 150, y: 50, w: 40, h: 100 } }), W, H)
    const s = estimateShift(ref, mov)
    expect(Math.abs(s.dx + 5)).toBeLessThan(1)
    expect(Math.abs(s.dy - 3)).toBeLessThan(1)
  })

  it('measures fractional shifts', () => {
    const ref = toGray(makeImage(W, H), W, H)
    const mov = toGray(makeImage(W, H, { dx: 2.4, dy: -1.7 }), W, H)
    const s = estimateShift(ref, mov)
    expect(Math.abs(s.dx - 2.4)).toBeLessThan(0.25)
    expect(Math.abs(s.dy + 1.7)).toBeLessThan(0.25)
  })

  it('reports zero for identical frames', () => {
    const g = toGray(makeImage(W, H), W, H)
    const s = estimateShift(g, g)
    expect(Math.abs(s.dx)).toBeLessThan(0.3)
    expect(Math.abs(s.dy)).toBeLessThan(0.3)
  })
})

describe('commonCrop', () => {
  it('keeps only the area every shot covers', () => {
    const crop = commonCrop(100, 80, [
      { dx: 0, dy: 0 },
      { dx: 5, dy: -3 },
      { dx: -2, dy: 4 },
    ])
    expect(crop).toEqual({ x: 2, y: 3, w: 93, h: 73 })
  })
})

describe('matchColor', () => {
  it('undoes an exposure change, ignoring the moved person', () => {
    const base = makeImage(W, H, { person: { x: 20, y: 20, w: 50, h: 120 } })
    const layer = makeImage(W, H, { gain: 0.8, person: { x: 150, y: 30, w: 50, h: 120 } })
    const params = matchColor(base, layer, W * H)
    applyColor(layer, params)
    // Compare a background pixel far from both people.
    const i = (100 * W + 110) * 4
    expect(Math.abs(layer[i] - base[i])).toBeLessThan(4)
    expect(Math.abs(layer[i + 1] - base[i + 1])).toBeLessThan(4)
    expect(Math.abs(layer[i + 2] - base[i + 2])).toBeLessThan(4)
  })
})

describe('morphology', () => {
  it('dilate/erode/fillHoles behave', () => {
    const w = 9
    const h = 9
    const b = new Uint8Array(w * h)
    b[4 * w + 4] = 1
    const d = dilate(b, w, h, 1)
    expect(d.reduce((a, v) => a + v, 0)).toBe(9)
    expect(erode(d, w, h, 1).reduce((a, v) => a + v, 0)).toBe(1)

    const ring = new Uint8Array(w * h)
    for (let y = 2; y <= 6; y++) for (let x = 2; x <= 6; x++) ring[y * w + x] = y === 2 || y === 6 || x === 2 || x === 6 ? 1 : 0
    expect(fillHoles(ring, w, h)[4 * w + 4]).toBe(1)
  })
})

describe('autoMasks', () => {
  const personA = { x: 30, y: 40, w: 36, h: 110 }
  const personB = { x: 160, y: 35, w: 36, h: 110 }
  const personC = { x: 100, y: 45, w: 30, h: 100 }

  const at = (m: { data: Float32Array; w: number }, x: number, y: number) => m.data[y * m.w + x]

  it('with two shots, reveals only the clone in the second shot', () => {
    const base = makeImage(W, H, { person: personA })
    const shot = makeImage(W, H, { person: personB })
    const [front, mask] = autoMasks([base, shot], W, H)
    expect(at(mask, personB.x + 18, personB.y + 55)).toBeGreaterThan(0.9)
    expect(at(mask, personA.x + 18, personA.y + 55)).toBeLessThan(0.1)
    expect(at(mask, 120, 10)).toBeLessThan(0.1)
    expect(at(front, personA.x + 18, personA.y + 55)).toBeGreaterThan(0.9)
    expect(at(front, personB.x + 18, personB.y + 55)).toBeLessThan(0.1)
  })

  it('with two shots, separates clones standing close together', () => {
    const left = { x: 60, y: 40, w: 36, h: 110 }
    const right = { x: 100, y: 40, w: 36, h: 110 }
    const [front, mask] = autoMasks([makeImage(W, H, { person: left }), makeImage(W, H, { person: right })], W, H)
    expect(at(mask, right.x + 24, right.y + 55)).toBeGreaterThan(0.9)
    expect(at(mask, left.x + 12, left.y + 55)).toBeLessThan(0.1)
    expect(at(front, left.x + 12, left.y + 55)).toBeGreaterThan(0.9)
    expect(at(front, right.x + 24, right.y + 55)).toBeLessThan(0.1)
  })

  it("never lets one clone's soft edge cover a neighbouring clone", () => {
    const a = { x: 60, y: 40, w: 36, h: 110 }
    const b = { x: 100, y: 40, w: 36, h: 110 }
    const c = { x: 180, y: 40, w: 30, h: 100 }
    const masks = autoMasks([a, b, c].map((person) => makeImage(W, H, { person })), W, H)
    // Right edge of clone A, 4px from clone B.
    expect(at(masks[1], a.x + a.w - 1, a.y + 55)).toBeLessThan(0.05)
    expect(at(masks[1], b.x, b.y + 55)).toBeGreaterThan(0.95)
    const [front, mask] = autoMasks([makeImage(W, H, { person: a }), makeImage(W, H, { person: b })], W, H)
    expect(at(mask, a.x + a.w - 1, a.y + 55)).toBeLessThan(0.05)
    expect(at(front, b.x, b.y + 55)).toBeLessThan(0.05)
  })

  it('keeps thin, low-contrast limbs attached to the body', () => {
    const body = { x: 150, y: 40, w: 30, h: 100 }
    const base = makeImage(W, H)
    const shot = makeImage(W, H, { person: body })
    // A 2px-tall arm reaching left, only slightly different from the background.
    for (let y = 80; y < 82; y++) {
      for (let x = 115; x < 150; x++) {
        const i = (y * W + x) * 4
        for (let ch = 0; ch < 3; ch++) shot[i + ch] = base[i + ch] + 20
      }
    }
    const [, mask] = autoMasks([base, shot], W, H)
    expect(at(mask, 120, 81)).toBeGreaterThan(0.6)
    expect(at(mask, 135, 80)).toBeGreaterThan(0.6)
  })

  it('ignores sensor noise and slight exposure drift', () => {
    const person = { x: 150, y: 40, w: 30, h: 100 }
    const noisy = (img: Uint8ClampedArray, seed: number, gain: number) => {
      const r = rng(seed)
      for (let i = 0; i < img.length; i++) if ((i & 3) !== 3) img[i] = img[i] * gain + (r() - 0.5) * 16
      return img
    }
    const base = noisy(makeImage(W, H), 1, 1)
    const shot = noisy(makeImage(W, H, { person }), 2, 1.04)
    const [front, mask] = autoMasks([base, shot], W, H)
    let stray = 0
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const nearPerson = x > person.x - 12 && x < person.x + person.w + 12 && y > person.y - 12 && y < person.y + person.h + 12
        if (!nearPerson && (at(mask, x, y) > 0.5 || at(front, x, y) > 0.5)) stray++
      }
    }
    expect(stray / (W * H)).toBeLessThan(0.002)
    expect(at(mask, person.x + 15, person.y + 50)).toBeGreaterThan(0.95)
  })

  it('with three shots, uses the median background', () => {
    const imgs = [personA, personB, personC].map((p) => makeImage(W, H, { person: p }))
    const masks = autoMasks(imgs, W, H)
    expect(at(masks[1], personB.x + 18, personB.y + 55)).toBeGreaterThan(0.9)
    expect(at(masks[1], personA.x + 18, personA.y + 55)).toBeLessThan(0.1)
    expect(at(masks[2], personC.x + 15, personC.y + 50)).toBeGreaterThan(0.9)
    expect(at(masks[2], personB.x + 18, personB.y + 55)).toBeLessThan(0.1)
    expect(at(masks[0], personA.x + 18, personA.y + 55)).toBeGreaterThan(0.9)
    expect(at(masks[0], personC.x + 15, personC.y + 50)).toBeLessThan(0.1)
  })
})

describe('splitMask', () => {
  it('reveals one side of a vertical line', () => {
    const m = splitMask(100, 50, { x: 0.5, y: 0.5, angle: Math.PI / 2, side: 1 }, 4)
    // Normal for a vertical line points to -x, so side +1 reveals the left half.
    expect(m.data[25 * 100 + 10]).toBeCloseTo(1)
    expect(m.data[25 * 100 + 90]).toBeCloseTo(0)
    const c = centroid(m)!
    expect(c.x).toBeLessThan(0.5)
  })
})

describe('multibandBlend', () => {
  const w = 64
  const h = 48
  const a = makeImage(w, h)
  const b = makeImage(w, h, { gain: 0.6 })

  it('returns the base when nothing is revealed', async () => {
    const out = await multibandBlend(
      { width: w, height: h, maskW: 32, maskH: 24, alphas: [new Uint8Array(0), new Uint8Array(32 * 24)] },
      async (i) => (i === 0 ? a : b),
    )
    let maxErr = 0
    for (let i = 0; i < out.length; i++) maxErr = Math.max(maxErr, Math.abs(out[i] - a[i]))
    expect(maxErr).toBeLessThanOrEqual(1)
  })

  it('returns the layer when fully revealed', async () => {
    const out = await multibandBlend(
      { width: w, height: h, maskW: 32, maskH: 24, alphas: [new Uint8Array(0), new Uint8Array(32 * 24).fill(255)] },
      async (i) => (i === 0 ? a : b),
    )
    let maxErr = 0
    for (let i = 0; i < out.length; i++) maxErr = Math.max(maxErr, Math.abs(out[i] - b[i]))
    expect(maxErr).toBeLessThanOrEqual(1)
  })

  it("keeps the base in front where the base's own mask is set", async () => {
    const front = new Uint8Array(32 * 24)
    for (let y = 0; y < 24; y++) for (let x = 0; x < 16; x++) front[y * 32 + x] = 255
    const out = await multibandBlend(
      { width: w, height: h, maskW: 32, maskH: 24, alphas: [front, new Uint8Array(32 * 24).fill(255)] },
      async (i) => (i === 0 ? a : b),
    )
    const px = (x: number, y: number) => (y * w + x) * 4
    expect(Math.abs(out[px(4, 24)] - a[px(4, 24)])).toBeLessThanOrEqual(2)
    expect(Math.abs(out[px(60, 24)] - b[px(60, 24)])).toBeLessThanOrEqual(2)
  })

  it('does not bleed a revealed person into the surrounding background', async () => {
    const S = 200
    const base = new Uint8ClampedArray(S * S * 4)
    const layer = new Uint8ClampedArray(S * S * 4)
    const alpha = new Uint8Array(S * S)
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const i = (y * S + x) * 4
        const inPerson = x >= 80 && x < 120 && y >= 60 && y < 140
        base.set([100, 100, 100, 255], i)
        layer.set(inPerson ? [230, 40, 40, 255] : [115, 115, 115, 255], i)
        if (x >= 76 && x < 124 && y >= 56 && y < 144) alpha[y * S + x] = 255
      }
    }
    const out = await multibandBlend(
      { width: S, height: S, maskW: S, maskH: S, alphas: [new Uint8Array(0), alpha] },
      async (i) => (i === 0 ? base : layer),
    )
    const px = (x: number, y: number) => Array.from(out.slice((y * S + x) * 4, (y * S + x) * 4 + 3))
    // Just outside the mask: still neutral gray (no red haze).
    for (const [x, y] of [
      [70, 100],
      [130, 100],
      [100, 50],
    ]) {
      const [r, g, b] = px(x, y)
      expect(Math.abs(r - g)).toBeLessThan(4)
      expect(Math.abs(g - b)).toBeLessThan(4)
    }
    // Far away: the base, untouched.
    expect(px(10, 10)[0]).toBeCloseTo(100, -1)
    // The person keeps its color.
    const [r, g] = px(100, 100)
    expect(r - g).toBeGreaterThan(150)
  })

  it('smooths the lighting step at a hard half/half cut', async () => {
    const W2 = 200
    const H2 = 100
    const dark = new Uint8ClampedArray(W2 * H2 * 4).fill(100)
    const light = new Uint8ClampedArray(W2 * H2 * 4).fill(118)
    const alpha = new Uint8Array(W2 * H2)
    for (let y = 0; y < H2; y++) for (let x = W2 / 2; x < W2; x++) alpha[y * W2 + x] = 255
    const out = await multibandBlend(
      { width: W2, height: H2, maskW: W2, maskH: H2, alphas: [new Uint8Array(0), alpha] },
      async (i) => (i === 0 ? dark : light),
    )
    const row = 50 * W2 * 4
    const left = out[row + 98 * 4]
    const right = out[row + 101 * 4]
    // A plain hard composite would jump 18 levels here; multiband spreads it out.
    expect(right - left).toBeLessThan(6)
    expect(out[row + 2 * 4]).toBeLessThan(104)
    expect(out[row + 197 * 4]).toBeGreaterThan(114)
  })
})

describe('MaskHistory', () => {
  it('undoes and redoes', () => {
    const h = new MaskHistory(2)
    let state: Uint8Array = new Uint8Array([0])
    h.record(1, state)
    state = new Uint8Array([1])
    const undo = h.undo(() => state)!
    expect(undo.data[0]).toBe(0)
    state = undo.data
    const redo = h.redo(() => state)!
    expect(redo.data[0]).toBe(1)
    expect(h.canRedo).toBe(false)
  })
})

describe('gaussian', () => {
  it('preserves the mean', () => {
    const p = plane(50, 50)
    p.data[25 * 50 + 25] = 1000
    const g = gaussian(p, 3)
    const sum = g.data.reduce((a, v) => a + v, 0)
    expect(sum).toBeCloseTo(1000, 0)
  })
})
