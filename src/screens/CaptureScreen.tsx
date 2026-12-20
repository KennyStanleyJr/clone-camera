import { useCallback, useEffect, useRef, useState } from 'react'
import { beep, captureFrame, liveGray, requestWakeLock, DRIFT_SIZE } from '../camera/capture'
import { lockCameraSettings, unlockCameraSettings, useCamera, type Facing } from '../camera/useCamera'
import { estimateShift } from '../editor/align'
import { drawScaled, fitSize, grayOf, loadBitmap, closeBitmap, releaseCanvas } from '../lib/canvas'
import type { Plane } from '../lib/image'
import {
  deleteMask,
  deleteShot,
  getShotBlob,
  getShotThumb,
  newId,
  putShot,
  saveProject,
} from '../storage/projects'
import { MAX_SHOTS, MIN_SHOTS, type Project, type ShotMeta } from '../types'
import { Icon } from '../ui/Icon'
import { useFitRect } from '../ui/useFitRect'

const TIMER_OPTIONS = [0, 3, 5, 10] as const
const SEQUENCE_OPTIONS = [0, 2, 3, 4, 5] as const
/** Gap between automatic shots when the self-timer is off. */
const SEQUENCE_GAP = 5

interface Settings {
  timer: number
  sequence: number
  ghost: boolean
}

function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem('cc:capture-settings')
    if (raw) return { timer: 5, sequence: 0, ghost: true, ...JSON.parse(raw) }
  } catch {
    // Ignore corrupt settings.
  }
  return { timer: 5, sequence: 0, ghost: true }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function grayFromBlob(blob: Blob): Promise<Plane> {
  const bmp = await loadBitmap(blob)
  const w = 'naturalWidth' in bmp ? bmp.naturalWidth : bmp.width
  const h = 'naturalHeight' in bmp ? bmp.naturalHeight : bmp.height
  const d = fitSize(w, h, DRIFT_SIZE)
  const c = drawScaled(bmp, d.w, d.h)
  closeBitmap(bmp)
  const g = grayOf(c)
  releaseCanvas(c)
  return g
}

interface Props {
  initialProject: Project
  onClose: () => void
  onDone: (projectId: string) => void
}

export function CaptureScreen({ initialProject, onClose, onDone }: Props) {
  const [project, setProject] = useState(initialProject)
  const projectRef = useRef(project)
  projectRef.current = project

  const [facing, setFacing] = useState<Facing>('environment')
  const { videoRef, status, error, retry, getTrack } = useCamera(facing)
  const [settings, setSettings] = useState(loadSettings)
  const [thumbs, setThumbs] = useState<Record<string, string>>({})
  const [ghostUrl, setGhostUrl] = useState<string | null>(null)
  const [countdown, setCountdown] = useState<number | null>(null)
  const [running, setRunning] = useState(false)
  const [seqLabel, setSeqLabel] = useState('')
  const [flash, setFlash] = useState(0)
  const [drift, setDrift] = useState<'ok' | 'moved' | null>(null)
  const [sheetIndex, setSheetIndex] = useState<number | null>(null)
  const [retakeIndex, setRetakeIndex] = useState<number | null>(null)
  const [aspect, setAspect] = useState(3 / 4)
  const [toast, setToast] = useState('')
  const baseGrayRef = useRef<Plane | null>(null)
  const runToken = useRef({ cancelled: false })
  const createdUrls = useRef<string[]>([])

  useEffect(() => () => createdUrls.current.forEach(URL.revokeObjectURL), [])

  const stageRef = useRef<HTMLDivElement>(null)
  const frame = useFitRect(stageRef, aspect)

  useEffect(() => {
    localStorage.setItem('cc:capture-settings', JSON.stringify(settings))
  }, [settings])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 2600)
    return () => clearTimeout(t)
  }, [toast])

  // Track the camera's aspect ratio once it's streaming.
  useEffect(() => {
    const v = videoRef.current
    if (status === 'ready' && v?.videoWidth) setAspect(v.videoWidth / v.videoHeight)
  }, [status, videoRef])

  // Load thumbnails, ghost and drift reference for shots that already exist.
  useEffect(() => {
    let cancelled = false
    const urls: string[] = []
    ;(async () => {
      const shots = initialProject.shots
      const entries: Record<string, string> = {}
      for (const s of shots) {
        const blob = await getShotThumb(s.id)
        if (blob) {
          const url = URL.createObjectURL(blob)
          urls.push(url)
          entries[s.id] = url
        }
      }
      if (cancelled) return
      setThumbs((t) => ({ ...entries, ...t }))
      if (shots.length) {
        const last = await getShotBlob(shots[shots.length - 1].id)
        if (last && !cancelled) setGhostUrl(URL.createObjectURL(last))
        const firstThumb = await getShotThumb(shots[0].id)
        if (firstThumb && !cancelled) baseGrayRef.current = await grayFromBlob(firstThumb)
      }
    })()
    return () => {
      cancelled = true
      urls.forEach(URL.revokeObjectURL)
    }
  }, [initialProject])

  useEffect(() => () => void (ghostUrl && URL.revokeObjectURL(ghostUrl)), [ghostUrl])

  // Live drift check against the first shot.
  useEffect(() => {
    if (status !== 'ready' || !project.shots.length) {
      setDrift(null)
      return
    }
    let busy = false
    const id = setInterval(() => {
      const video = videoRef.current
      const ref = baseGrayRef.current
      if (busy || !video || !ref || document.hidden) return
      busy = true
      try {
        const live = liveGray(video)
        if (!live || live.w !== ref.w || live.h !== ref.h) return
        const s = estimateShift(ref, live, 0.15)
        const moved = Math.hypot(s.dx, s.dy) > 0.018 * Math.max(ref.w, ref.h)
        setDrift(moved ? 'moved' : 'ok')
      } finally {
        busy = false
      }
    }, 450)
    return () => clearInterval(id)
  }, [status, project.shots.length, videoRef])

  useEffect(() => {
    return () => {
      runToken.current.cancelled = true
      void unlockCameraSettings(getTrack())
    }
  }, [getTrack])

  const persist = useCallback(async (next: Project) => {
    projectRef.current = next
    setProject(next)
    await saveProject(next)
  }, [])

  /** Any change to the shots invalidates alignment and masks computed in the editor. */
  const invalidateEdits = useCallback(async (p: Project): Promise<Project> => {
    if (!p.processing && !p.maskSize) return p
    await Promise.all(p.shots.map((s) => deleteMask(p.id, s.id)))
    return { ...p, processing: undefined, maskSize: undefined }
  }, [])

  const takeShot = useCallback(async () => {
    const video = videoRef.current
    if (!video) return
    setFlash((f) => f + 1)
    const shot = await captureFrame(video)
    const meta: ShotMeta = { id: newId(), width: shot.width, height: shot.height, createdAt: Date.now() }
    await putShot(meta, shot.full, shot.thumb)

    let p = await invalidateEdits(projectRef.current)
    const shots = [...p.shots]
    const replacing = retakeIndex !== null && retakeIndex < shots.length ? retakeIndex : null
    if (replacing !== null) {
      await deleteShot(p.id, shots[replacing].id)
      shots[replacing] = meta
      setRetakeIndex(null)
    } else {
      shots.push(meta)
    }
    p = { ...p, shots }
    if (replacing === 0 || shots.length === 1) baseGrayRef.current = shot.gray
    if (shots.length === 1) void lockCameraSettings(getTrack())

    const thumbUrl = URL.createObjectURL(shot.thumb)
    createdUrls.current.push(thumbUrl)
    setThumbs((t) => ({ ...t, [meta.id]: thumbUrl }))
    setGhostUrl(URL.createObjectURL(shot.full))
    await persist(p)
  }, [videoRef, retakeIndex, invalidateEdits, getTrack, persist])

  const stopRun = useCallback(() => {
    runToken.current.cancelled = true
    setCountdown(null)
    setSeqLabel('')
    setRunning(false)
  }, [])

  const shutter = useCallback(async () => {
    if (running) {
      stopRun()
      return
    }
    const remaining = retakeIndex !== null ? 1 : MAX_SHOTS - projectRef.current.shots.length
    if (remaining <= 0) return
    const total = settings.sequence > 0 && retakeIndex === null ? Math.min(settings.sequence, remaining) : 1
    const token = { cancelled: false }
    runToken.current = token
    setRunning(true)
    beep(660, 0.01, 0.001) // Unlocks audio on iOS while we still have the tap gesture.
    const release = total > 1 || settings.timer > 0 ? await requestWakeLock() : null
    try {
      for (let k = 0; k < total; k++) {
        const secs = settings.timer || (total > 1 ? SEQUENCE_GAP : 0)
        if (total > 1) setSeqLabel(`Shot ${k + 1} of ${total}`)
        for (let s = secs; s > 0; s--) {
          if (token.cancelled) return
          setCountdown(s)
          beep(s <= 1 ? 1175 : 880)
          await sleep(1000)
        }
        if (token.cancelled) return
        setCountdown(null)
        await takeShot()
        if (k < total - 1) await sleep(350)
      }
    } catch (e) {
      console.error(e)
      setToast('Couldn’t take that shot')
    } finally {
      release?.()
      if (runToken.current === token) {
        setCountdown(null)
        setSeqLabel('')
        setRunning(false)
      }
    }
  }, [running, stopRun, retakeIndex, settings, takeShot])

  const removeShot = useCallback(
    async (index: number) => {
      let p = await invalidateEdits(projectRef.current)
      const victim = p.shots[index]
      await deleteShot(p.id, victim.id)
      const shots = p.shots.filter((_, i) => i !== index)
      p = { ...p, shots }
      if (index === 0) {
        baseGrayRef.current = null
        const first = shots[0] && (await getShotThumb(shots[0].id))
        if (first) baseGrayRef.current = await grayFromBlob(first)
      }
      const last = shots[shots.length - 1]
      const lastBlob = last ? await getShotBlob(last.id) : null
      setGhostUrl(lastBlob ? URL.createObjectURL(lastBlob) : null)
      if (!shots.length) void unlockCameraSettings(getTrack())
      await persist(p)
    },
    [invalidateEdits, getTrack, persist],
  )

  const cycle = <T,>(options: readonly T[], value: T) => options[(options.indexOf(value) + 1) % options.length]

  const shots = project.shots
  const full = shots.length >= MAX_SHOTS && retakeIndex === null
  const canFinish = shots.length >= MIN_SHOTS && !running
  const mirrored = facing === 'user'

  return (
    <div className="screen capture">
      <div className="capture-top">
        <button className="icon-btn" onClick={() => (stopRun(), onClose())} aria-label="Close">
          <Icon name="close" />
        </button>
        <div className="shot-dots" aria-label={`${shots.length} of ${MAX_SHOTS} shots`}>
          {Array.from({ length: MAX_SHOTS }, (_, i) => (
            <span key={i} className={i < shots.length ? 'on' : i === shots.length ? 'next' : ''} />
          ))}
        </div>
        <button
          className="icon-btn"
          onClick={() => setFacing((f) => (f === 'environment' ? 'user' : 'environment'))}
          disabled={shots.length > 0 || running}
          aria-label="Switch camera"
        >
          <Icon name="flip" />
        </button>
      </div>

      <div className="capture-stage" ref={stageRef}>
        <div
          className={`viewfinder ${status === 'ready' ? 'live' : ''}`}
          style={frame ? { left: frame.left, top: frame.top, width: frame.width, height: frame.height } : { inset: 0 }}
        >
          <video ref={videoRef} playsInline muted autoPlay className={mirrored ? 'mirror' : ''} />
          {settings.ghost && ghostUrl && (
            <img src={ghostUrl} className={`ghost ${mirrored ? 'mirror' : ''}`} alt="" draggable={false} />
          )}
          <div className="grid" />
          {flash > 0 && <div key={flash} className="flash" />}
          {countdown !== null && (
            <div className="countdown" key={countdown}>
              {countdown}
            </div>
          )}
        </div>

        {status === 'starting' && (
          <div className="camera-msg">
            <div className="spinner" />
          </div>
        )}
        {status === 'error' && (
          <div className="camera-msg">
            <Icon name="camera" size={34} stroke={1.4} />
            <p>{error}</p>
            <button className="pill-btn" onClick={retry}>
              Try again
            </button>
          </div>
        )}

        <div className="capture-hints">
          {seqLabel && <div className="toast glass static">{seqLabel}</div>}
          {!seqLabel && retakeIndex !== null && (
            <div className="toast glass static">
              Retaking shot {retakeIndex + 1}
              <button className="link" onClick={() => setRetakeIndex(null)}>
                Cancel
              </button>
            </div>
          )}
          {!seqLabel && retakeIndex === null && drift === 'moved' && (
            <div className="toast glass static warn">Camera moved. Line it up with the ghost.</div>
          )}
          {!seqLabel && retakeIndex === null && drift !== 'moved' && shots.length === 0 && status === 'ready' && (
            <div className="toast glass static subtle">Prop the phone up, then take your first shot</div>
          )}
          {!seqLabel && retakeIndex === null && drift !== 'moved' && shots.length === 1 && (
            <div className="toast glass static subtle">Move to a new spot for your clone</div>
          )}
        </div>
        {toast && <div className="toast glass error-toast">{toast}</div>}
      </div>

      <div className="capture-options">
        <button
          className={`opt ${settings.timer ? 'on' : ''}`}
          onClick={() => setSettings((s) => ({ ...s, timer: cycle(TIMER_OPTIONS, s.timer as never) }))}
          disabled={running}
        >
          <Icon name="timer" size={18} />
          {settings.timer ? `${settings.timer}s` : 'Off'}
        </button>
        <button
          className={`opt ${settings.sequence ? 'on' : ''}`}
          onClick={() => setSettings((s) => ({ ...s, sequence: cycle(SEQUENCE_OPTIONS, s.sequence as never) }))}
          disabled={running}
        >
          <Icon name="burst" size={18} />
          {settings.sequence ? `Auto ×${settings.sequence}` : 'Single'}
        </button>
        <button
          className={`opt ${settings.ghost ? 'on' : ''}`}
          onClick={() => setSettings((s) => ({ ...s, ghost: !s.ghost }))}
        >
          <Icon name="ghost" size={18} />
          Ghost
        </button>
      </div>

      <div className="capture-bottom">
        <div className="strip">
          {shots.map((s, i) => (
            <button
              key={s.id}
              className={`strip-thumb ${retakeIndex === i ? 'retake' : ''}`}
              onClick={() => !running && setSheetIndex(i)}
              aria-label={`Shot ${i + 1}`}
            >
              {thumbs[s.id] && <img src={thumbs[s.id]} alt="" draggable={false} />}
              <span>{i + 1}</span>
            </button>
          ))}
        </div>

        <button
          className={`shutter ${running ? 'running' : ''}`}
          onClick={shutter}
          disabled={status !== 'ready' || (full && !running)}
          aria-label={running ? 'Stop' : 'Take photo'}
        >
          <span className="shutter-ring" />
          <span className="shutter-core" />
        </button>

        <div className="finish">
          <button className="pill-btn primary" disabled={!canFinish} onClick={() => onDone(project.id)}>
            Next
            <Icon name="check" size={18} stroke={2.2} />
          </button>
        </div>
      </div>

      {sheetIndex !== null && (
        <div className="sheet-backdrop" onClick={() => setSheetIndex(null)}>
          <div className="sheet glass" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-title">Shot {sheetIndex + 1}</div>
            <button
              className="sheet-btn"
              onClick={() => {
                setRetakeIndex(sheetIndex)
                setSheetIndex(null)
              }}
            >
              <Icon name="camera" size={20} /> Retake
            </button>
            <button
              className="sheet-btn danger"
              onClick={() => {
                void removeShot(sheetIndex)
                setSheetIndex(null)
              }}
            >
              <Icon name="trash" size={20} /> Delete
            </button>
            <button className="sheet-btn cancel" onClick={() => setSheetIndex(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
