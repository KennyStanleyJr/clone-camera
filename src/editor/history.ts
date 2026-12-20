import type { SplitLine } from './masks'

/** A rectangle of one layer's mask, one alpha byte per pixel, and the layer's split line at the time. */
export interface MaskPatch {
  layer: number
  x: number
  y: number
  w: number
  h: number
  data: Uint8Array
  line?: SplitLine | null
}

/** The part of `before` that differs from `after`, or null when nothing changed. */
export function changedPatch(layer: number, before: Uint8Array, after: Uint8Array, width: number, height: number): MaskPatch | null {
  let x0 = width
  let y0 = height
  let x1 = -1
  let y1 = -1
  for (let y = 0; y < height; y++) {
    const row = y * width
    for (let x = 0; x < width; x++) {
      if (before[row + x] !== after[row + x]) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
    }
  }
  if (x1 < 0) return null
  const w = x1 - x0 + 1
  const h = y1 - y0 + 1
  const data = new Uint8Array(w * h)
  for (let y = 0; y < h; y++) data.set(before.subarray((y0 + y) * width + x0, (y0 + y) * width + x0 + w), y * w)
  return { layer, x: x0, y: y0, w, h, data }
}

/** Undo/redo of mask edits. Each step holds only the changed rectangles of the layers it touched. */
export class MaskHistory {
  private undoStack: MaskPatch[][] = []
  private redoStack: MaskPatch[][] = []

  constructor(private limit = 30) {}

  get canUndo() {
    return this.undoStack.length > 0
  }

  get canRedo() {
    return this.redoStack.length > 0
  }

  /** Records the state of the changed areas before an edit. */
  record(patches: MaskPatch[]) {
    if (!patches.length) return
    this.undoStack.push(patches)
    if (this.undoStack.length > this.limit) this.undoStack.shift()
    this.redoStack = []
  }

  /** Returns the patches to restore; `read` captures the same areas as they are now, for redo. */
  undo(read: (p: MaskPatch) => MaskPatch): MaskPatch[] | null {
    const step = this.undoStack.pop()
    if (!step) return null
    this.redoStack.push(step.map(read))
    return step
  }

  redo(read: (p: MaskPatch) => MaskPatch): MaskPatch[] | null {
    const step = this.redoStack.pop()
    if (!step) return null
    this.undoStack.push(step.map(read))
    return step
  }

  clear() {
    this.undoStack = []
    this.redoStack = []
  }
}
