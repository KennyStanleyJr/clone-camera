import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { EditorEngine, type Tool } from '../editor/engine'
import { attachGestures, type Point } from '../editor/gestures'
import type { SplitLine } from '../editor/masks'
import { prepareProject } from '../editor/prepare'
import { exportFinal } from '../export/exportImage'
import { getMask, getProject, getShotThumb, putMask, putProjectThumb, saveProject } from '../storage/projects'
import type { Project } from '../types'
import { Icon, type IconName } from '../ui/Icon'
import { ExportSheet } from './ExportSheet'
import { SplitOverlay } from './SplitOverlay'

interface Props {
  projectId: string
  onClose: () => void
  onReshoot: (project: Project) => void
}

interface BrushSettings {
  size: number
  softness: number
  splitSoftness: number
}

const TOOLS: { id: Tool; label: string; icon: IconName }[] = [
  { id: 'auto', label: 'Auto', icon: 'wand' },
  { id: 'split', label: 'Split', icon: 'split' },
  { id: 'reveal', label: 'Reveal', icon: 'brush' },
  { id: 'hide', label: 'Hide', icon: 'eraser' },
]

const TOOL_HINTS: Record<Tool, string> = {
  auto: 'Each clone was found automatically. Pick a tool to fine-tune.',
  split: 'Drag to move the cut. Twist the handle to angle it.',
  reveal: 'Paint to bring this shot in.',
  hide: 'Paint to wipe this shot away.',
}

const BASE_HINTS: Record<Tool, string> = {
  auto: 'Shot 1 sits behind the others. Re-detect brings its clone back in front.',
  split: 'Drag the cut. Shot 1 stays in front on the numbered side.',
  reveal: 'Paint to bring shot 1 back in front.',
  hide: 'Paint to let the other shots show through again.',
}

const hintFor = (tool: Tool, layer: number) => (layer === 0 ? BASE_HINTS : TOOL_HINTS)[tool]

function loadBrush(): BrushSettings {
  const fallback = { size: 56, softness: 0.55, splitSoftness: 0.12 }
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem('cc:brush') ?? '{}') }
  } catch {
    return fallback
  }
}

const LOUPE_CSS = 116

export function EditScreen({ projectId, onClose, onReshoot }: Props) {
  const [phase, setPhase] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState(0)
  const [reloadKey, setReloadKey] = useState(0)
  const [project, setProject] = useState<Project | null>(null)
  const projectRef = useRef<Project | null>(null)
  projectRef.current = project
  const [engine, setEngine] = useState<EditorEngine | null>(null)
  const [, bump] = useReducer((x: number) => x + 1, 0)

  const [tool, setTool] = useState<Tool>('auto')
  const [brush, setBrush] = useState(loadBrush)
  const [thumbs, setThumbs] = useState<string[]>([])
  const [hint, setHint] = useState<string | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [busy, setBusy] = useState('')
  const [exportState, setExportState] = useState<{ progress: number } | null>(null)
  const [result, setResult] = useState<Blob | null>(null)
  const [toast, setToast] = useState('')

  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const loupeRef = useRef<HTMLCanvasElement>(null)
  const loupePos = useRef<Point | null>(null)
  const dirty = useRef(new Set<number>())
  const saveTimer = useRef(0)
  const toolRef = useRef(tool)
  toolRef.current = tool
  const brushRef = useRef(brush)
  brushRef.current = brush

  useEffect(() => localStorage.setItem('cc:brush', JSON.stringify(brush)), [brush])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 2600)
    return () => clearTimeout(t)
  }, [toast])

  // ---- persistence ----

  const flushSaves = useCallback(async (eng: EditorEngine) => {
    clearTimeout(saveTimer.current)
    const p = projectRef.current
    if (!p || !dirty.current.size) return
    const layers = [...dirty.current]
    dirty.current.clear()
    await Promise.all(
      layers.map(async (l) => {
        const shot = p.shots[l]
        if (shot) await putMask(p.id, shot.id, await eng.maskBlob(l))
      }),
    )
    await putProjectThumb(p.id, await eng.thumbnail())
    await saveProject(p)
  }, [])

  // ---- load & prepare ----

  useEffect(() => {
    let cancelled = false
    let eng: EditorEngine | null = null
    setPhase('loading')
    setProgress(0)
    ;(async () => {
      try {
        const stored = await getProject(projectId)
        if (!stored || stored.shots.length < 2) throw new Error('This project needs at least two shots.')
        const prepared = await prepareProject(stored, (f) => !cancelled && setProgress(f * 0.85))
        if (cancelled) {
          prepared.layers.forEach((c) => (c.width = 1))
          return
        }
        let p = prepared.project
        eng = new EditorEngine(prepared.layers, prepared.w, prepared.h)
        const others = p.shots.slice(1)
        const sizeOk = p.maskSize?.w === prepared.w && p.maskSize?.h === prepared.h
        const saved = sizeOk ? await Promise.all(others.map((s) => getMask(p.id, s.id))) : []
        if (sizeOk && saved.every(Boolean)) {
          await Promise.all(saved.map((b, i) => eng!.loadMask(i + 1, b!)))
          const baseMask = await getMask(p.id, p.shots[0].id)
          if (baseMask) await eng.loadMask(0, baseMask)
        } else {
          await new Promise((r) => setTimeout(r, 30))
          eng.runAuto(
            others.map((_, i) => i + 1),
            false,
          )
          p = { ...p, maskSize: { w: prepared.w, h: prepared.h } }
          p.shots.forEach((_, i) => dirty.current.add(i))
          setHint(TOOL_HINTS.auto)
        }
        if (cancelled) return
        projectRef.current = p
        setProject(p)
        await saveProject(p)
        const urls = await Promise.all(
          p.shots.map(async (s) => {
            const b = await getShotThumb(s.id)
            return b ? URL.createObjectURL(b) : ''
          }),
        )
        if (cancelled) {
          urls.forEach((u) => u && URL.revokeObjectURL(u))
          return
        }
        setThumbs(urls)
        setProgress(1)
        setEngine(eng)
        setPhase('ready')
        if (dirty.current.size) void flushSaves(eng)
      } catch (e) {
        console.error(e)
        if (!cancelled) {
          setError(e instanceof Error ? e.message : 'Something went wrong')
          setPhase('error')
        }
      }
    })()
    return () => {
      cancelled = true
      const doomed = eng
      if (doomed) void flushSaves(doomed).finally(() => doomed.destroy())
      setEngine(null)
    }
  }, [projectId, reloadKey, flushSaves])

  useEffect(() => () => thumbs.forEach((u) => u && URL.revokeObjectURL(u)), [thumbs])

  // ---- wire engine to the DOM ----

  useEffect(() => {
    if (!engine) return
    const canvas = canvasRef.current!
    const container = containerRef.current!
    engine.attach(canvas)
    const unsub = engine.subscribe(bump)
    engine.onMaskChanged = (layer) => {
      dirty.current.add(layer)
      clearTimeout(saveTimer.current)
      saveTimer.current = window.setTimeout(() => void flushSaves(engine), 900)
    }
    engine.onRender = () => {
      const loupe = loupeRef.current
      const pos = loupePos.current
      if (loupe && pos && engine.painting) engine.drawLoupe(loupe, pos.x, pos.y)
    }
    const ro = new ResizeObserver(() => {
      engine.resize(container.clientWidth, container.clientHeight, Math.min(3, window.devicePixelRatio || 1))
    })
    ro.observe(container)

    let panLast: Point | null = null
    let splitDrag: { start: Point; line: SplitLine } | null = null

    const showLoupe = (p: Point | null) => {
      loupePos.current = p
      const el = loupeRef.current
      if (!el) return
      if (!p) {
        el.classList.remove('on')
        return
      }
      const right = p.x < LOUPE_CSS + 40 && p.y < LOUPE_CSS + 60
      el.classList.add('on')
      el.classList.toggle('right', right)
    }

    const detach = attachGestures(canvas, {
      onStart(p) {
        const t = toolRef.current
        setHint(null)
        if (t === 'reveal' || t === 'hide') {
          const b = brushRef.current
          engine.beginStroke(p.x, p.y, t, b.size / 2, b.softness)
          showLoupe(p)
        } else if (t === 'split') {
          engine.beginSplitEdit()
          splitDrag = { start: p, line: engine.splitFor(engine.active) }
          engine.applySplit(splitDrag.line, brushRef.current.splitSoftness)
        } else {
          panLast = p
        }
      },
      onMove(p, points) {
        const t = toolRef.current
        if (engine.painting) {
          for (const q of points) engine.strokeTo(q.x, q.y)
          showLoupe(p)
        } else if (t === 'split' && splitDrag) {
          const s = engine.view.scale
          const line = {
            ...splitDrag.line,
            x: Math.min(1, Math.max(0, splitDrag.line.x + (p.x - splitDrag.start.x) / s / engine.w)),
            y: Math.min(1, Math.max(0, splitDrag.line.y + (p.y - splitDrag.start.y) / s / engine.h)),
          }
          engine.applySplit(line, brushRef.current.splitSoftness)
        } else if (panLast) {
          engine.pan(p.x - panLast.x, p.y - panLast.y)
          panLast = p
        }
      },
      onEnd() {
        if (engine.painting) engine.endStroke()
        if (splitDrag) engine.endSplitEdit()
        splitDrag = null
        panLast = null
        showLoupe(null)
      },
      onCancel() {
        if (engine.painting) engine.cancelStroke()
        if (splitDrag) engine.cancelSplitEdit()
        splitDrag = null
        panLast = null
        showLoupe(null)
      },
      onPinch(c, factor, dx, dy) {
        engine.pinch(c.x, c.y, factor, dx, dy)
      },
    })

    return () => {
      detach()
      ro.disconnect()
      unsub()
      engine.onMaskChanged = undefined
      engine.onRender = undefined
    }
  }, [engine, flushSaves])

  useEffect(() => {
    const loupe = loupeRef.current
    if (!loupe) return
    const dpr = Math.min(3, window.devicePixelRatio || 1)
    loupe.width = loupe.height = Math.round(LOUPE_CSS * dpr)
  }, [phase])

  // ---- actions ----

  const selectTool = (t: Tool) => {
    setTool(t)
    setHint(hintFor(t, engine?.active ?? 1))
  }

  const selectLayer = (i: number) => {
    if (!engine || i === engine.active) return
    engine.setActive(i)
    setHint(hintFor(tool, i))
  }

  const reDetect = () => {
    if (!engine) return
    const layer = engine.active
    engine.runAuto([layer])
    if (layer > 0) setToast('Re-detected')
    else setToast(engine.maskStats(0) ? 'Shot 1 brought to front' : 'No one found in shot 1')
  }

  const flipSplit = () => {
    if (!engine) return
    const line = engine.splitFor(engine.active)
    engine.beginSplitEdit()
    engine.applySplit({ ...line, side: line.side === 1 ? -1 : 1 }, brush.splitSoftness)
    engine.endSplitEdit()
  }

  const setSplitSoftness = (v: number) => {
    setBrush((b) => ({ ...b, splitSoftness: v }))
    if (engine?.splitLines[engine.active]) {
      engine.applySplit(engine.splitLines[engine.active]!, v)
    }
  }

  const updateProject = async (patch: Partial<Project>, mode: 'relight' | 'reload') => {
    const p = projectRef.current
    if (!p || !engine) return
    setSettingsOpen(false)
    await flushSaves(engine)
    let next: Project = { ...p, ...patch }
    if (mode === 'reload') next = { ...next, processing: undefined, maskSize: undefined }
    projectRef.current = next
    setProject(next)
    await saveProject(next)
    if (mode === 'reload') {
      setReloadKey((k) => k + 1)
      return
    }
    setBusy('Matching light…')
    try {
      const prepared = await prepareProject(next)
      engine.replaceLayers(prepared.layers)
    } finally {
      setBusy('')
    }
  }

  const startExport = async () => {
    const p = projectRef.current
    if (!p || !engine) return
    setExportState({ progress: 0 })
    try {
      await flushSaves(engine)
      const blob = await exportFinal(p, { w: engine.w, h: engine.h, alphas: engine.allMaskAlphas() }, (f) =>
        setExportState({ progress: f }),
      )
      setResult(blob)
    } catch (e) {
      console.error(e)
      setToast('Export failed. Try again.')
    } finally {
      setExportState(null)
    }
  }

  // ---- render ----

  if (phase !== 'ready' || !engine || !project) {
    return (
      <div className="screen edit">
        <div className="edit-top">
          <button className="icon-btn" onClick={onClose} aria-label="Back">
            <Icon name="back" />
          </button>
        </div>
        <div className="developing">
          {phase === 'error' ? (
            <>
              <p>{error}</p>
              <button className="pill-btn" onClick={() => setReloadKey((k) => k + 1)}>
                Try again
              </button>
            </>
          ) : (
            <>
              <div className="develop-orb" />
              <div className="develop-label">Developing</div>
              <div className="develop-sub">Lining up shots and finding you</div>
              <div className="develop-bar">
                <span style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
            </>
          )}
        </div>
      </div>
    )
  }

  const active = engine.active
  const isBrush = tool === 'reveal' || tool === 'hide'
  const splitLine = tool === 'split' ? engine.splitFor(active) : null

  return (
    <div className="screen edit">
      <div className="edit-top">
        <button className="icon-btn" onClick={onClose} aria-label="Back">
          <Icon name="back" />
        </button>
        <div className="history">
          <button className="icon-btn" onClick={() => engine.undo()} disabled={!engine.history.canUndo} aria-label="Undo">
            <Icon name="undo" size={20} />
          </button>
          <button className="icon-btn" onClick={() => engine.redo()} disabled={!engine.history.canRedo} aria-label="Redo">
            <Icon name="redo" size={20} />
          </button>
        </div>
        <div className="top-right">
          <button className="icon-btn" onClick={() => setSettingsOpen(true)} aria-label="Settings">
            <Icon name="sliders" size={20} />
          </button>
          <button className="pill-btn primary" onClick={startExport}>
            Save
          </button>
        </div>
      </div>

      <div className="edit-stage" ref={containerRef}>
        <canvas ref={canvasRef} className="edit-canvas" />
        {splitLine && <SplitOverlay engine={engine} line={splitLine} softness={brush.splitSoftness} />}
        <canvas ref={loupeRef} className="loupe" style={{ width: LOUPE_CSS, height: LOUPE_CSS }} />

        <div className="stage-float left">
          {engine.zoom > 1.05 && (
            <button className="pill-btn small" onClick={() => engine.resetView()}>
              {engine.zoom.toFixed(1)}×
            </button>
          )}
        </div>
        <div className="stage-float right">
          <button
            className="icon-btn"
            aria-label="Hold to show the selected area"
            onPointerDown={() => engine.setShowMask(true)}
            onPointerUp={() => engine.setShowMask(false)}
            onPointerCancel={() => engine.setShowMask(false)}
            onPointerLeave={() => engine.setShowMask(false)}
            onContextMenu={(e) => e.preventDefault()}
          >
            <Icon name="eye" size={20} />
          </button>
        </div>
        {hint && (
          <div className="toast glass edit-hint" key={hint}>
            {hint}
          </div>
        )}
        {toast && <div className="toast glass edit-toast">{toast}</div>}
        {busy && (
          <div className="stage-busy">
            <div className="spinner" />
            <span>{busy}</span>
          </div>
        )}
      </div>

      <div className="edit-panel">
        <div className="layer-row">
          {project.shots.map((s, i) => (
            <button
              key={s.id}
              className={`layer-chip ${i === active ? 'active' : ''}`}
              onClick={() => selectLayer(i)}
              aria-label={`Shot ${i + 1}`}
            >
              <span className="chip-img">{thumbs[i] && <img src={thumbs[i]} alt="" draggable={false} />}</span>
              <span className="chip-label">{i + 1}</span>
            </button>
          ))}
        </div>

        <div className="context-row" key={tool}>
          {tool === 'auto' && (
            <>
              <span className="context-text">Shot {active + 1} is selected</span>
              <button className="pill-btn small" onClick={reDetect}>
                <Icon name="wand" size={16} /> Re-detect
              </button>
            </>
          )}
          {tool === 'split' && (
            <>
              <label className="slider-field">
                <span>Edge</span>
                <Slider value={brush.splitSoftness} min={0} max={1} step={0.01} onChange={setSplitSoftness} />
              </label>
              <button className="pill-btn small" onClick={flipSplit}>
                <Icon name="swap" size={16} /> Flip
              </button>
            </>
          )}
          {isBrush && (
            <>
              <label className="slider-field">
                <span>Size</span>
                <Slider
                  value={brush.size}
                  min={12}
                  max={160}
                  step={1}
                  onChange={(v) => setBrush((b) => ({ ...b, size: v }))}
                />
              </label>
              <label className="slider-field">
                <span>Soft</span>
                <Slider
                  value={brush.softness}
                  min={0}
                  max={1}
                  step={0.01}
                  onChange={(v) => setBrush((b) => ({ ...b, softness: v }))}
                />
              </label>
            </>
          )}
        </div>

        <div className="tool-row">
          {TOOLS.map((t) => (
            <button key={t.id} className={`tool ${tool === t.id ? 'on' : ''}`} onClick={() => selectTool(t.id)}>
              <Icon name={t.icon} size={22} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </div>

      {settingsOpen && (
        <div className="sheet-backdrop" onClick={() => setSettingsOpen(false)}>
          <div className="sheet glass" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-title">Adjust</div>
            <Toggle
              icon="sun"
              label="Match lighting"
              sub="Evens out exposure between shots"
              on={project.lightMatch}
              onChange={(v) => updateProject({ lightMatch: v }, 'relight')}
            />
            <Toggle
              icon="align"
              label="Auto-align"
              sub="Corrects small bumps. Resets edits."
              on={project.autoAlign}
              onChange={(v) => updateProject({ autoAlign: v }, 'reload')}
            />
            <button
              className="sheet-btn"
              onClick={() => {
                setSettingsOpen(false)
                void flushSaves(engine).then(() => onReshoot(projectRef.current!))
              }}
            >
              <Icon name="camera" size={20} /> Add or retake shots
            </button>
            <button className="sheet-btn cancel" onClick={() => setSettingsOpen(false)}>
              Done
            </button>
          </div>
        </div>
      )}

      {exportState && (
        <div className="export-busy">
          <div className="develop-orb" />
          <div className="develop-label">Blending</div>
          <div className="develop-sub">Smoothing every seam at full resolution</div>
          <div className="develop-bar">
            <span style={{ width: `${Math.round(exportState.progress * 100)}%` }} />
          </div>
        </div>
      )}

      {result && <ExportSheet blob={result} onClose={() => setResult(null)} onHome={onClose} />}
    </div>
  )
}

function Slider(props: { value: number; min: number; max: number; step: number; onChange: (v: number) => void }) {
  const fill = ((props.value - props.min) / (props.max - props.min)) * 100
  return (
    <input
      type="range"
      className="slider"
      min={props.min}
      max={props.max}
      step={props.step}
      value={props.value}
      style={{ ['--fill' as string]: `${fill}%` }}
      onChange={(e) => props.onChange(Number(e.target.value))}
    />
  )
}

function Toggle(props: { icon: IconName; label: string; sub: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <button className="toggle-row" onClick={() => props.onChange(!props.on)} role="switch" aria-checked={props.on}>
      <Icon name={props.icon} size={20} />
      <span className="toggle-text">
        <b>{props.label}</b>
        <small>{props.sub}</small>
      </span>
      <span className={`switch ${props.on ? 'on' : ''}`} />
    </button>
  )
}
