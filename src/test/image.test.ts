import { describe, expect, it } from 'vitest'
import { estimateShift } from '../editor/align'
import { multibandBlend } from '../editor/blend'
import { applyColor, matchColor } from '../editor/colorMatch'
import { commonCrop } from '../editor/geometry'
import { centroid, findPeople, placeCuts, splitMask, type SplitLine } from '../editor/masks'
import { changedPatch, MaskHistory } from '../editor/history'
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

describe('placeCuts', () => {
  const person = (x: number, w = 36) => ({ x, y: 40, w, h: 110 })
  /** Whether a vertical cut shows its shot at normalized x. */
  const reveals = (line: SplitLine, x: number) => (line.side === -1 ? x > line.x : x < line.x)
  const mid = (p: { x: number; w: number }) => (p.x + p.w / 2) / W
  const cutsFor = (people: ({ x: number; y: number; w: number; h: number } | null)[]) =>
    placeCuts(findPeople(people.map((p) => makeImage(W, H, p ? { person: p } : {})), W, H))

  it('puts the cut between two clones, showing the second', () => {
    const a = person(30)
    const b = person(160)
    const [, cut] = cutsFor([a, b])
    expect(reveals(cut!, mid(b))).toBe(true)
    expect(reveals(cut!, mid(a))).toBe(false)
    expect(cut!.x).toBeGreaterThan((a.x + a.w) / W)
    expect(cut!.x).toBeLessThan(b.x / W)
  })

  it('works when the second clone stands on the left', () => {
    const a = person(160)
    const b = person(30)
    const [, cut] = cutsFor([a, b])
    expect(reveals(cut!, mid(b))).toBe(true)
    expect(reveals(cut!, mid(a))).toBe(false)
  })

  it('fits a cut between clones standing close together', () => {
    const a = person(60)
    const b = person(104)
    const [, cut] = cutsFor([a, b])
    expect(reveals(cut!, mid(b))).toBe(true)
    expect(reveals(cut!, mid(a))).toBe(false)
    expect(reveals(cut!, (a.x + a.w - 1) / W)).toBe(false)
  })

  it('keeps every earlier clone visible across three shots', () => {
    for (const xs of [
      [20, 100, 180],
      [180, 100, 20],
      [100, 20, 180],
    ]) {
      const people = xs.map((x) => person(x, 30))
      const cuts = cutsFor(people)
      for (let i = 1; i < 3; i++) {
        expect(reveals(cuts[i]!, mid(people[i]))).toBe(true)
        for (let k = 0; k < i; k++) expect(reveals(cuts[i]!, mid(people[k]))).toBe(false)
      }
    }
  })

  it('falls back to a centered cut when nothing changed', () => {
    const [, cut] = cutsFor([null, null])
    expect(cut!.x).toBeCloseTo(0.5)
  })

  it('is not fooled by an exposure change across the whole frame', () => {
    const [, cut] = placeCuts(findPeople([makeImage(W, H), makeImage(W, H, { gain: 1.3 })], W, H))
    expect(cut!.x).toBeCloseTo(0.5)
  })

  it('ignores sensor noise', () => {
    const noisy = (img: Uint8ClampedArray, seed: number) => {
      const r = rng(seed)
      for (let i = 0; i < img.length; i++) if ((i & 3) !== 3) img[i] += (r() - 0.5) * 36
      return img
    }
    const a = person(30)
    const b = person(160)
    const [, cut] = placeCuts(
      findPeople([noisy(makeImage(W, H, { person: a }), 1), noisy(makeImage(W, H, { person: b }), 2)], W, H),
    )
    expect(reveals(cut!, mid(b))).toBe(true)
    expect(reveals(cut!, mid(a))).toBe(false)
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
  it('stores only the changed rectangle', () => {
    const before = new Uint8Array(10 * 8)
    const after = before.slice()
    after[3 * 10 + 4] = 200
    after[5 * 10 + 6] = 90
    const p = changedPatch(2, before, after, 10, 8)!
    expect([p.layer, p.x, p.y, p.w, p.h]).toEqual([2, 4, 3, 3, 3])
    expect(p.data.every((v) => v === 0)).toBe(true)
    expect(changedPatch(2, before, before.slice(), 10, 8)).toBeNull()
  })

  it('undoes and redoes edits that touched several layers', () => {
    const masks = [new Uint8Array([0, 0]), new Uint8Array([9, 9])]
    const h = new MaskHistory()
    const read = (p: { layer: number; x: number; y: number; w: number; h: number }) => ({
      ...p,
      data: masks[p.layer].slice(p.x, p.x + p.w),
    })
    const apply = (ps: { layer: number; x: number; w: number; data: Uint8Array }[]) =>
      ps.forEach((p) => masks[p.layer].set(p.data, p.x))
    const after = [new Uint8Array([0, 255]), new Uint8Array([9, 0])]
    h.record([changedPatch(0, masks[0], after[0], 2, 1)!, changedPatch(1, masks[1], after[1], 2, 1)!])
    masks.splice(0, 2, ...after)
    apply(h.undo(read)!)
    expect([...masks[0], ...masks[1]]).toEqual([0, 0, 9, 9])
    apply(h.redo(read)!)
    expect([...masks[0], ...masks[1]]).toEqual([0, 255, 9, 0])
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
