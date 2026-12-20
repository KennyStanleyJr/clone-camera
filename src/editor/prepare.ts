import { closeBitmap, ctx2d, drawScaled, fitSize, grayOf, loadBitmap, makeCanvas, releaseCanvas } from '../lib/canvas'
import { getShotBlob } from '../storage/projects'
import type { ColorParams, Processing, Project, Shift } from '../types'
import { estimateShift } from './align'
import { applyColor, IDENTITY_COLOR, isIdentity, matchColor } from './colorMatch'
import { commonCrop } from './geometry'

/** Longest side of the editing canvases. Keeps several layers within iOS canvas memory limits. */
export const WORK_MAX = 1440
const ALIGN_MAX = 1024

export interface Prepared {
  project: Project
  /** Aligned, cropped (and optionally light-matched) shots at work resolution. Index 0 is the base. */
  layers: HTMLCanvasElement[]
  /** Work canvas size. */
  w: number
  h: number
  /** Full-res pixels per work pixel. */
  scale: number
}

function processingIsCurrent(project: Project): project is Project & { processing: Processing } {
  const p = project.processing
  return (
    !!p &&
    p.autoAlign === project.autoAlign &&
    p.shotIds.length === project.shots.length &&
    p.shotIds.every((id, i) => id === project.shots[i].id)
  )
}

export async function prepareProject(project: Project, onProgress?: (f: number) => void): Promise<Prepared> {
  const { width: W, height: H } = project.shots[0]
  const work = fitSize(W, H, WORK_MAX)
  const s = work.w / W

  // Decode every shot once into an uncropped work-size canvas.
  const full: HTMLCanvasElement[] = []
  for (let i = 0; i < project.shots.length; i++) {
    const blob = await getShotBlob(project.shots[i].id)
    if (!blob) throw new Error('A photo in this project is missing')
    const bmp = await loadBitmap(blob)
    full.push(drawScaled(bmp, work.w, work.h))
    closeBitmap(bmp)
    onProgress?.(((i + 1) / project.shots.length) * 0.5)
  }

  try {
    let processing: Processing
    let next = project
    const computeColor = !processingIsCurrent(project)
    if (processingIsCurrent(project)) {
      processing = project.processing
    } else {
      let shifts: Shift[] = full.map(() => ({ dx: 0, dy: 0 }))
      if (project.autoAlign && full.length > 1) {
        const a = fitSize(W, H, ALIGN_MAX)
        const grays = full.map((c) => {
          const small = drawScaled(c, a.w, a.h)
          const g = grayOf(small)
          releaseCanvas(small)
          return g
        })
        shifts = grays.map((g, i) => {
          if (i === 0) return { dx: 0, dy: 0 }
          const est = estimateShift(grays[0], g, 0.08)
          if (est.confidence < 0.04) return { dx: 0, dy: 0 }
          return { dx: (est.dx * W) / a.w, dy: (est.dy * H) / a.h }
        })
      }
      processing = {
        shotIds: project.shots.map((x) => x.id),
        autoAlign: project.autoAlign,
        shifts,
        crop: commonCrop(W, H, shifts),
        color: full.map(() => IDENTITY_COLOR),
      }
    }
    onProgress?.(0.7)

    const { crop, shifts } = processing
    const cw = Math.max(1, Math.round(crop.w * s))
    const ch = Math.max(1, Math.round(crop.h * s))
    const layers = full.map((src, i) => {
      const c = makeCanvas(cw, ch)
      const ctx = ctx2d(c, { willReadFrequently: true })
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(src, -(crop.x + shifts[i].dx) * s, -(crop.y + shifts[i].dy) * s)
      return c
    })

    if (computeColor) {
      const baseData = ctx2d(layers[0], { willReadFrequently: true }).getImageData(0, 0, cw, ch).data
      const color: ColorParams[] = layers.map((c, i) => {
        if (i === 0) return IDENTITY_COLOR
        const data = ctx2d(c, { willReadFrequently: true }).getImageData(0, 0, cw, ch).data
        return matchColor(baseData, data, cw * ch, 3)
      })
      processing = { ...processing, color }
      next = { ...project, processing }
    }

    if (project.lightMatch) {
      layers.forEach((c, i) => {
        const params = processing.color[i]
        if (i === 0 || isIdentity(params)) return
        const ctx = ctx2d(c, { willReadFrequently: true })
        const img = ctx.getImageData(0, 0, cw, ch)
        applyColor(img.data, params)
        ctx.putImageData(img, 0, 0)
      })
    }
    onProgress?.(1)
    return { project: next, layers, w: cw, h: ch, scale: 1 / s }
  } finally {
    full.forEach(releaseCanvas)
  }
}
