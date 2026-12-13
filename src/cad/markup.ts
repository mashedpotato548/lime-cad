// The user's own additions to a drawing: lines, shapes, notes and dimensions.
// Each markup is reduced to a few primitives that the screen, the PDF export
// and the DXF export all understand.

import { aciToColor } from './aci'
import { cssColor } from './aci'
import { CAP, FONT, type ViewState } from './render'

export type MarkupKind = 'line' | 'polyline' | 'rect' | 'circle' | 'arc' | 'text' | 'dim' | 'leader' | 'cloud' | 'pen'

export interface Markup {
  id: number
  kind: MarkupKind
  /** AutoCAD colour index. */
  color: number
  /** Flat list of world coordinates (true drawing coordinates). */
  pts: number[]
  closed?: boolean
  text?: string
  /** Text height / arrow size in drawing units. */
  size?: number
}

export type Prim =
  | { t: 'poly'; pts: number[]; closed: boolean; bulge?: number }
  | { t: 'circle'; cx: number; cy: number; r: number }
  | { t: 'arc'; cx: number; cy: number; r: number; a0: number; a1: number }
  | { t: 'solid'; pts: number[] }
  | { t: 'text'; x: number; y: number; h: number; rot: number; text: string; ha: number; va: number }

export const MARKUP_COLORS: { aci: number; name: string }[] = [
  { aci: 1, name: 'Red' },
  { aci: 30, name: 'Orange' },
  { aci: 2, name: 'Yellow' },
  { aci: 3, name: 'Green' },
  { aci: 4, name: 'Cyan' },
  { aci: 5, name: 'Blue' },
  { aci: 6, name: 'Magenta' },
  { aci: 7, name: 'Black / white' },
]

/** Circle through three points, or null when they are collinear. */
export function circleFrom3(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number): { cx: number; cy: number; r: number } | null {
  const d = 2 * (x1 * (y2 - y3) + x2 * (y3 - y1) + x3 * (y1 - y2))
  if (Math.abs(d) < 1e-12) return null
  const s1 = x1 * x1 + y1 * y1
  const s2 = x2 * x2 + y2 * y2
  const s3 = x3 * x3 + y3 * y3
  const cx = (s1 * (y2 - y3) + s2 * (y3 - y1) + s3 * (y1 - y2)) / d
  const cy = (s1 * (x3 - x2) + s2 * (x1 - x3) + s3 * (x2 - x1)) / d
  return { cx, cy, r: Math.hypot(x1 - cx, y1 - cy) }
}

function arrow(tipX: number, tipY: number, fromX: number, fromY: number, size: number): Prim | null {
  const dx = fromX - tipX
  const dy = fromY - tipY
  const len = Math.hypot(dx, dy)
  if (!(len > 0)) return null
  const ux = dx / len
  const uy = dy / len
  const s = Math.min(size, len * 0.45)
  return { t: 'solid', pts: [tipX, tipY, tipX + ux * s - (uy * s) / 6, tipY + uy * s + (ux * s) / 6, tipX + ux * s + (uy * s) / 6, tipY + uy * s - (ux * s) / 6] }
}

export function markupPrims(m: Markup): Prim[] {
  const p = m.pts
  const size = m.size ?? 1
  switch (m.kind) {
    case 'line':
    case 'polyline':
    case 'pen':
      return p.length >= 4 ? [{ t: 'poly', pts: p, closed: !!m.closed }] : []
    case 'rect':
      return p.length >= 4 ? [{ t: 'poly', pts: [p[0], p[1], p[2], p[1], p[2], p[3], p[0], p[3]], closed: true }] : []
    case 'circle': {
      const r = Math.hypot(p[2] - p[0], p[3] - p[1])
      return r > 0 ? [{ t: 'circle', cx: p[0], cy: p[1], r }] : []
    }
    case 'arc': {
      if (p.length < 6) return p.length >= 4 ? [{ t: 'poly', pts: p.slice(0, 4), closed: false }] : []
      const c = circleFrom3(p[0], p[1], p[2], p[3], p[4], p[5])
      if (!c) return [{ t: 'poly', pts: [p[0], p[1], p[4], p[5]], closed: false }]
      let a0 = Math.atan2(p[1] - c.cy, p[0] - c.cx)
      const am = Math.atan2(p[3] - c.cy, p[2] - c.cx)
      let a1 = Math.atan2(p[5] - c.cy, p[4] - c.cx)
      const norm = (a: number) => ((a % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2)
      // Order the ends so the counter-clockwise sweep passes through the middle point.
      if (norm(am - a0) > norm(a1 - a0)) [a0, a1] = [a1, a0]
      return [{ t: 'arc', cx: c.cx, cy: c.cy, r: c.r, a0, a1: a0 + norm(a1 - a0) }]
    }
    case 'text': {
      const lines = (m.text ?? '').split('\n')
      return lines.map((text, i) => ({ t: 'text', x: p[0], y: p[1] - i * size * 1.6, h: size, rot: 0, text, ha: 0, va: 0 }) as Prim).filter((q: any) => q.text.trim())
    }
    case 'dim': {
      if (p.length < 4) return []
      const [ax, ay, bx, by] = p
      const len = Math.hypot(bx - ax, by - ay)
      if (!(len > 0)) return []
      const ux = (bx - ax) / len
      const uy = (by - ay) / len
      const nx = -uy
      const ny = ux
      const hasPos = p.length >= 6
      const d = hasPos ? (p[4] - ax) * nx + (p[5] - ay) * ny : size * 3
      const sign = d < 0 ? -1 : 1
      const a2x = ax + nx * d
      const a2y = ay + ny * d
      const b2x = bx + nx * d
      const b2y = by + ny * d
      const gap = size * 0.5
      const over = size * 0.6
      const out: Prim[] = []
      if (Math.abs(d) > gap) {
        out.push({ t: 'poly', pts: [ax + nx * gap * sign, ay + ny * gap * sign, a2x + nx * over * sign, a2y + ny * over * sign], closed: false })
        out.push({ t: 'poly', pts: [bx + nx * gap * sign, by + ny * gap * sign, b2x + nx * over * sign, b2y + ny * over * sign], closed: false })
      }
      out.push({ t: 'poly', pts: [a2x, a2y, b2x, b2y], closed: false })
      const h1 = arrow(a2x, a2y, b2x, b2y, size)
      const h2 = arrow(b2x, b2y, a2x, a2y, size)
      if (h1) out.push(h1)
      if (h2) out.push(h2)
      // Keep the label readable: never upside down.
      let rot = Math.atan2(uy, ux)
      let tx = nx
      let ty = ny
      if (rot > Math.PI / 2 + 1e-9 || rot <= -Math.PI / 2 + 1e-9) {
        rot += rot > 0 ? -Math.PI : Math.PI
        tx = -nx
        ty = -ny
      }
      out.push({ t: 'text', x: (a2x + b2x) / 2 + tx * size * 0.45, y: (a2y + b2y) / 2 + ty * size * 0.45, h: size, rot, text: m.text ?? '', ha: 1, va: 0 })
      return out
    }
    case 'leader': {
      if (p.length < 4) return []
      const [tx, ty, ex, ey] = p
      const dir = ex >= tx ? 1 : -1
      const lx = ex + dir * size * 1.2
      const out: Prim[] = [{ t: 'poly', pts: [tx, ty, ex, ey, lx, ey], closed: false }]
      const head = arrow(tx, ty, ex, ey, size)
      if (head) out.push(head)
      const lines = (m.text ?? '').split('\n').filter((s) => s.trim())
      const top = ey + ((lines.length - 1) * size * 1.6) / 2
      lines.forEach((text, i) => out.push({ t: 'text', x: lx + dir * size * 0.5, y: top - i * size * 1.6, h: size, rot: 0, text, ha: dir > 0 ? 0 : 2, va: 2 }))
      return out
    }
    case 'cloud': {
      if (p.length < 4) return []
      const x0 = Math.min(p[0], p[2])
      const x1 = Math.max(p[0], p[2])
      const y0 = Math.min(p[1], p[3])
      const y1 = Math.max(p[1], p[3])
      const w = x1 - x0
      const hgt = y1 - y0
      if (!(w > 0) || !(hgt > 0)) return []
      const chord = Math.max(size * 2.2, Math.max(w, hgt) / 40)
      const pts: number[] = []
      const edge = (ax: number, ay: number, bx: number, by: number) => {
        const n = Math.max(1, Math.round(Math.hypot(bx - ax, by - ay) / chord))
        for (let i = 0; i < n; i++) pts.push(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n)
      }
      // Counter-clockwise so that positive bulges point outwards.
      edge(x0, y0, x1, y0)
      edge(x1, y0, x1, y1)
      edge(x1, y1, x0, y1)
      edge(x0, y1, x0, y0)
      return [{ t: 'poly', pts, closed: true, bulge: 0.55 }]
    }
  }
  return []
}

/** Line segments of a markup (for snapping and hit-testing), as x1, y1, x2, y2 quadruples. */
export function markupSegments(m: Markup, out: number[] = []): number[] {
  for (const q of markupPrims(m)) {
    if (q.t === 'poly') {
      const n = q.pts.length / 2
      const count = q.closed ? n : n - 1
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % n
        out.push(q.pts[i * 2], q.pts[i * 2 + 1], q.pts[j * 2], q.pts[j * 2 + 1])
      }
    } else if (q.t === 'circle' || q.t === 'arc') {
      const a0 = q.t === 'arc' ? q.a0 : 0
      const a1 = q.t === 'arc' ? q.a1 : Math.PI * 2
      const steps = 32
      for (let i = 0; i < steps; i++) {
        const u = a0 + ((a1 - a0) * i) / steps
        const v = a0 + ((a1 - a0) * (i + 1)) / steps
        out.push(q.cx + q.r * Math.cos(u), q.cy + q.r * Math.sin(u), q.cx + q.r * Math.cos(v), q.cy + q.r * Math.sin(v))
      }
    } else if (q.t === 'text') {
      const w = q.text.length * q.h * 0.7
      const x0 = q.ha === 1 ? q.x - (w / 2) * Math.cos(q.rot) : q.ha === 2 ? q.x - w * Math.cos(q.rot) : q.x
      const y0 = q.ha === 1 ? q.y - (w / 2) * Math.sin(q.rot) : q.ha === 2 ? q.y - w * Math.sin(q.rot) : q.y
      out.push(x0, y0 + q.h / 2, x0 + w * Math.cos(q.rot), y0 + q.h / 2 + w * Math.sin(q.rot))
    }
  }
  return out
}

/** Distance from a point to the nearest part of a markup, in drawing units. */
export function markupDistance(m: Markup, x: number, y: number): number {
  const segs = markupSegments(m)
  let best = Infinity
  for (let i = 0; i + 3 < segs.length; i += 4) {
    const ax = segs[i]
    const ay = segs[i + 1]
    const dx = segs[i + 2] - ax
    const dy = segs[i + 3] - ay
    const len2 = dx * dx + dy * dy
    let t = len2 > 0 ? ((x - ax) * dx + (y - ay) * dy) / len2 : 0
    t = t < 0 ? 0 : t > 1 ? 1 : t
    const d = Math.hypot(ax + dx * t - x, ay + dy * t - y)
    if (d < best) best = d
  }
  return best
}

/**
 * Draw primitives given in world coordinates. `origin` converts them to the
 * scene's local coordinates; the context must be in CSS-pixel space.
 */
export function drawPrims(ctx: CanvasRenderingContext2D, prims: Prim[], view: ViewState, origin: [number, number], color: string, dpr: number, lineWidth = 1.6) {
  const X = (x: number) => (x - origin[0]) * view.scale + view.tx
  const Y = (y: number) => view.ty - (y - origin[1]) * view.scale
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.strokeStyle = color
  ctx.fillStyle = color
  ctx.lineWidth = lineWidth
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.setLineDash([])
  for (const q of prims) {
    if (q.t === 'poly') {
      const n = q.pts.length / 2
      if (n < 2) continue
      ctx.beginPath()
      ctx.moveTo(X(q.pts[0]), Y(q.pts[1]))
      const count = q.closed ? n : n - 1
      for (let i = 0; i < count; i++) {
        const j = (i + 1) % n
        const ax = q.pts[i * 2]
        const ay = q.pts[i * 2 + 1]
        const bx = q.pts[j * 2]
        const by = q.pts[j * 2 + 1]
        if (q.bulge) {
          const b = q.bulge
          const dx = bx - ax
          const dy = by - ay
          const k = (1 - b * b) / (4 * b)
          const cx = (ax + bx) / 2 - dy * k
          const cy = (ay + by) / 2 + dx * k
          const r = (Math.hypot(dx, dy) * (1 + b * b)) / (4 * Math.abs(b))
          const a0 = Math.atan2(ay - cy, ax - cx)
          const a1 = a0 + 4 * Math.atan(b)
          // Screen y points down, so angles are negated and the direction flips.
          ctx.arc(X(cx), Y(cy), r * view.scale, -a0, -a1, a1 > a0)
        } else ctx.lineTo(X(bx), Y(by))
      }
      if (q.closed) ctx.closePath()
      ctx.stroke()
    } else if (q.t === 'circle') {
      ctx.beginPath()
      ctx.arc(X(q.cx), Y(q.cy), q.r * view.scale, 0, Math.PI * 2)
      ctx.stroke()
    } else if (q.t === 'arc') {
      ctx.beginPath()
      ctx.arc(X(q.cx), Y(q.cy), q.r * view.scale, -q.a0, -q.a1, true)
      ctx.stroke()
    } else if (q.t === 'solid') {
      ctx.beginPath()
      ctx.moveTo(X(q.pts[0]), Y(q.pts[1]))
      for (let i = 2; i < q.pts.length; i += 2) ctx.lineTo(X(q.pts[i]), Y(q.pts[i + 1]))
      ctx.closePath()
      ctx.fill()
    } else if (q.t === 'text') {
      const hpx = q.h * view.scale
      if (hpx < 1.5) continue
      const k = hpx / CAP
      const c = Math.cos(q.rot)
      const s = Math.sin(q.rot)
      ctx.font = FONT
      ctx.textBaseline = 'alphabetic'
      ctx.textAlign = q.ha === 1 ? 'center' : q.ha === 2 ? 'right' : 'left'
      ctx.setTransform(dpr * k * c, -dpr * k * s, dpr * k * s, dpr * k * c, dpr * X(q.x), dpr * Y(q.y))
      ctx.fillText(q.text, 0, q.va === 3 ? CAP : q.va === 2 ? CAP / 2 : 0)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    }
  }
}

export function markupCss(aci: number, paper: boolean): string {
  return cssColor(aciToColor(aci), paper ? '#000000' : '#ffffff')
}
