import { runExport, type ExportJob } from '../editor/exportRunner'
import type { WorkerMessage } from '../editor/blend.worker'
import { getShotBlob } from '../storage/projects'
import type { Project } from '../types'

const workerSupported = () =>
  typeof Worker !== 'undefined' &&
  typeof OffscreenCanvas !== 'undefined' &&
  typeof OffscreenCanvas.prototype.getContext === 'function'

function inWorker(job: ExportJob, onProgress: (f: number) => void): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../editor/blend.worker.ts', import.meta.url), { type: 'module' })
    const finish = () => worker.terminate()
    worker.onmessage = (e: MessageEvent<WorkerMessage>) => {
      const msg = e.data
      if (msg.type === 'progress') onProgress(msg.value)
      else if (msg.type === 'done') {
        finish()
        resolve(msg.blob)
      } else {
        finish()
        reject(new Error(msg.message))
      }
    }
    worker.onerror = (e) => {
      finish()
      reject(new Error(e.message || 'Export worker failed'))
    }
    worker.postMessage(job)
  })
}

/** Renders the full-resolution blended photo for a project. */
export async function exportFinal(
  project: Project,
  masks: { w: number; h: number; alphas: Uint8Array[] },
  onProgress: (f: number) => void,
): Promise<Blob> {
  const processing = project.processing
  if (!processing) throw new Error('Project has not been prepared')
  const shots = await Promise.all(project.shots.map((s) => getShotBlob(s.id)))
  if (shots.some((b) => !b)) throw new Error('A photo in this project is missing')

  const job: ExportJob = {
    shots: shots as Blob[],
    shifts: processing.shifts,
    crop: processing.crop,
    color: project.lightMatch ? processing.color : null,
    maskW: masks.w,
    maskH: masks.h,
    alphas: masks.alphas,
    quality: 0.93,
  }

  if (workerSupported()) {
    try {
      return await inWorker(job, onProgress)
    } catch (e) {
      console.warn('Worker export failed, retrying on main thread', e)
    }
  }
  return runExport(job, onProgress)
}
