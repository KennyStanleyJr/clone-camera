import type { ColorParams, Rect, Shift } from '../types'
import { multibandBlend } from './blend'
import { applyColor, isIdentity } from './colorMatch'

export interface ExportJob {
  shots: Blob[]
  shifts: Shift[]
  crop: Rect
  color: ColorParams[] | null
  maskW: number
  maskH: number
  alphas: Uint8Array[]
  quality: number
}

type AnyCanvas = OffscreenCanvas | HTMLCanvasElement
type AnyContext = OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D

function canvas(w: number, h: number): AnyCanvas {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h)
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

function context(c: AnyCanvas): AnyContext {
  const ctx = c.getContext('2d', { willReadFrequently: true }) as AnyContext | null
  if (!ctx) throw new Error('Canvas 2D is not available')
  return ctx
}

function release(c: AnyCanvas) {
  c.width = 1
  c.height = 1
}

async function decode(blob: Blob): Promise<ImageBitmap> {
  return createImageBitmap(blob)
}

async function encode(c: AnyCanvas, quality: number): Promise<Blob> {
  if ('convertToBlob' in c) return c.convertToBlob({ type: 'image/jpeg', quality })
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('Could not encode image'))), 'image/jpeg', quality),
  )
}

/** Renders the final full-resolution photo. Runs in a worker when possible, otherwise on the main thread. */
export async function runExport(job: ExportJob, onProgress?: (f: number) => void): Promise<Blob> {
  const { crop, shifts } = job
  const W = crop.w
  const H = crop.h
  const work = canvas(W, H)
  const ctx = context(work)

  const getLayer = async (i: number) => {
    const bmp = await decode(job.shots[i])
    ctx.globalCompositeOperation = 'copy'
    ctx.drawImage(bmp, -(crop.x + shifts[i].dx), -(crop.y + shifts[i].dy))
    ctx.globalCompositeOperation = 'source-over'
    bmp.close()
    const data = ctx.getImageData(0, 0, W, H).data
    const color = job.color?.[i]
    if (i > 0 && color && !isIdentity(color)) applyColor(data, color)
    return data
  }

  try {
    const out = await multibandBlend(
      { width: W, height: H, maskW: job.maskW, maskH: job.maskH, alphas: job.alphas },
      getLayer,
      (f) => onProgress?.(f * 0.92),
    )
    ctx.putImageData(new ImageData(out as Uint8ClampedArray<ArrayBuffer>, W, H), 0, 0)
    const blob = await encode(work, job.quality)
    onProgress?.(1)
    return blob
  } finally {
    release(work)
  }
}
