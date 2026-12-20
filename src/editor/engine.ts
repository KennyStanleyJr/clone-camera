import { ctx2d, drawScaled, fitSize, loadBitmap, closeBitmap, makeCanvas, releaseCanvas, toBlob } from '../lib/canvas'
import type { Plane } from '../lib/image'
import { changedPatch, MaskHistory, type MaskPatch } from './history'
import { centroid, findPeople, placeCuts, splitMask, type SplitLine } from './masks'

export type Tool = 'split' | 'reveal' | 'hide'
export type BrushMode = 'reveal' | 'hide'

/** Size the shots are analyzed at when placing the first cuts. */
const ANALYZE_MAX = 480
const TINT = 'rgb(150, 130, 255)'

export interface View {
  scale: number
  ox: number
  oy: number
}

interface Stroke {
  layer: number
  mode: BrushMode
  radius: number
  hardness: number
  last: { x: number; y: number }
  /** Layers that sit over `layer` and are cleared where it is revealed. */
  covers: number[]
  before: Map<number, Uint8Array>
}

/** Normalized center and horizontal extent of the >50% part of a 0..1 mask, or null when empty. */
function planeStats(p: Plane) {
  let x0 = p.w
  let x1 = -1
  for (let i = 0; i < p.data.length; i++) {
    if (p.data[i] > 0.5) {
      const x = i % p.w
      if (x < x0) x0 = x
      if (x > x1) x1 = x
    }
  }
  const c = centroid(p)
  return c && x1 >= x0 ? { ...c, x0: x0 / p.w, x1: (x1 + 1) / p.w } : null
}

/**
 * Owns the editing canvases: one aligned image and one mask per shot, and the composite shown
 * on screen. Shots stack in order over the base; the base's own mask marks where it is brought
 * back in front of all of them. All mask math happens at work resolution.
 */
export class EditorEngine {
  readonly w: number
  readonly h: number
  layers: HTMLCanvasElement[]
  readonly masks: HTMLCanvasElement[]
  readonly history = new MaskHistory()
  readonly splitLines: (SplitLine | null)[]
  private defaultSplits = new Map<number, SplitLine>()

  active = 1
  view: View = { scale: 1, ox: 0, oy: 0 }
  fitScale = 1
  /** Shows the active layer's mask as a tint (while painting or holding the compare button). */
  showMask = false
  cursor: { x: number; y: number; r: number } | null = null

  onMaskChanged?: (layer: number) => void
  /** Called after each frame is drawn (used to refresh the loupe). */
  onRender?: () => void
  private listeners = new Set<() => void>()

  private composite: HTMLCanvasElement
  private tmp: HTMLCanvasElement
  private tint: HTMLCanvasElement
  private display: HTMLCanvasElement | null = null
  private dpr = 1
  private viewW = 1
  private viewH = 1
  private compositeDirty = true
  private tintDirty = true
  private raf = 0
  private stroke: Stroke | null = null
  private splitBefore: { alpha: Uint8Array; line: SplitLine | null } | null = null
  private small: { data: Uint8ClampedArray[]; w: number; h: number } | null = null

  constructor(layers: HTMLCanvasElement[], w: number, h: number) {
    this.layers = layers
    this.w = w
    this.h = h
    this.masks = layers.map(() => makeCanvas(w, h))
    this.splitLines = layers.map(() => null)
    this.composite = makeCanvas(w, h)
    this.tmp = makeCanvas(w, h)
    this.tint = makeCanvas(w, h)
  }

  // ---- events ----

  subscribe(fn: () => void) {
    this.listeners.add(fn)
    return () => void this.listeners.delete(fn)
  }

  private emit() {
    this.listeners.forEach((fn) => fn())
  }

  // ---- display & view ----

  attach(display: HTMLCanvasElement) {
    this.display = display
    this.requestRender()
  }

  resize(cssW: number, cssH: number, dpr: number) {
    const keepZoom = this.view.scale / this.fitScale
    this.viewW = Math.max(1, cssW)
    this.viewH = Math.max(1, cssH)
    this.dpr = dpr
    if (this.display) {
      this.display.width = Math.round(this.viewW * dpr)
      this.display.height = Math.round(this.viewH * dpr)
    }
    this.fitScale = Math.min(this.viewW / this.w, this.viewH / this.h)
    const scale = this.fitScale * (Number.isFinite(keepZoom) ? keepZoom : 1)
    this.view = { scale, ox: (this.viewW - this.w * scale) / 2, oy: (this.viewH - this.h * scale) / 2 }
    this.clampView()
    this.requestRender()
    this.emit()
  }

  get zoom() {
    return this.view.scale / this.fitScale
  }

  resetView() {
    const scale = this.fitScale
    this.view = { scale, ox: (this.viewW - this.w * scale) / 2, oy: (this.viewH - this.h * scale) / 2 }
    this.requestRender()
    this.emit()
  }

  private clampView() {
    const v = this.view
    v.scale = Math.min(this.fitScale * 10, Math.max(this.fitScale, v.scale))
    const iw = this.w * v.scale
    const ih = this.h * v.scale
    v.ox = iw <= this.viewW ? (this.viewW - iw) / 2 : Math.min(0, Math.max(this.viewW - iw, v.ox))
    v.oy = ih <= this.viewH ? (this.viewH - ih) / 2 : Math.min(0, Math.max(this.viewH - ih, v.oy))
  }

  /** Zooms by `factor` around a screen point and pans by (dx, dy). */
  pinch(cx: number, cy: number, factor: number, dx: number, dy: number) {
    const v = this.view
    const px = (cx - v.ox) / v.scale
    const py = (cy - v.oy) / v.scale
    v.scale *= factor
    v.scale = Math.min(this.fitScale * 10, Math.max(this.fitScale, v.scale))
    v.ox = cx - px * v.scale + dx
    v.oy = cy - py * v.scale + dy
    this.clampView()
    this.requestRender()
    this.emit()
  }

  pan(dx: number, dy: number) {
    this.view.ox += dx
    this.view.oy += dy
    this.clampView()
    this.requestRender()
    this.emit()
  }

  screenToImage(x: number, y: number) {
    return { x: (x - this.view.ox) / this.view.scale, y: (y - this.view.oy) / this.view.scale }
  }

  imageToScreen(x: number, y: number) {
    return { x: this.view.ox + x * this.view.scale, y: this.view.oy + y * this.view.scale }
  }

  // ---- rendering ----

  requestRender(compositeChanged = false) {
    if (compositeChanged) {
      this.compositeDirty = true
      this.tintDirty = true
    }
    if (this.raf) return
    this.raf = requestAnimationFrame(() => {
      this.raf = 0
      this.render()
    })
  }

  private renderComposite() {
    const ctx = ctx2d(this.composite)
    const tctx = ctx2d(this.tmp)
    const drawMasked = (layer: number) => {
      tctx.globalCompositeOperation = 'copy'
      tctx.drawImage(this.layers[layer], 0, 0)
      tctx.globalCompositeOperation = 'destination-in'
      tctx.drawImage(this.masks[layer], 0, 0)
      ctx.drawImage(this.tmp, 0, 0)
    }
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(this.layers[0], 0, 0)
    ctx.globalCompositeOperation = 'source-over'
    for (let i = 1; i < this.layers.length; i++) drawMasked(i)
    drawMasked(0)
    this.compositeDirty = false
  }

  /** Tints where the active shot actually shows in the photo, after everything stacked over it. */
  private renderTint() {
    const ctx = ctx2d(this.tint)
    const active = this.active
    ctx.globalCompositeOperation = 'copy'
    ctx.fillStyle = TINT
    ctx.fillRect(0, 0, this.w, this.h)
    if (active > 0) {
      ctx.globalCompositeOperation = 'destination-in'
      ctx.drawImage(this.masks[active], 0, 0)
    }
    ctx.globalCompositeOperation = 'destination-out'
    for (const layer of this.coversOf(active)) ctx.drawImage(this.masks[layer], 0, 0)
    if (active === 0) {
      const tctx = ctx2d(this.tmp)
      tctx.globalCompositeOperation = 'copy'
      tctx.fillStyle = TINT
      tctx.fillRect(0, 0, this.w, this.h)
      tctx.globalCompositeOperation = 'destination-in'
      tctx.drawImage(this.masks[0], 0, 0)
      ctx.globalCompositeOperation = 'source-over'
      ctx.drawImage(this.tmp, 0, 0)
    }
    ctx.globalCompositeOperation = 'source-over'
    this.tintDirty = false
  }

  /**
   * Layers drawn over `layer`: every later shot, plus the base's in-front mask. For the base
   * itself, every other shot (its in-front mask is handled separately).
   */
  private coversOf(layer: number): number[] {
    const out: number[] = []
    for (let i = Math.max(1, layer + 1); i < this.layers.length; i++) out.push(i)
    if (layer > 0) out.push(0)
    return out
  }

  render() {
    if (this.compositeDirty) this.renderComposite()
    const display = this.display
    if (!display) return
    const ctx = ctx2d(display)
    const { dpr, view } = this
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.clearRect(0, 0, display.width, display.height)
    ctx.setTransform(dpr * view.scale, 0, 0, dpr * view.scale, dpr * view.ox, dpr * view.oy)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = view.scale < 1 ? 'high' : 'low'
    ctx.drawImage(this.composite, 0, 0)
    if (this.showMask) {
      if (this.tintDirty) this.renderTint()
      ctx.globalAlpha = 0.42
      ctx.drawImage(this.tint, 0, 0)
      ctx.globalAlpha = 1
    }
    if (this.cursor) {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      const p = this.imageToScreen(this.cursor.x, this.cursor.y)
      const r = this.cursor.r * view.scale
      ctx.beginPath()
      ctx.arc(p.x, p.y, r, 0, Math.PI * 2)
      ctx.lineWidth = 3
      ctx.strokeStyle = 'rgba(0,0,0,0.35)'
      ctx.stroke()
      ctx.lineWidth = 1.5
      ctx.strokeStyle = 'rgba(255,255,255,0.9)'
      ctx.stroke()
    }
    this.onRender?.()
  }

  /** Magnified view around a screen point, drawn into a small square canvas. */
  drawLoupe(canvas: HTMLCanvasElement, sx: number, sy: number, magnify = 2) {
    const ctx = ctx2d(canvas)
    const size = canvas.width
    const p = this.screenToImage(sx, sy)
    const span = size / this.dpr / (this.view.scale * magnify)
    const k = size / span
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    ctx.fillStyle = '#0b0c0f'
    ctx.fillRect(0, 0, size, size)
    ctx.setTransform(k, 0, 0, k, size / 2 - p.x * k, size / 2 - p.y * k)
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(this.composite, 0, 0)
    if (this.showMask) {
      ctx.globalAlpha = 0.42
      ctx.drawImage(this.tint, 0, 0)
      ctx.globalAlpha = 1
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0)
    if (this.cursor) {
      ctx.beginPath()
      ctx.arc(size / 2, size / 2, this.cursor.r * k, 0, Math.PI * 2)
      ctx.lineWidth = 2 * this.dpr
      ctx.strokeStyle = 'rgba(255,255,255,0.85)'
      ctx.stroke()
    }
    ctx.fillStyle = 'rgba(255,255,255,0.9)'
    ctx.fillRect(size / 2 - this.dpr, size / 2 - this.dpr, 2 * this.dpr, 2 * this.dpr)
  }

  setShowMask(on: boolean) {
    if (this.showMask === on) return
    this.showMask = on
    this.requestRender()
  }

  setActive(layer: number) {
    if (layer < 0 || layer >= this.layers.length) return
    this.active = layer
    this.tintDirty = true
    this.requestRender()
    this.emit()
  }

  replaceLayers(layers: HTMLCanvasElement[]) {
    this.layers.forEach((c, i) => c !== layers[i] && releaseCanvas(c))
    this.layers = layers
    this.small = null
    this.requestRender(true)
  }

  // ---- mask data ----

  getMaskAlpha(layer: number): Uint8Array {
    const mask = this.masks[layer]
    const data = ctx2d(mask).getImageData(0, 0, this.w, this.h).data
    const out = new Uint8Array(this.w * this.h)
    for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + 3]
    return out
  }

  putMaskAlpha(layer: number, alpha: Uint8Array) {
    const mask = this.masks[layer]
    const img = new ImageData(this.w, this.h)
    for (let i = 0; i < alpha.length; i++) {
      const j = i * 4
      img.data[j] = 255
      img.data[j + 1] = 255
      img.data[j + 2] = 255
      img.data[j + 3] = alpha[i]
    }
    ctx2d(mask).putImageData(img, 0, 0)
    this.maskChanged(layer)
  }

  /** Writes a 0..1 plane (any size) into a layer's mask, scaling to fit. */
  setMaskFromPlane(layer: number, p: Plane) {
    const src = makeCanvas(p.w, p.h)
    const img = new ImageData(p.w, p.h)
    for (let i = 0; i < p.w * p.h; i++) {
      const j = i * 4
      img.data[j] = 255
      img.data[j + 1] = 255
      img.data[j + 2] = 255
      img.data[j + 3] = Math.round(Math.min(1, Math.max(0, p.data[i])) * 255)
    }
    ctx2d(src).putImageData(img, 0, 0)
    const ctx = ctx2d(this.masks[layer])
    ctx.globalCompositeOperation = 'copy'
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(src, 0, 0, this.w, this.h)
    ctx.globalCompositeOperation = 'source-over'
    releaseCanvas(src)
    this.maskChanged(layer)
  }

  async loadMask(layer: number, blob: Blob) {
    const bmp = await loadBitmap(blob)
    const ctx = ctx2d(this.masks[layer])
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(bmp, 0, 0, this.w, this.h)
    ctx.globalCompositeOperation = 'source-over'
    closeBitmap(bmp)
    this.requestRender(true)
  }

  maskBlob(layer: number): Promise<Blob> {
    return toBlob(this.masks[layer], 'image/png')
  }

  private maskChanged(layer: number) {
    this.defaultSplits.delete(layer)
    this.requestRender(true)
    this.onMaskChanged?.(layer)
  }

  private readPatch(p: MaskPatch): MaskPatch {
    const src = ctx2d(this.masks[p.layer]).getImageData(p.x, p.y, p.w, p.h).data
    const data = new Uint8Array(p.w * p.h)
    for (let i = 0; i < data.length; i++) data[i] = src[i * 4 + 3]
    return { ...p, data, line: this.splitLines[p.layer] }
  }

  private writePatch(p: MaskPatch) {
    const img = new ImageData(p.w, p.h)
    for (let i = 0; i < p.data.length; i++) {
      const j = i * 4
      img.data[j] = 255
      img.data[j + 1] = 255
      img.data[j + 2] = 255
      img.data[j + 3] = p.data[i]
    }
    ctx2d(this.masks[p.layer]).putImageData(img, p.x, p.y)
    this.splitLines[p.layer] = p.line ?? null
    this.maskChanged(p.layer)
  }

  /** Records the edit from `before` to the current masks as one undo step. */
  private recordEdit(before: Map<number, Uint8Array>, lines: Map<number, SplitLine | null>) {
    const patches: MaskPatch[] = []
    for (const [layer, alpha] of before) {
      const patch = changedPatch(layer, alpha, this.getMaskAlpha(layer), this.w, this.h)
      if (!patch) continue
      patch.line = lines.get(layer) ?? null
      patches.push(patch)
      this.onMaskChanged?.(layer)
    }
    this.history.record(patches)
  }

  // ---- first cuts ----

  private smallImages() {
    if (!this.small) {
      const s = fitSize(this.w, this.h, ANALYZE_MAX)
      const data = this.layers.map((c) => {
        const small = drawScaled(c, s.w, s.h)
        const d = ctx2d(small, { willReadFrequently: true }).getImageData(0, 0, s.w, s.h).data
        releaseCanvas(small)
        return d
      })
      this.small = { data, w: s.w, h: s.h }
    }
    return this.small
  }

  /**
   * Starts every shot over with one straight cut placed between the clones, and sends the base
   * back behind the others.
   */
  resetCuts(softness: number, recordHistory = true) {
    const { data, w, h } = this.smallImages()
    const cuts = placeCuts(findPeople(data, w, h))
    const before = new Map<number, Uint8Array>()
    const lines = new Map<number, SplitLine | null>()
    if (recordHistory) {
      this.masks.forEach((_, i) => {
        before.set(i, this.getMaskAlpha(i))
        lines.set(i, this.splitLines[i])
      })
    }
    ctx2d(this.masks[0]).clearRect(0, 0, this.w, this.h)
    this.splitLines[0] = null
    this.maskChanged(0)
    cuts.forEach((line, i) => line && this.drawSplit(i, line, softness))
    if (recordHistory) this.recordEdit(before, lines)
    this.emit()
  }

  /** Normalized center and horizontal extent of the revealed part of a layer's mask. */
  maskStats(layer: number) {
    const s = fitSize(this.w, this.h, 120)
    const small = drawScaled(this.masks[layer], s.w, s.h)
    const d = ctx2d(small, { willReadFrequently: true }).getImageData(0, 0, s.w, s.h).data
    releaseCanvas(small)
    const p: Plane = { data: new Float32Array(s.w * s.h), w: s.w, h: s.h }
    for (let i = 0; i < p.data.length; i++) p.data[i] = d[i * 4 + 3] / 255
    return planeStats(p)
  }

  // ---- brush ----

  /**
   * Reveal brings the active shot to the front where painted, clearing whatever sits over it.
   * Hide takes the active shot away, letting the shots beneath show through.
   */
  beginStroke(sx: number, sy: number, mode: BrushMode, screenRadius: number, softness: number) {
    const layer = this.active
    const p = this.screenToImage(sx, sy)
    // The base's in-front mask is already on top of everything, so it needs nothing cleared.
    const covers = mode === 'reveal' && layer > 0 ? this.coversOf(layer) : []
    const before = new Map<number, Uint8Array>()
    for (const l of [layer, ...covers]) before.set(l, this.getMaskAlpha(l))
    this.stroke = {
      layer,
      mode,
      radius: screenRadius / this.view.scale,
      hardness: Math.max(0, Math.min(0.98, 1 - softness)),
      last: p,
      covers,
      before,
    }
    this.cursor = { ...p, r: this.stroke.radius }
    this.showMask = true
    this.dab(p.x, p.y)
    this.requestRender(true)
  }

  strokeTo(sx: number, sy: number) {
    const s = this.stroke
    if (!s) return
    const p = this.screenToImage(sx, sy)
    const dist = Math.hypot(p.x - s.last.x, p.y - s.last.y)
    const spacing = Math.max(0.75, s.radius * 0.18)
    if (dist >= spacing) {
      const steps = Math.floor(dist / spacing)
      for (let k = 1; k <= steps; k++) {
        const t = (k * spacing) / dist
        this.dab(s.last.x + (p.x - s.last.x) * t, s.last.y + (p.y - s.last.y) * t)
      }
      const t = (steps * spacing) / dist
      s.last = { x: s.last.x + (p.x - s.last.x) * t, y: s.last.y + (p.y - s.last.y) * t }
    }
    this.cursor = { ...p, r: s.radius }
    this.requestRender(true)
  }

  endStroke() {
    const s = this.stroke
    if (!s) return
    this.stroke = null
    this.cursor = null
    this.showMask = false
    const lines = new Map<number, SplitLine | null>()
    for (const l of s.before.keys()) {
      lines.set(l, this.splitLines[l])
      this.splitLines[l] = null
    }
    this.recordEdit(s.before, lines)
    this.requestRender(true)
    this.emit()
  }

  /** Abandons the current stroke (e.g. a second finger landed to pinch). */
  cancelStroke() {
    const s = this.stroke
    if (!s) return
    this.stroke = null
    this.cursor = null
    this.showMask = false
    for (const [l, alpha] of s.before) this.putMaskAlpha(l, alpha)
  }

  get painting() {
    return this.stroke !== null
  }

  private dab(x: number, y: number) {
    const s = this.stroke!
    const paint = (layer: number, op: GlobalCompositeOperation) => {
      const ctx = ctx2d(this.masks[layer])
      const g = ctx.createRadialGradient(x, y, s.radius * s.hardness, x, y, s.radius)
      g.addColorStop(0, 'rgba(255,255,255,1)')
      g.addColorStop(0.5, 'rgba(255,255,255,0.6)')
      g.addColorStop(1, 'rgba(255,255,255,0)')
      ctx.globalCompositeOperation = op
      ctx.fillStyle = g
      ctx.beginPath()
      ctx.arc(x, y, s.radius, 0, Math.PI * 2)
      ctx.fill()
      ctx.globalCompositeOperation = 'source-over'
    }
    paint(s.layer, s.mode === 'reveal' ? 'source-over' : 'destination-out')
    for (const layer of s.covers) paint(layer, 'destination-out')
  }

  // ---- split line ----

  /** The split line to show for the active layer, created on first use. */
  splitFor(layer: number): SplitLine {
    const existing = this.splitLines[layer] ?? this.defaultSplits.get(layer)
    if (existing) return existing
    const line = this.defaultSplit(layer)
    this.defaultSplits.set(layer, line)
    return line
  }

  private defaultSplit(layer: number): SplitLine {
    // Start the cut just beside the shot's visible area, on the side facing the middle of the
    // frame, so it doesn't slice through it. Side +1 reveals the left of a vertical line.
    const stats = this.maskStats(layer)
    if (!stats) return { x: 0.5, y: 0.5, angle: Math.PI / 2, side: 1 }
    const gap = 0.03
    return stats.x < 0.5
      ? { x: Math.min(0.97, stats.x1 + gap), y: stats.y, angle: Math.PI / 2, side: 1 }
      : { x: Math.max(0.03, stats.x0 - gap), y: stats.y, angle: Math.PI / 2, side: -1 }
  }

  beginSplitEdit() {
    this.splitBefore = { alpha: this.getMaskAlpha(this.active), line: this.splitLines[this.active] }
  }

  applySplit(line: SplitLine, softness: number) {
    this.drawSplit(this.active, line, softness)
    this.emit()
  }

  private drawSplit(layer: number, line: SplitLine, softness: number) {
    this.splitLines[layer] = line
    const s = fitSize(this.w, this.h, 720)
    const feather = 1 + softness * Math.min(s.w, s.h) * 0.3
    this.setMaskFromPlane(layer, splitMask(s.w, s.h, line, feather))
  }

  cancelSplitEdit() {
    const before = this.splitBefore
    if (!before) return
    this.putMaskAlpha(this.active, before.alpha)
    this.splitBefore = null
    this.splitLines[this.active] = before.line
    this.emit()
  }

  endSplitEdit() {
    const before = this.splitBefore
    if (!before) return
    this.splitBefore = null
    this.recordEdit(new Map([[this.active, before.alpha]]), new Map([[this.active, before.line]]))
    this.emit()
  }

  // ---- history ----

  undo() {
    const step = this.history.undo((p) => this.readPatch(p))
    if (step) {
      step.forEach((p) => this.writePatch(p))
      this.emit()
    }
  }

  redo() {
    const step = this.history.redo((p) => this.readPatch(p))
    if (step) {
      step.forEach((p) => this.writePatch(p))
      this.emit()
    }
  }

  // ---- output ----

  async thumbnail(maxSide = 480): Promise<Blob> {
    if (this.compositeDirty) this.renderComposite()
    const s = fitSize(this.w, this.h, maxSide)
    const c = drawScaled(this.composite, s.w, s.h)
    try {
      return await toBlob(c, 'image/jpeg', 0.82)
    } finally {
      releaseCanvas(c)
    }
  }

  allMaskAlphas(): Uint8Array[] {
    return this.masks.map((_, i) => this.getMaskAlpha(i))
  }

  destroy() {
    cancelAnimationFrame(this.raf)
    this.listeners.clear()
    ;[...this.layers, ...this.masks, this.composite, this.tmp, this.tint].forEach((c) => releaseCanvas(c))
    this.display = null
  }
}
