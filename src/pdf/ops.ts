// The PDF editor's model. Every edit is stored in the page's own PDF
// coordinates (points, y up), so it lines up at any zoom, survives reloads,
// and can be written into the file unchanged.

export type Rgb = [number, number, number]

/** A rectangle that may be rotated: corner (x, y), size w × h along `angle` (radians). */
export interface Box {
  x: number
  y: number
  w: number
  h: number
  angle: number
}

interface Base {
  id: number
  /** Zero-based page index. */
  page: number
  color: Rgb
}

export type PdfOp =
  | (Base & { kind: 'pen'; pts: number[]; width: number })
  | (Base & { kind: 'underline'; pts: number[]; width: number })
  | (Base & Box & { kind: 'frame'; width: number })
  | (Base & Box & { kind: 'highlight' })
  | (Base & Box & { kind: 'erase' })
  | (Base & { kind: 'text'; x: number; y: number; angle: number; size: number; text: string })

export const HIGHLIGHT_OPACITY = 0.42
export const TEXT_LINE = 1.2

/** Storage key for the edits of a document. */
export const opsKey = (docKey: string) => `pdf:${docKey}`

/** Drawing order: covers first, highlights over them, then everything else. */
export function layerOf(op: PdfOp): 0 | 1 | 2 {
  return op.kind === 'erase' ? 0 : op.kind === 'highlight' ? 1 : 2
}

export function sortedForDrawing(ops: PdfOp[]): PdfOp[] {
  return [...ops].sort((a, b) => layerOf(a) - layerOf(b))
}

/** The four corners of a box, counter-clockwise from its origin. */
export function boxCorners(b: Box): number[] {
  const c = Math.cos(b.angle)
  const s = Math.sin(b.angle)
  return [b.x, b.y, b.x + b.w * c, b.y + b.w * s, b.x + b.w * c - b.h * s, b.y + b.w * s + b.h * c, b.x - b.h * s, b.y + b.h * c]
}

/** Approximate box around an added text, for hit tests and selection. */
export function textBox(op: Extract<PdfOp, { kind: 'text' }>): Box {
  const lines = op.text.split('\n')
  const longest = Math.max(1, ...lines.map((l) => l.length))
  const below = (lines.length - 1) * op.size * TEXT_LINE + op.size * 0.25
  const c = Math.cos(op.angle)
  const s = Math.sin(op.angle)
  return { x: op.x + below * s, y: op.y - below * c, w: longest * op.size * 0.56, h: below + op.size * 0.95, angle: op.angle }
}

export function opBox(op: PdfOp): Box | null {
  if (op.kind === 'text') return textBox(op)
  if (op.kind === 'frame' || op.kind === 'highlight' || op.kind === 'erase') return op
  return null
}

function segDist(px: number, py: number, x0: number, y0: number, x1: number, y1: number): number {
  const dx = x1 - x0
  const dy = y1 - y0
  const l = dx * dx + dy * dy
  const t = l ? Math.max(0, Math.min(1, ((px - x0) * dx + (py - y0) * dy) / l)) : 0
  return Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy))
}

export function inBox(b: Box, px: number, py: number, pad = 0): boolean {
  const c = Math.cos(b.angle)
  const s = Math.sin(b.angle)
  const dx = px - b.x
  const dy = py - b.y
  const u = dx * c + dy * s
  const v = -dx * s + dy * c
  return u >= -pad && u <= b.w + pad && v >= -pad && v <= b.h + pad
}

/** Distance from a point to an edit, 0 when inside a filled shape. */
export function opDistance(op: PdfOp, px: number, py: number): number {
  if (op.kind === 'pen' || op.kind === 'underline') {
    let d = Infinity
    const p = op.pts
    if (p.length === 2) return Math.hypot(px - p[0], py - p[1])
    for (let i = 2; i < p.length; i += 2) d = Math.min(d, segDist(px, py, p[i - 2], p[i - 1], p[i], p[i + 1]))
    return Math.max(0, d - op.width / 2)
  }
  const b = opBox(op)!
  if (inBox(b, px, py)) return 0
  const q = boxCorners(b)
  let d = Infinity
  for (let i = 0; i < 8; i += 2) d = Math.min(d, segDist(px, py, q[i], q[i + 1], q[(i + 2) % 8], q[(i + 3) % 8]))
  return d
}

export function translateOp(op: PdfOp, dx: number, dy: number): PdfOp {
  if (op.kind === 'pen' || op.kind === 'underline') return { ...op, pts: op.pts.map((v, i) => v + (i % 2 ? dy : dx)) }
  return { ...op, x: op.x + dx, y: op.y + dy }
}

export const PDF_COLORS: { name: string; rgb: Rgb }[] = [
  { name: 'Black', rgb: [0.07, 0.07, 0.08] },
  { name: 'Red', rgb: [0.91, 0.16, 0.08] },
  { name: 'Blue', rgb: [0.1, 0.36, 1] },
  { name: 'Green', rgb: [0.05, 0.6, 0.3] },
  { name: 'Yellow', rgb: [1, 0.85, 0] },
  { name: 'Orange', rgb: [1, 0.53, 0] },
  { name: 'Pink', rgb: [1, 0.3, 0.66] },
  { name: 'Purple', rgb: [0.55, 0.25, 0.99] },
]

export const css = (c: Rgb) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`

/** Parse "1-3, 7, 9-" into zero-based page indexes (in order, no repeats). */
export function parsePageRange(input: string, count: number): number[] {
  const out: number[] = []
  const seen = new Set<number>()
  for (const part of input.split(/[,;\s]+/)) {
    if (!part) continue
    const m = /^(\d*)\s*[-–]\s*(\d*)$/.exec(part)
    let a: number
    let b: number
    if (m) {
      a = m[1] ? parseInt(m[1], 10) : 1
      b = m[2] ? parseInt(m[2], 10) : count
    } else if (/^\d+$/.test(part)) a = b = parseInt(part, 10)
    else continue
    if (a > b) [a, b] = [b, a]
    for (let p = Math.max(1, a); p <= Math.min(count, b); p++) {
      if (!seen.has(p - 1)) {
        seen.add(p - 1)
        out.push(p - 1)
      }
    }
  }
  return out
}

/** "1-3, 7" for a list of zero-based indexes. */
export function formatPageRange(pages: number[]): string {
  const s = [...pages].sort((a, b) => a - b)
  const parts: string[] = []
  for (let i = 0; i < s.length; ) {
    let j = i
    while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++
    parts.push(i === j ? `${s[i] + 1}` : `${s[i] + 1}-${s[j] + 1}`)
    i = j + 1
  }
  return parts.join(', ')
}
