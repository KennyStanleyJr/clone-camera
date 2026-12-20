// Renders the app icons as PNGs without any native dependencies.
import { deflateSync } from 'node:zlib'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'public', 'icons')
mkdirSync(outDir, { recursive: true })

const crcTable = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8
  ihdr[9] = 6
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    rgba.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4)
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

const teal = [94, 234, 212]
const violet = [167, 139, 250]
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t)
const clamp01 = (v) => Math.max(0, Math.min(1, v))

/** Coverage of a ring (annulus) given distance from its center. */
function ring(d, r, w, px) {
  return clamp01(0.5 - (Math.abs(d - r) - w / 2) / px)
}
function disc(d, r, px) {
  return clamp01(0.5 - (d - r) / px)
}

function render(size, { scale = 1, rounded = false } = {}) {
  const buf = Buffer.alloc(size * size * 4)
  const px = 1 / size
  const cornerR = 0.22
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const u = (x + 0.5) / size
      const v = (y + 0.5) / size
      // Background: soft radial glow over near-black.
      const g = Math.hypot(u - 0.55, v - 0.42)
      let col = mix([22, 24, 32], [7, 8, 10], clamp01(g / 0.75))
      let alpha = 1
      if (rounded) {
        const qx = Math.max(Math.abs(u - 0.5) - (0.5 - cornerR), 0)
        const qy = Math.max(Math.abs(v - 0.5) - (0.5 - cornerR), 0)
        alpha = clamp01(0.5 - (Math.hypot(qx, qy) - cornerR) / px)
      }
      const cu = 0.5 + (u - 0.5) / scale
      const cv = 0.5 + (v - 0.5) / scale
      const spx = px / scale

      // Ghost lens, offset to the left.
      const dg = Math.hypot(cu - 0.4, cv - 0.5)
      const ghost = ring(dg, 0.25, 0.045, spx) * 0.32
      col = mix(col, [235, 238, 245], ghost)

      // Main lens with gradient ring.
      const dm = Math.hypot(cu - 0.6, cv - 0.5)
      const t = clamp01((cu - 0.35 + (cv - 0.25)) / 1.0)
      const grad = mix(teal, violet, t)
      col = mix(col, [7, 8, 10], disc(dm, 0.27, spx) * 0.65)
      col = mix(col, grad, ring(dm, 0.25, 0.055, spx))
      col = mix(col, grad, disc(dm, 0.085, spx) * 0.95)
      col = mix(col, [255, 255, 255], disc(Math.hypot(cu - 0.575, cv - 0.475), 0.022, spx) * 0.85)

      const i = (y * size + x) * 4
      buf[i] = Math.round(col[0])
      buf[i + 1] = Math.round(col[1])
      buf[i + 2] = Math.round(col[2])
      buf[i + 3] = Math.round(alpha * 255)
    }
  }
  return buf
}

const targets = [
  ['icon-192.png', 192, {}],
  ['icon-512.png', 512, {}],
  ['maskable-512.png', 512, { scale: 0.78 }],
  ['apple-touch-icon.png', 180, {}],
]
for (const [name, size, opts] of targets) {
  writeFileSync(join(outDir, name), encodePng(size, render(size, opts)))
  console.log('wrote', name)
}
