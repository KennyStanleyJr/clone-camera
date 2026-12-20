export interface HistoryEntry {
  layer: number
  data: Uint8Array
}

/** Undo/redo of mask states, stored as one alpha byte per pixel. */
export class MaskHistory {
  private undoStack: HistoryEntry[] = []
  private redoStack: HistoryEntry[] = []

  constructor(private limit = 25) {}

  get canUndo() {
    return this.undoStack.length > 0
  }

  get canRedo() {
    return this.redoStack.length > 0
  }

  /** Records the state of a layer's mask before a change. */
  record(layer: number, before: Uint8Array) {
    this.undoStack.push({ layer, data: before })
    if (this.undoStack.length > this.limit) this.undoStack.shift()
    this.redoStack = []
  }

  /** Returns the state to restore, saving the current state for redo. */
  undo(current: (layer: number) => Uint8Array): HistoryEntry | null {
    const entry = this.undoStack.pop()
    if (!entry) return null
    this.redoStack.push({ layer: entry.layer, data: current(entry.layer) })
    return entry
  }

  redo(current: (layer: number) => Uint8Array): HistoryEntry | null {
    const entry = this.redoStack.pop()
    if (!entry) return null
    this.undoStack.push({ layer: entry.layer, data: current(entry.layer) })
    return entry
  }

  clear() {
    this.undoStack = []
    this.redoStack = []
  }
}
