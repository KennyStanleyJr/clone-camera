import { useCallback, useEffect, useRef, useState } from 'react'

export type Facing = 'environment' | 'user'
export type CameraStatus = 'starting' | 'ready' | 'error'

const highRes: MediaTrackConstraints = {
  width: { ideal: 4032 },
  height: { ideal: 3024 },
  aspectRatio: { ideal: 4 / 3 },
}

async function openStream(facing: Facing): Promise<MediaStream> {
  const attempts: MediaTrackConstraints[] = [
    { facingMode: { ideal: facing }, ...highRes },
    { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1440 } },
    { facingMode: facing },
  ]
  let lastError: unknown
  for (const video of attempts) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video, audio: false })
    } catch (e) {
      lastError = e
      if (e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) throw e
    }
  }
  throw lastError
}

function describeError(e: unknown): string {
  if (!window.isSecureContext) return 'The camera needs a secure (https) connection.'
  if (!navigator.mediaDevices?.getUserMedia) return 'This browser can’t access the camera.'
  if (e instanceof DOMException) {
    if (e.name === 'NotAllowedError') return 'Camera access was denied. Allow it in Settings › Safari › Camera, then try again.'
    if (e.name === 'NotFoundError') return 'No camera was found on this device.'
    if (e.name === 'NotReadableError') return 'The camera is busy in another app.'
  }
  return 'Couldn’t start the camera.'
}

export function useCamera(facing: Facing) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const [status, setStatus] = useState<CameraStatus>('starting')
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  const retry = useCallback(() => setAttempt((a) => a + 1), [])

  useEffect(() => {
    let cancelled = false
    setStatus('starting')

    const stop = () => {
      streamRef.current?.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }

    ;(async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) throw new Error('unsupported')
        const stream = await openStream(facing)
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop())
          return
        }
        streamRef.current = stream
        const video = videoRef.current
        if (video) {
          video.srcObject = stream
          await video.play().catch(() => {})
          if (!video.videoWidth) {
            await new Promise<void>((r) => video.addEventListener('loadedmetadata', () => r(), { once: true }))
          }
        }
        stream.getVideoTracks()[0]?.addEventListener('ended', () => !cancelled && retry())
        if (!cancelled) setStatus('ready')
      } catch (e) {
        if (cancelled) return
        setError(describeError(e))
        setStatus('error')
      }
    })()

    // iOS suspends the camera in the background; restart it when we come back.
    const onVisible = () => {
      if (document.visibilityState === 'visible') {
        const track = streamRef.current?.getVideoTracks()[0]
        if (!track || track.readyState === 'ended') retry()
        else videoRef.current?.play().catch(() => {})
      }
    }
    document.addEventListener('visibilitychange', onVisible)

    return () => {
      cancelled = true
      document.removeEventListener('visibilitychange', onVisible)
      stop()
    }
  }, [facing, attempt, retry])

  const getTrack = useCallback(() => streamRef.current?.getVideoTracks()[0] ?? null, [])

  return { videoRef, status, error, retry, getTrack }
}

/**
 * Best effort: freeze exposure, white balance and focus after the first shot so later shots match.
 * Browsers that don't support these constraints simply ignore them.
 */
export async function lockCameraSettings(track: MediaStreamTrack | null) {
  if (!track || typeof track.getCapabilities !== 'function') return
  const caps = track.getCapabilities() as Record<string, unknown>
  const advanced: Record<string, string>[] = []
  for (const key of ['exposureMode', 'whiteBalanceMode', 'focusMode']) {
    const modes = caps[key]
    if (Array.isArray(modes) && modes.includes('manual')) advanced.push({ [key]: 'manual' })
  }
  if (!advanced.length) return
  try {
    await track.applyConstraints({ advanced } as MediaTrackConstraints)
  } catch {
    // Unsupported on this device.
  }
}

export async function unlockCameraSettings(track: MediaStreamTrack | null) {
  if (!track || typeof track.getCapabilities !== 'function') return
  const caps = track.getCapabilities() as Record<string, unknown>
  const advanced: Record<string, string>[] = []
  for (const key of ['exposureMode', 'whiteBalanceMode', 'focusMode']) {
    const modes = caps[key]
    if (Array.isArray(modes) && modes.includes('continuous')) advanced.push({ [key]: 'continuous' })
  }
  if (!advanced.length) return
  try {
    await track.applyConstraints({ advanced } as MediaTrackConstraints)
  } catch {
    // Unsupported on this device.
  }
}
