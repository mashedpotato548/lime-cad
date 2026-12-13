// Object snap: find the most useful point of the drawing near the cursor.

import { OP_A, OP_L, OP_M, OP_Z, type Scene } from './types'

export type SnapKind = 'end' | 'mid' | 'center' | 'int' | 'near'

export interface SnapHit {
  x: number
  y: number
  kind: SnapKind
}

export const SNAP_LABEL: Record<SnapKind, string> = { end: 'Endpoint', mid: 'Midpoint', center: 'Center', int: 'Intersection', near: 'Nearest' }

const TAU = Math.PI * 2
const RANK: Record<SnapKind, number> = { end: 0, int: 1, mid: 2, center: 3, near: 4 }

/** `tol` is the capture radius in drawing units. Extra segments (the user's own markups) can be passed in. */
export function findSnap(scene: Scene, x: number, y: number, tol: number, extra: number[] = []): SnapHit | null {
  let best: SnapHit | null = null
  let bestRank = 99
  let bestDist = Infinity
  const consider = (px: number, py: number, kind: SnapKind) => {
    const d = Math.hypot(px - x, py - y)
    const limit = kind === 'near' ? tol * 0.75 : tol
    if (d > limit) return
    const rank = RANK[kind]
    if (rank < bestRank || (rank === bestRank && d < bestDist)) {
      best = { x: px, y: py, kind }
      bestRank = rank
      bestDist = d
    }
  }
  // Segments passing close to the cursor, kept to look for intersections.
  const near: number[] = []
  const segment = (ax: number, ay: number, bx: number, by: number) => {
    if (Math.min(ax, bx) > x + tol || Math.max(ax, bx) < x - tol || Math.min(ay, by) > y + tol || Math.max(ay, by) < y - tol) return
    consider(ax, ay, 'end')
    consider(bx, by, 'end')
    const dx = bx - ax
    const dy = by - ay
    const len2 = dx * dx + dy * dy
    if (len2 < 1e-18) return
    consider((ax + bx) / 2, (ay + by) / 2, 'mid')
    let t = ((x - ax) * dx + (y - ay) * dy) / len2
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const nx = ax + dx * t
    const ny = ay + dy * t
    if (Math.hypot(nx - x, ny - y) <= tol) {
      consider(nx, ny, 'near')
      if (near.length < 4 * 40) near.push(ax, ay, bx, by)
    }
  }
  const arc = (cx: number, cy: number, r: number, a0: number, a1: number) => {
    if (cx - r > x + tol || cx + r < x - tol || cy - r > y + tol || cy + r < y - tol) return
    consider(cx, cy, 'center')
    const sweep = a1 - a0
    const full = Math.abs(sweep) >= TAU - 1e-9
    if (!full) {
      consider(cx + r * Math.cos(a0), cy + r * Math.sin(a0), 'end')
      consider(cx + r * Math.cos(a1), cy + r * Math.sin(a1), 'end')
      consider(cx + r * Math.cos(a0 + sweep / 2), cy + r * Math.sin(a0 + sweep / 2), 'mid')
    } else {
      // Quadrant points of a full circle.
      for (let q = 0; q < 4; q++) consider(cx + r * Math.cos((q * Math.PI) / 2), cy + r * Math.sin((q * Math.PI) / 2), 'end')
    }
    const d = Math.hypot(x - cx, y - cy)
    if (Math.abs(d - r) <= tol && d > 1e-12) {
      const ang = Math.atan2(y - cy, x - cx)
      // Is that angle inside the sweep?
      const lo = Math.min(a0, a1)
      const span = Math.abs(sweep)
      const rel = (((ang - lo) % TAU) + TAU) % TAU
      if (full || rel <= span) consider(cx + r * Math.cos(ang), cy + r * Math.sin(ang), 'near')
    }
  }

  for (const b of scene.strokes) {
    if (!scene.layers[b.layer].on) continue
    const bb = b.bbox
    if (bb[0] > x + tol || bb[2] < x - tol || bb[1] > y + tol || bb[3] < y - tol) continue
    const c = b.cmds
    let i = 0
    let px = 0
    let py = 0
    let sx = 0
    let sy = 0
    while (i < c.length) {
      const op = c[i++]
      if (op === OP_M) {
        px = sx = c[i++]
        py = sy = c[i++]
      } else if (op === OP_L) {
        const nx = c[i++]
        const ny = c[i++]
        segment(px, py, nx, ny)
        px = nx
        py = ny
      } else if (op === OP_A) {
        const cx = c[i++]
        const cy = c[i++]
        const r = c[i++]
        const a0 = c[i++]
        const a1 = c[i++]
        arc(cx, cy, r, a0, a1)
        px = cx + r * Math.cos(a1)
        py = cy + r * Math.sin(a1)
      } else if (op === OP_Z) {
        segment(px, py, sx, sy)
        px = sx
        py = sy
      }
    }
  }
  for (let i = 0; i + 3 < extra.length; i += 4) segment(extra[i], extra[i + 1], extra[i + 2], extra[i + 3])

  // Intersections between the nearby segments.
  const count = near.length / 4
  for (let a = 0; a < count; a++) {
    for (let b = a + 1; b < count; b++) {
      const x1 = near[a * 4]
      const y1 = near[a * 4 + 1]
      const x2 = near[a * 4 + 2]
      const y2 = near[a * 4 + 3]
      const x3 = near[b * 4]
      const y3 = near[b * 4 + 1]
      const x4 = near[b * 4 + 2]
      const y4 = near[b * 4 + 3]
      const den = (x1 - x2) * (y3 - y4) - (y1 - y2) * (x3 - x4)
      if (Math.abs(den) < 1e-12) continue
      const t = ((x1 - x3) * (y3 - y4) - (y1 - y3) * (x3 - x4)) / den
      const u = ((x1 - x3) * (y1 - y2) - (y1 - y3) * (x1 - x2)) / den
      if (t < -1e-9 || t > 1 + 1e-9 || u < -1e-9 || u > 1 + 1e-9) continue
      consider(x1 + t * (x2 - x1), y1 + t * (y2 - y1), 'int')
    }
  }
  return best
}
