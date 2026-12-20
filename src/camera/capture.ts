import { drawScaled, fitSize, grayOf, makeCanvas, ctx2d, releaseCanvas, toBlob } from '../lib/canvas'
import type { Plane } from '../lib/image'

export interface CapturedFrame {
  full: Blob
  thumb: Blob
  width: number
  height: number
  /** Small grayscale copy used for live drift detection. */
  gray: Plane
}

export const DRIFT_SIZE = 128

export async function captureFrame(video: HTMLVideoElement): Promise<CapturedFrame> {
  const width = video.videoWidth
  const height = video.videoHeight
  if (!width || !height) throw new Error('Camera is not ready')
  const canvas = makeCanvas(width, height)
  ctx2d(canvas).drawImage(video, 0, 0, width, height)

  const t = fitSize(width, height, 360)
  const thumbCanvas = drawScaled(canvas, t.w, t.h)
  const d = fitSize(width, height, DRIFT_SIZE)
  const driftCanvas = drawScaled(canvas, d.w, d.h)

  try {
    const [full, thumb] = await Promise.all([toBlob(canvas, 'image/jpeg', 0.95), toBlob(thumbCanvas, 'image/jpeg', 0.8)])
    return { full, thumb, width, height, gray: grayOf(driftCanvas) }
  } finally {
    releaseCanvas(canvas)
    releaseCanvas(thumbCanvas)
    releaseCanvas(driftCanvas)
  }
}

let driftCanvas: HTMLCanvasElement | null = null

/** Small grayscale snapshot of the live video, for comparing against the first shot. */
export function liveGray(video: HTMLVideoElement): Plane | null {
  if (!video.videoWidth) return null
  const d = fitSize(video.videoWidth, video.videoHeight, DRIFT_SIZE)
  if (!driftCanvas || driftCanvas.width !== d.w || driftCanvas.height !== d.h) driftCanvas = makeCanvas(d.w, d.h)
  ctx2d(driftCanvas, { willReadFrequently: true }).drawImage(video, 0, 0, d.w, d.h)
  return grayOf(driftCanvas)
}

let audio: AudioContext | null = null

/** Short tick for countdowns; quietly does nothing where Web Audio is unavailable. */
export function beep(freq = 880, duration = 0.08, volume = 0.18) {
  try {
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext
    if (!Ctx) return
    audio ??= new Ctx()
    if (audio.state === 'suspended') void audio.resume()
    const osc = audio.createOscillator()
    const gain = audio.createGain()
    osc.frequency.value = freq
    osc.type = 'sine'
    const now = audio.currentTime
    gain.gain.setValueAtTime(0, now)
    gain.gain.linearRampToValueAtTime(volume, now + 0.01)
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration)
    osc.connect(gain).connect(audio.destination)
    osc.start(now)
    osc.stop(now + duration + 0.02)
  } catch {
    // Audio is optional.
  }
}

/** Keeps the screen awake while a timed sequence runs (iOS 16.4+). */
export async function requestWakeLock(): Promise<(() => void) | null> {
  try {
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<{ release(): Promise<void> }> } }
    const lock = await nav.wakeLock?.request('screen')
    return lock ? () => void lock.release().catch(() => {}) : null
  } catch {
    return null
  }
}
