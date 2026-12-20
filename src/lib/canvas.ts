import { toGray, type Plane } from './image'

export function makeCanvas(w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w))
  c.height = Math.max(1, Math.round(h))
  return c
}

export function ctx2d(c: HTMLCanvasElement, opts?: CanvasRenderingContext2DSettings): CanvasRenderingContext2D {
  const ctx = c.getContext('2d', opts)
  if (!ctx) throw new Error('Canvas 2D is not available')
  return ctx
}

/** Frees the backing store immediately; iOS has a tight total canvas memory budget. */
export function releaseCanvas(c: HTMLCanvasElement | null | undefined) {
  if (!c) return
  c.width = 1
  c.height = 1
}

export function toBlob(c: HTMLCanvasElement, type = 'image/jpeg', quality = 0.92): Promise<Blob> {
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), type, quality),
  )
}

export async function loadBitmap(blob: Blob): Promise<ImageBitmap | HTMLImageElement> {
  if ('createImageBitmap' in window) {
    try {
      return await createImageBitmap(blob)
    } catch {
      // Fall through to <img> decoding.
    }
  }
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return img
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function closeBitmap(b: ImageBitmap | HTMLImageElement) {
  if ('close' in b) b.close()
}

/** Draws a source scaled to the given size and returns the canvas. */
export function drawScaled(src: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const c = makeCanvas(w, h)
  const ctx = ctx2d(c)
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(src, 0, 0, c.width, c.height)
  return c
}

export function grayOf(c: HTMLCanvasElement): Plane {
  const data = ctx2d(c, { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data
  return toGray(data, c.width, c.height)
}

export function fitSize(w: number, h: number, maxSide: number) {
  const s = Math.min(1, maxSide / Math.max(w, h))
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), scale: s }
}
