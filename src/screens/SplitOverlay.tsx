import { useRef } from 'react'
import type { EditorEngine } from '../editor/engine'
import type { SplitLine } from '../editor/masks'

const HANDLE_DIST = 74
const SNAP = (5 * Math.PI) / 180

function snapAngle(a: number) {
  const quarter = Math.PI / 2
  const nearest = Math.round(a / quarter) * quarter
  return Math.abs(a - nearest) < SNAP ? nearest : a
}

/** Draws the split line over the canvas, with a handle for rotating it. */
export function SplitOverlay({ engine, line, softness }: { engine: EditorEngine; line: SplitLine; softness: number }) {
  const svgRef = useRef<SVGSVGElement>(null)
  const rotating = useRef(false)
  const applied = engine.splitLines[engine.active] !== null

  const c = engine.imageToScreen(line.x * engine.w, line.y * engine.h)
  const tl = engine.imageToScreen(0, 0)
  const br = engine.imageToScreen(engine.w, engine.h)
  const dx = Math.cos(line.angle)
  const dy = Math.sin(line.angle)
  const nx = -dy * line.side
  const ny = dx * line.side
  const far = 4000
  const handle = { x: c.x + dx * HANDLE_DIST, y: c.y + dy * HANDLE_DIST }
  const badge = { x: c.x + nx * 40, y: c.y + ny * 40 }

  const local = (e: React.PointerEvent) => {
    const r = svgRef.current!.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const onDown = (e: React.PointerEvent) => {
    e.stopPropagation()
    try {
      ;(e.currentTarget as Element).setPointerCapture(e.pointerId)
    } catch {
      // Capture is optional; the handle's hit area is large enough to track a finger.
    }
    rotating.current = true
    engine.beginSplitEdit()
    engine.applySplit(line, softness)
  }

  const onMove = (e: React.PointerEvent) => {
    if (!rotating.current) return
    const p = local(e)
    const center = engine.imageToScreen(line.x * engine.w, line.y * engine.h)
    const angle = snapAngle(Math.atan2(p.y - center.y, p.x - center.x))
    engine.applySplit({ ...line, angle }, softness)
  }

  const onUp = () => {
    if (!rotating.current) return
    rotating.current = false
    engine.endSplitEdit()
  }

  return (
    <svg ref={svgRef} className={`split-overlay ${applied ? 'applied' : ''}`}>
      <defs>
        <clipPath id="split-clip">
          <rect x={tl.x} y={tl.y} width={br.x - tl.x} height={br.y - tl.y} />
        </clipPath>
      </defs>
      <g clipPath="url(#split-clip)">
        <line
          x1={c.x - dx * far}
          y1={c.y - dy * far}
          x2={c.x + dx * far}
          y2={c.y + dy * far}
          className="split-shadow"
        />
        <line x1={c.x - dx * far} y1={c.y - dy * far} x2={c.x + dx * far} y2={c.y + dy * far} className="split-line" />
      </g>
      <line x1={c.x} y1={c.y} x2={handle.x} y2={handle.y} className="split-arm" />
      <circle cx={c.x} cy={c.y} r={9} className="split-center" />
      <g className="split-badge" transform={`translate(${badge.x} ${badge.y})`}>
        <circle r={13} />
        <text dy="4.5">{engine.active + 1}</text>
      </g>
      <g
        className="split-handle"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={onUp}
        onPointerCancel={onUp}
      >
        <circle cx={handle.x} cy={handle.y} r={24} className="hit" />
        <circle cx={handle.x} cy={handle.y} r={13} className="knob" />
        <path
          d={`M ${handle.x - 5} ${handle.y - 2} a 6 6 0 1 1 3 6`}
          className="knob-icon"
          transform={`rotate(${(line.angle * 180) / Math.PI} ${handle.x} ${handle.y})`}
        />
      </g>
    </svg>
  )
}
