export interface ShotMeta {
  id: string
  width: number
  height: number
  createdAt: number
}

/** Offset such that shot(p + shift) lines up with the base shot at p, in full-res pixels. */
export interface Shift {
  dx: number
  dy: number
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export type RGB = [number, number, number]

/** Per-channel linear correction: out = gain * in + bias. */
export interface ColorParams {
  gain: RGB
  bias: RGB
}

export interface Processing {
  /** Shot ids this processing was computed for, in order. */
  shotIds: string[]
  autoAlign: boolean
  shifts: Shift[]
  /** Crop in full-res base coordinates covering the area every shot can fill. */
  crop: Rect
  color: ColorParams[]
}

export interface Project {
  id: string
  createdAt: number
  updatedAt: number
  shots: ShotMeta[]
  lightMatch: boolean
  autoAlign: boolean
  processing?: Processing
  /** Mask size (work resolution, crop frame). Present when masks are saved. */
  maskSize?: { w: number; h: number }
}

export const MAX_SHOTS = 5
export const MIN_SHOTS = 2
