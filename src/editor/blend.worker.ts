/// <reference lib="webworker" />
import { runExport, type ExportJob } from './exportRunner'

export type WorkerMessage =
  | { type: 'progress'; value: number }
  | { type: 'done'; blob: Blob }
  | { type: 'error'; message: string }

const post = (msg: WorkerMessage) => (self as unknown as DedicatedWorkerGlobalScope).postMessage(msg)

self.onmessage = async (e: MessageEvent<ExportJob>) => {
  try {
    const blob = await runExport(e.data, (value) => post({ type: 'progress', value }))
    post({ type: 'done', blob })
  } catch (err) {
    post({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}
