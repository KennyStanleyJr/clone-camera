export interface Point {
  x: number
  y: number
}

export interface GestureHandlers {
  /** A single finger went down. */
  onStart(p: Point): void
  /** The single finger moved; `points` includes coalesced samples for smooth strokes. */
  onMove(p: Point, points: Point[]): void
  onEnd(): void
  /** A second finger landed, so whatever the first finger started should be undone. */
  onCancel(): void
  /** Two-finger gesture: zoom by `factor` around `center` and pan by (dx, dy). */
  onPinch(center: Point, factor: number, dx: number, dy: number): void
}

type State = 'idle' | 'one' | 'pinch' | 'done'

/**
 * Pointer handling for the editor canvas. After a pinch ends, the remaining finger is ignored
 * until every finger lifts, so zooming never leaves a stray brush mark.
 */
export function attachGestures(el: HTMLElement, handlers: GestureHandlers): () => void {
  const pointers = new Map<number, Point>()
  let state: State = 'idle'
  let lastCenter: Point = { x: 0, y: 0 }
  let lastDist = 1

  const local = (e: PointerEvent): Point => {
    const r = el.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const pinchMetrics = () => {
    const [a, b] = [...pointers.values()]
    return {
      center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
      dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    }
  }

  const down = (e: PointerEvent) => {
    e.preventDefault()
    try {
      el.setPointerCapture(e.pointerId)
    } catch {
      // Capture is a nicety; moves still arrive while the finger stays on the canvas.
    }
    pointers.set(e.pointerId, local(e))
    if (pointers.size === 1 && state === 'idle') {
      state = 'one'
      handlers.onStart(local(e))
    } else if (pointers.size === 2) {
      if (state === 'one') handlers.onCancel()
      state = 'pinch'
      const m = pinchMetrics()
      lastCenter = m.center
      lastDist = m.dist
    }
  }

  const move = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return
    e.preventDefault()
    const p = local(e)
    pointers.set(e.pointerId, p)
    if (state === 'one') {
      const r = el.getBoundingClientRect()
      const samples = e.getCoalescedEvents?.() ?? []
      const points = samples.length
        ? samples.map((s) => ({ x: s.clientX - r.left, y: s.clientY - r.top }))
        : [p]
      handlers.onMove(p, points)
    } else if (state === 'pinch' && pointers.size >= 2) {
      const m = pinchMetrics()
      handlers.onPinch(m.center, m.dist / lastDist, m.center.x - lastCenter.x, m.center.y - lastCenter.y)
      lastCenter = m.center
      lastDist = m.dist
    }
  }

  const up = (e: PointerEvent) => {
    if (!pointers.has(e.pointerId)) return
    pointers.delete(e.pointerId)
    if (state === 'one') {
      handlers.onEnd()
      state = 'idle'
    } else if (state === 'pinch') {
      state = pointers.size ? 'done' : 'idle'
    } else if (state === 'done' && !pointers.size) {
      state = 'idle'
    }
  }

  el.addEventListener('pointerdown', down)
  el.addEventListener('pointermove', move)
  el.addEventListener('pointerup', up)
  el.addEventListener('pointercancel', up)
  return () => {
    el.removeEventListener('pointerdown', down)
    el.removeEventListener('pointermove', move)
    el.removeEventListener('pointerup', up)
    el.removeEventListener('pointercancel', up)
  }
}
