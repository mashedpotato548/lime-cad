// Turns a parsed drawing database (from LibreDWG) into a flat display list.
// Blocks are expanded, styles resolved, and geometry grouped into batches by
// style and by area so the renderer can skip what is off screen.

import { aciToColor } from './aci'
import { parseMText, plainText } from './text'
import { FG, OP_A, OP_L, OP_M, OP_N, OP_Z, type FillBatch, type PatternHatch, type PatternLine, type Scene, type SceneLayer, type StrokeBatch, type TextItem } from './types'

type Mat = [number, number, number, number, number, number]
type Ent = any

const TAU = Math.PI * 2
const IDENT: Mat = [1, 0, 0, 1, 0, 0]
const GRID = 12
/** Upper bound on display-list size (in float64 values) so huge drawings stay within a phone's memory. */
const BUDGET = 18_000_000
const MAX_DEPTH = 12

const mul = (m: Mat, n: Mat): Mat => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
]

// DWG stores lineweights as an index into this table (1/100 mm).
const LW_TABLE = [0, 5, 9, 13, 15, 18, 20, 25, 30, 35, 40, 50, 53, 60, 70, 80, 90, 100, 106, 120, 140, 158, 200, 211]
const LW_BYLAYER = -1
const LW_BYBLOCK = -2
const LW_DEFAULT = 25

function decodeLw(v: unknown): number {
  if (typeof v !== 'number' || !isFinite(v)) return LW_BYLAYER
  if (v === 29 || v === -1) return LW_BYLAYER
  if (v === 30 || v === -2) return LW_BYBLOCK
  if (v === 31 || v === -3) return LW_DEFAULT
  if (v >= 0 && v < LW_TABLE.length) return LW_TABLE[v]
  return LW_DEFAULT
}

interface Ctx {
  /** Layer of the enclosing INSERT (entities on layer "0" inherit it), -1 at top level. */
  layer: number
  /** Colour, lineweight and dash pattern that BYBLOCK resolves to. */
  color: number
  lw: number
  dash: number[] | null
  depth: number
}

interface StyleDef {
  kind: 0 | 1 // 0 stroke, 1 fill
  layer: number
  color: number
  lw: number
  width: number
  dash: number[] | null
  alpha: number
}

interface LayerInfo extends SceneLayer {
  lw: number
  ltype: string
}

export function buildScene(db: any): Scene {
  // ------------------------------------------------------------ tables
  const layers: LayerInfo[] = []
  const layerIndex = new Map<string, number>()
  for (const l of db.tables?.LAYER?.entries ?? []) {
    const ci = typeof l.colorIndex === 'number' ? l.colorIndex : 7
    const color = Math.abs(ci) >= 1 && Math.abs(ci) <= 255 ? aciToColor(ci) : typeof l.color === 'number' ? (l.color & 0xffffff) === 0xffffff ? FG : l.color & 0xffffff : FG
    layerIndex.set(String(l.name).toUpperCase(), layers.length)
    const lw = decodeLw(l.lineweight)
    layers.push({ name: String(l.name), color, on: !(l.off || l.frozen || ci < 0), count: 0, lw: lw < 0 ? LW_DEFAULT : lw, ltype: String(l.lineType ?? '') })
  }
  if (!layerIndex.has('0')) {
    layerIndex.set('0', layers.length)
    layers.push({ name: '0', color: FG, on: true, count: 0, lw: LW_DEFAULT, ltype: '' })
  }
  const layer0 = layerIndex.get('0')!
  const getLayer = (name: unknown): number => {
    const key = String(name ?? '0').toUpperCase()
    let i = layerIndex.get(key)
    if (i === undefined) {
      i = layers.length
      layerIndex.set(key, i)
      layers.push({ name: String(name), color: FG, on: true, count: 0, lw: LW_DEFAULT, ltype: '' })
    }
    return i
  }

  const header = db.header ?? {}
  const ltscale = header.LTSCALE > 0 ? header.LTSCALE : 1
  const ltypes = new Map<string, number[]>()
  for (const lt of db.tables?.LTYPE?.entries ?? []) {
    const pat: number[] = []
    for (const el of lt.pattern ?? []) {
      const len = Number(el.elementLength)
      if (isFinite(len)) pat.push(len)
    }
    if (pat.length >= 2 && pat.some((v) => v < 0)) ltypes.set(String(lt.name).toUpperCase(), pat)
  }
  const dashCache = new Map<string, number[] | null>()
  const dashFor = (name: string, scale: number): number[] | null => {
    const pat = ltypes.get(name.toUpperCase())
    if (!pat) return null
    const key = name.toUpperCase() + '|' + scale.toPrecision(6)
    let d = dashCache.get(key)
    if (d === undefined) {
      const period = pat.reduce((s, v) => s + Math.abs(v), 0) * scale
      // Canvas wants alternating dash / gap lengths starting with a dash.
      d = []
      for (const v of pat) {
        const len = Math.abs(v) * scale
        const isDash = v >= 0
        if ((d.length % 2 === 0) !== isDash) d.push(0)
        d.push(len === 0 ? period * 0.02 : len)
      }
      if (d.length % 2) d.push(0)
      if (!(period > 0)) d = null
      dashCache.set(key, d)
    }
    return d
  }

  const blocks = new Map<string, Ent>()
  const blocksByHandle = new Map<string, Ent>()
  let modelSpace: Ent | null = null
  for (const b of db.tables?.BLOCK_RECORD?.entries ?? []) {
    const name = String(b.name ?? '')
    blocks.set(name.toUpperCase(), b)
    if (b.handle != null) blocksByHandle.set(String(b.handle).toUpperCase(), b)
    if (/^\*MODEL_SPACE$/i.test(name)) modelSpace = b
  }
  const dimStyles = new Map<string, Ent>()
  for (const s of db.tables?.DIMSTYLE?.entries ?? []) dimStyles.set(String(s.name).toUpperCase(), s)

  // ------------------------------------------------------------ output buffers
  let buf = new Float64Array(1 << 18)
  let n = 0
  let cap = 1 << 14
  let recStyle = new Int32Array(cap)
  let recStart = new Uint32Array(cap)
  let recEnd = new Uint32Array(cap)
  let recBox = new Float64Array(cap * 4)
  let recCount = 0
  const styles: StyleDef[] = []
  const styleIds = new Map<string, number>()
  const texts: TextItem[] = []
  const patterns: PatternHatch[] = []
  const infinite: { style: number; x: number; y: number; dx: number; dy: number; ray: boolean }[] = []
  const skipped: Record<string, number> = {}
  let truncated = false
  let entityCount = 0

  let curStyle = -1
  let curStart = 0
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity

  const need = (k: number) => {
    if (n + k > buf.length) {
      const bigger = new Float64Array(Math.max(buf.length * 2, n + k))
      bigger.set(buf.subarray(0, n))
      buf = bigger
    }
  }
  const grow = (x: number, y: number) => {
    if (x < x0) x0 = x
    if (x > x1) x1 = x
    if (y < y0) y0 = y
    if (y > y1) y1 = y
  }
  const styleId = (kind: 0 | 1, layer: number, color: number, lw: number, width: number, dash: number[] | null, alpha: number): number => {
    const key = `${kind}|${layer}|${color}|${lw}|${width}|${dash ? dash.join(',') : ''}|${alpha}`
    let id = styleIds.get(key)
    if (id === undefined) {
      id = styles.length
      styleIds.set(key, id)
      styles.push({ kind, layer, color, lw, width, dash, alpha })
    }
    return id
  }
  const begin = (style: number) => {
    curStyle = style
    curStart = n
    x0 = y0 = Infinity
    x1 = y1 = -Infinity
  }
  const end = () => {
    if (n === curStart || !isFinite(x0 + y0 + x1 + y1)) {
      n = curStart
      return
    }
    if (recCount === cap) {
      cap *= 2
      const s = new Int32Array(cap)
      s.set(recStyle)
      recStyle = s
      const a = new Uint32Array(cap)
      a.set(recStart)
      recStart = a
      const e = new Uint32Array(cap)
      e.set(recEnd)
      recEnd = e
      const b = new Float64Array(cap * 4)
      b.set(recBox)
      recBox = b
    }
    recStyle[recCount] = curStyle
    recStart[recCount] = curStart
    recEnd[recCount] = n
    recBox[recCount * 4] = x0
    recBox[recCount * 4 + 1] = y0
    recBox[recCount * 4 + 2] = x1
    recBox[recCount * 4 + 3] = y1
    recCount++
    layers[styles[curStyle].layer].count++
    curStart = n
  }

  // ------------------------------------------------------------ path primitives (take a transform)
  const moveTo = (m: Mat, x: number, y: number) => {
    const X = m[0] * x + m[2] * y + m[4]
    const Y = m[1] * x + m[3] * y + m[5]
    need(3)
    buf[n++] = OP_M
    buf[n++] = X
    buf[n++] = Y
    grow(X, Y)
  }
  const lineTo = (m: Mat, x: number, y: number) => {
    const X = m[0] * x + m[2] * y + m[4]
    const Y = m[1] * x + m[3] * y + m[5]
    need(3)
    buf[n++] = OP_L
    buf[n++] = X
    buf[n++] = Y
    grow(X, Y)
  }
  const close = () => {
    need(1)
    buf[n++] = OP_Z
  }
  /** Arc from angle a0 sweeping by `sweep` radians (positive = counter-clockwise). Continues the current sub-path. */
  const arcTo = (m: Mat, cx: number, cy: number, r: number, a0: number, sweep: number) => {
    if (!(r > 0) || !isFinite(r + a0 + sweep + cx + cy)) return
    const sx2 = m[0] * m[0] + m[1] * m[1]
    const sy2 = m[2] * m[2] + m[3] * m[3]
    const dot = m[0] * m[2] + m[1] * m[3]
    const big = Math.max(sx2, sy2)
    if (Math.abs(sx2 - sy2) <= 1e-7 * big && Math.abs(dot) <= 1e-7 * big) {
      const s = Math.sqrt(sx2)
      const phi = Math.atan2(m[1], m[0])
      const det = m[0] * m[3] - m[1] * m[2]
      const X = m[0] * cx + m[2] * cy + m[4]
      const Y = m[1] * cx + m[3] * cy + m[5]
      const R = r * s
      const A0 = det >= 0 ? a0 + phi : phi - a0
      const SW = det >= 0 ? sweep : -sweep
      need(6)
      buf[n++] = OP_A
      buf[n++] = X
      buf[n++] = Y
      buf[n++] = R
      buf[n++] = A0
      buf[n++] = A0 + SW
      // Tight bounds: both ends plus any axis extreme the sweep passes through.
      const lo = Math.min(A0, A0 + SW)
      const hi = Math.max(A0, A0 + SW)
      grow(X + R * Math.cos(lo), Y + R * Math.sin(lo))
      grow(X + R * Math.cos(hi), Y + R * Math.sin(hi))
      for (let q = Math.ceil(lo / (Math.PI / 2)); q * (Math.PI / 2) <= hi; q++) grow(X + R * Math.cos((q * Math.PI) / 2), Y + R * Math.sin((q * Math.PI) / 2))
    } else {
      const steps = Math.max(8, Math.ceil((Math.abs(sweep) / TAU) * 96))
      for (let i = 1; i <= steps; i++) {
        const a = a0 + (sweep * i) / steps
        lineTo(m, cx + r * Math.cos(a), cy + r * Math.sin(a))
      }
    }
  }
  /** Segment from (xa, ya) to (xb, yb) with a DXF bulge. Assumes the pen is already at the start. */
  const bulgeTo = (m: Mat, xa: number, ya: number, xb: number, yb: number, bulge: number) => {
    if (!bulge || !isFinite(bulge) || Math.abs(bulge) < 1e-9) {
      lineTo(m, xb, yb)
      return
    }
    const dx = xb - xa
    const dy = yb - ya
    const chord = Math.hypot(dx, dy)
    if (chord < 1e-12) return
    const k = (1 - bulge * bulge) / (4 * bulge)
    const cx = (xa + xb) / 2 - dy * k
    const cy = (ya + yb) / 2 + dx * k
    const r = (chord * (1 + bulge * bulge)) / (4 * Math.abs(bulge))
    arcTo(m, cx, cy, r, Math.atan2(ya - cy, xa - cx), 4 * Math.atan(bulge))
  }

  // ------------------------------------------------------------ style resolution
  const ocs = (e: Ent, m: Mat): Mat => {
    const ex = e.extrusionDirection
    return ex && ex.z < 0 ? mul(m, [-1, 0, 0, 1, 0, 0]) : m
  }
  const resolveLayer = (e: Ent, ctx: Ctx): number => {
    const li = getLayer(e.layer)
    return ctx.depth > 0 && li === layer0 && ctx.layer >= 0 ? ctx.layer : li
  }
  const resolveColor = (e: Ent, ctx: Ctx, li: number): number => {
    if (typeof e.color === 'number') return (e.color & 0xffffff) === 0xffffff ? FG : e.color & 0xffffff
    const ci = e.colorIndex
    if (ci === 0) return ctx.color
    if (typeof ci !== 'number' || ci === 256 || ci < 0 || ci > 256) return layers[li].color
    return aciToColor(ci)
  }
  const resolveLw = (e: Ent, ctx: Ctx, li: number): number => {
    const lw = decodeLw(e.lineweight)
    return lw === LW_BYLAYER ? layers[li].lw : lw === LW_BYBLOCK ? ctx.lw : lw
  }
  const resolveDash = (e: Ent, ctx: Ctx, li: number, m: Mat): number[] | null => {
    let name = String(e.lineType ?? '')
    const upper = name.toUpperCase()
    if (upper === 'BYBLOCK') return ctx.dash
    if (!name || upper === 'BYLAYER') name = layers[li].ltype
    if (!name || name.toUpperCase() === 'CONTINUOUS') return null
    const s = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
    const ents = typeof e.lineTypeScale === 'number' && e.lineTypeScale > 0 ? e.lineTypeScale : 1
    return dashFor(name, ltscale * ents * s)
  }
  const stroke = (e: Ent, ctx: Ctx, m: Mat, width = 0): number => {
    const li = resolveLayer(e, ctx)
    return styleId(0, li, resolveColor(e, ctx, li), resolveLw(e, ctx, li), width, width > 0 ? null : resolveDash(e, ctx, li, m), 1)
  }
  const fill = (e: Ent, ctx: Ctx, alpha = 1): number => {
    const li = resolveLayer(e, ctx)
    return styleId(1, li, resolveColor(e, ctx, li), 0, 0, null, alpha)
  }

  // ------------------------------------------------------------ text
  const textHeights: number[] = []
  const addText = (m: Mat, li: number, color: number, x: number, y: number, h: number, rot: number, wf: number, ha: number, va: number, text: string, fit?: number) => {
    if (!text || !(h > 0) || !isFinite(x + y + h + rot)) return
    const X = m[0] * x + m[2] * y + m[4]
    const Y = m[1] * x + m[3] * y + m[5]
    // Transform the text's own axes to find its on-screen direction and size.
    const c = Math.cos(rot)
    const s = Math.sin(rot)
    let ux = m[0] * c + m[2] * s
    let uy = m[1] * c + m[3] * s
    const vx = -m[0] * s + m[2] * c
    const vy = -m[1] * s + m[3] * c
    const su = Math.hypot(ux, uy)
    const sv = Math.hypot(vx, vy)
    if (!(su > 0) || !(sv > 0)) return
    // A mirrored block would draw the text backwards: keep it readable instead.
    if (ux * vy - uy * vx < 0) {
      ux = -ux
      uy = -uy
      ha = 2 - ha
    }
    const H = h * sv
    texts.push({ layer: li, color, x: X, y: Y, h: H, rot: Math.atan2(uy, ux), wf: (wf || 1) * (su / sv), ha, va, text, fit: fit ? fit * su : undefined })
    layers[li].count++
    if (textHeights.length < 20000) textHeights.push(H)
  }

  const emitTextBase = (t: Ent, e: Ent, ctx: Ctx, m0: Mat) => {
    const str = plainText(String(t.text ?? ''))
    if (!str.trim()) return
    const m = ocs(t.extrusionDirection ? t : e, m0)
    const li = resolveLayer(e, ctx)
    const color = resolveColor(e, ctx, li)
    const ha = t.halign | 0
    const va = t.valign | 0
    const sp = t.startPoint ?? { x: 0, y: 0 }
    const ep = t.endPoint ?? sp
    let rot = Number(t.rotation) || 0
    const h = Number(t.textHeight) || 0
    const wf = Number(t.xScale) || 1
    if (ha === 0 && va === 0) addText(m, li, color, sp.x, sp.y, h, rot, wf, 0, 0, str)
    else if (ha === 3 || ha === 5) {
      // Aligned / fit: stretched between the two points.
      const dx = ep.x - sp.x
      const dy = ep.y - sp.y
      const len = Math.hypot(dx, dy)
      if (len > 0) rot = Math.atan2(dy, dx)
      addText(m, li, color, sp.x, sp.y, h, rot, wf, 0, 0, str, len > 0 ? len : undefined)
    } else if (ha === 4) addText(m, li, color, ep.x, ep.y, h, rot, wf, 1, 2, str)
    else addText(m, li, color, ep.x, ep.y, h, rot, wf, Math.min(ha, 2), va, str)
  }

  const emitMText = (e: Ent, ctx: Ctx, m0: Mat, raw: string, ip: { x: number; y: number }, h: number, attach: number, rotation: number, width: number, spacing: number) => {
    if (!(h > 0)) return
    const m = ocs(e, m0)
    const li = resolveLayer(e, ctx)
    const color = resolveColor(e, ctx, li)
    const lines = parseMText(raw, h, width)
    if (!lines.length) return
    const ha = (attach - 1) % 3
    const row = Math.floor((attach - 1) / 3) // 0 top, 1 middle, 2 bottom
    const c = Math.cos(rotation)
    const s = Math.sin(rotation)
    let total = 0
    for (let i = 0; i < lines.length; i++) total += i === 0 ? lines[i].h : lines[i].h * 1.6667 * spacing
    // y is the distance of the first baseline below the insertion point.
    let y = row === 0 ? lines[0].h : row === 1 ? lines[0].h - total / 2 : lines[0].h - total
    for (let i = 0; i < lines.length; i++) {
      if (i > 0) y += lines[i].h * 1.6667 * spacing
      const ln = lines[i]
      if (ln.text.trim()) addText(m, li, ln.color ?? color, ip.x + y * s, ip.y - y * c, ln.h, rotation, 1, ha, 0, ln.text)
    }
  }

  // ------------------------------------------------------------ curves
  const emitSpline = (m: Mat, e: Ent, closed: boolean) => {
    const cps: { x: number; y: number }[] = e.controlPoints ?? []
    const degree = Math.max(1, e.degree | 0)
    const knots: number[] = e.knots ?? []
    if (cps.length > degree && knots.length >= cps.length + degree + 1) {
      const w: number[] | undefined = e.weights?.length === cps.length ? e.weights : undefined
      const lo = knots[degree]
      const hi = knots[cps.length]
      const steps = Math.min(4000, Math.max(24, cps.length * 10))
      const dx = new Float64Array(degree + 1)
      const dy = new Float64Array(degree + 1)
      const dw = new Float64Array(degree + 1)
      let span = degree
      for (let i = 0; i <= steps; i++) {
        const t = i === steps ? hi : lo + ((hi - lo) * i) / steps
        while (span < cps.length - 1 && knots[span + 1] <= t) span++
        for (let j = 0; j <= degree; j++) {
          const cp = cps[span - degree + j]
          const wt = w ? w[span - degree + j] || 1 : (cp as any).weight || 1
          dx[j] = cp.x * wt
          dy[j] = cp.y * wt
          dw[j] = wt
        }
        for (let r = 1; r <= degree; r++) {
          for (let j = degree; j >= r; j--) {
            const ki = span - degree + j
            const den = knots[ki + degree - r + 1] - knots[ki]
            const a = den > 0 ? (t - knots[ki]) / den : 0
            dx[j] = (1 - a) * dx[j - 1] + a * dx[j]
            dy[j] = (1 - a) * dy[j - 1] + a * dy[j]
            dw[j] = (1 - a) * dw[j - 1] + a * dw[j]
          }
        }
        const px = dx[degree] / (dw[degree] || 1)
        const py = dy[degree] / (dw[degree] || 1)
        if (i === 0) moveTo(m, px, py)
        else lineTo(m, px, py)
      }
      if (closed) close()
      return true
    }
    const fps: { x: number; y: number }[] = e.fitPoints ?? e.fitDatum ?? []
    if (fps.length >= 2) {
      // Smooth interpolation through the fit points (Catmull-Rom).
      const pts = closed ? [fps[fps.length - 1], ...fps, fps[0], fps[1]] : [fps[0], ...fps, fps[fps.length - 1]]
      moveTo(m, pts[1].x, pts[1].y)
      for (let i = 1; i < pts.length - 2; i++) {
        const p0 = pts[i - 1]
        const p1 = pts[i]
        const p2 = pts[i + 1]
        const p3 = pts[i + 2]
        for (let k = 1; k <= 12; k++) {
          const t = k / 12
          const t2 = t * t
          const t3 = t2 * t
          lineTo(
            m,
            0.5 * (2 * p1.x + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3),
            0.5 * (2 * p1.y + (-p0.y + p2.y) * t + (2 * p0.y - 5 * p1.y + 4 * p2.y - p3.y) * t2 + (-p0.y + 3 * p1.y - 3 * p2.y + p3.y) * t3),
          )
        }
      }
      return true
    }
    if (cps.length >= 2) {
      moveTo(m, cps[0].x, cps[0].y)
      for (let i = 1; i < cps.length; i++) lineTo(m, cps[i].x, cps[i].y)
      return true
    }
    return false
  }

  const ellipsePath = (m: Mat, cx: number, cy: number, mx: number, my: number, ratio: number, t0: number, t1: number, flip: boolean, start: boolean) => {
    let sweep = t1 - t0
    if (!(Math.abs(sweep) > 1e-9)) sweep = TAU
    while (sweep < 0) sweep += TAU
    if (sweep > TAU + 1e-9) sweep = TAU
    const nx = (flip ? my : -my) * ratio
    const ny = (flip ? -mx : mx) * ratio
    const steps = Math.max(12, Math.ceil((sweep / TAU) * 144))
    for (let i = 0; i <= steps; i++) {
      const t = t0 + (sweep * i) / steps
      const x = cx + mx * Math.cos(t) + nx * Math.sin(t)
      const y = cy + my * Math.cos(t) + ny * Math.sin(t)
      if (i === 0 && start) moveTo(m, x, y)
      else lineTo(m, x, y)
    }
  }

  /** Draws a polyline with per-vertex widths and bulges. */
  const emitPolyline = (e: Ent, ctx: Ctx, m: Mat, verts: Ent[], closed: boolean, constWidth: number) => {
    if (verts.length < 2) {
      if (verts.length === 1) {
        begin(stroke(e, ctx, m))
        moveTo(m, verts[0].x, verts[0].y)
        lineTo(m, verts[0].x, verts[0].y)
        end()
      }
      return
    }
    const count = closed ? verts.length : verts.length - 1
    const segW = (i: number): [number, number] => {
      const a = verts[i].startWidth || 0
      const b = verts[i].endWidth || 0
      return a || b ? [a, b] : [constWidth, constWidth]
    }
    const scale = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
    let i = 0
    while (i < count) {
      const [wa, wb] = segW(i)
      const v = verts[i]
      const nx = verts[(i + 1) % verts.length]
      if (wa !== wb && !v.bulge) {
        // Tapered segment (typically an arrowhead): fill a trapezoid.
        const dx = nx.x - v.x
        const dy = nx.y - v.y
        const len = Math.hypot(dx, dy)
        if (len > 0) {
          const px = -dy / len
          const py = dx / len
          begin(fill(e, ctx))
          moveTo(m, v.x + (px * wa) / 2, v.y + (py * wa) / 2)
          lineTo(m, nx.x + (px * wb) / 2, nx.y + (py * wb) / 2)
          lineTo(m, nx.x - (px * wb) / 2, nx.y - (py * wb) / 2)
          lineTo(m, v.x - (px * wa) / 2, v.y - (py * wa) / 2)
          close()
          end()
        }
        i++
        continue
      }
      // Run of segments sharing one width.
      const w = wa === wb ? wa : Math.max(wa, wb)
      let j = i
      begin(stroke(e, ctx, m, w * scale))
      moveTo(m, v.x, v.y)
      while (j < count) {
        const [a, b] = segW(j)
        const cur = verts[j]
        if (j > i && ((a !== b && !cur.bulge) || (a === b ? a : Math.max(a, b)) !== w)) break
        const next = verts[(j + 1) % verts.length]
        bulgeTo(m, cur.x, cur.y, next.x, next.y, cur.bulge)
        j++
      }
      if (closed && i === 0 && j === count) close()
      end()
      i = j
    }
  }

  const arrowHead = (e: Ent, ctx: Ctx, m: Mat, tip: { x: number; y: number }, from: { x: number; y: number }, size: number) => {
    const dx = from.x - tip.x
    const dy = from.y - tip.y
    const len = Math.hypot(dx, dy)
    if (!(len > 0) || !(size > 0)) return
    const ux = dx / len
    const uy = dy / len
    const s = Math.min(size, len)
    begin(fill(e, ctx))
    moveTo(m, tip.x, tip.y)
    lineTo(m, tip.x + ux * s - (uy * s) / 6, tip.y + uy * s + (ux * s) / 6)
    lineTo(m, tip.x + ux * s + (uy * s) / 6, tip.y + uy * s - (ux * s) / 6)
    close()
    end()
  }

  const hatchBoundary = (m: Mat, paths: Ent[]) => {
    for (const p of paths) {
      if (p.vertices) {
        const vs: Ent[] = p.vertices
        if (vs.length < 2) continue
        moveTo(m, vs[0].x, vs[0].y)
        const cnt = p.isClosed === false ? vs.length - 1 : vs.length
        for (let i = 0; i < cnt; i++) {
          const a = vs[i]
          const b = vs[(i + 1) % vs.length]
          bulgeTo(m, a.x, a.y, b.x, b.y, a.bulge)
        }
        close()
      } else if (p.edges) {
        let first = true
        for (const ed of p.edges as Ent[]) {
          if (ed.type === 1) {
            if (first) moveTo(m, ed.start.x, ed.start.y)
            else lineTo(m, ed.start.x, ed.start.y)
            lineTo(m, ed.end.x, ed.end.y)
          } else if (ed.type === 2) {
            const ccw = ed.isCCW !== false && ed.isCCW !== 0
            let a0 = ed.startAngle
            let a1 = ed.endAngle
            if (!ccw) {
              a0 = -a0
              a1 = -a1
            }
            let sweep = a1 - a0
            if (ccw) {
              while (sweep <= 1e-12) sweep += TAU
            } else {
              while (sweep >= -1e-12) sweep -= TAU
            }
            const sx = ed.center.x + ed.radius * Math.cos(a0)
            const sy = ed.center.y + ed.radius * Math.sin(a0)
            if (first) moveTo(m, sx, sy)
            else lineTo(m, sx, sy)
            arcTo(m, ed.center.x, ed.center.y, ed.radius, a0, sweep)
          } else if (ed.type === 3) {
            const ccw = ed.isCCW !== false && ed.isCCW !== 0
            const ratio = ed.lengthOfMinorAxis
            let t0 = ed.startAngle
            let t1 = ed.endAngle
            if (!ccw) {
              // Clockwise ellipse arcs are stored mirrored; walk them backwards.
              const a = -t1
              t1 = -t0
              t0 = a
            }
            ellipsePath(m, ed.center.x, ed.center.y, ed.end.x, ed.end.y, ratio, t0, t1, false, first)
          } else if (ed.type === 4) {
            if (!first) {
              const p0 = ed.controlPoints?.[0] ?? ed.fitDatum?.[0]
              if (p0) lineTo(m, p0.x, p0.y)
            }
            const mark = n
            emitSpline(m, ed, false)
            // Splines start with a move; join them to the running loop instead.
            if (!first && n > mark && buf[mark] === OP_M) buf[mark] = OP_L
          }
          first = false
        }
        close()
      }
    }
  }

  // ------------------------------------------------------------ entities
  const emitBlock = (block: Ent, e: Ent, ctx: Ctx, m: Mat) => {
    if (ctx.depth >= MAX_DEPTH) return
    const li = resolveLayer(e, ctx)
    const inner: Ctx = { layer: li, color: resolveColor(e, ctx, li), lw: resolveLw(e, ctx, li), dash: resolveDash(e, ctx, li, m), depth: ctx.depth + 1 }
    for (const child of block.entities ?? []) emit(child, inner, m)
  }

  const emit = (e: Ent, ctx: Ctx, m0: Mat) => {
    if (!e || e.isVisible === false) return
    if (n > BUDGET) {
      truncated = true
      return
    }
    entityCount++
    switch (e.type) {
      case 'LINE': {
        begin(stroke(e, ctx, m0))
        moveTo(m0, e.startPoint.x, e.startPoint.y)
        lineTo(m0, e.endPoint.x, e.endPoint.y)
        end()
        break
      }
      case 'CIRCLE': {
        const m = ocs(e, m0)
        begin(stroke(e, ctx, m))
        moveTo(m, e.center.x + e.radius, e.center.y)
        arcTo(m, e.center.x, e.center.y, e.radius, 0, TAU)
        end()
        break
      }
      case 'ARC': {
        const m = ocs(e, m0)
        let sweep = e.endAngle - e.startAngle
        while (sweep <= 1e-12) sweep += TAU
        begin(stroke(e, ctx, m))
        moveTo(m, e.center.x + e.radius * Math.cos(e.startAngle), e.center.y + e.radius * Math.sin(e.startAngle))
        arcTo(m, e.center.x, e.center.y, e.radius, e.startAngle, sweep)
        end()
        break
      }
      case 'ELLIPSE': {
        const flip = !!e.extrusionDirection && e.extrusionDirection.z < 0
        begin(stroke(e, ctx, m0))
        ellipsePath(m0, e.center.x, e.center.y, e.majorAxisEndPoint.x, e.majorAxisEndPoint.y, e.axisRatio, e.startAngle, e.endAngle, flip, true)
        end()
        break
      }
      case 'LWPOLYLINE': {
        emitPolyline(e, ctx, ocs(e, m0), e.vertices ?? [], (e.flag & 1) === 1, e.constantWidth > 0 ? e.constantWidth : 0)
        break
      }
      case 'POLYLINE2D': {
        if (e.flag & 64 || e.flag & 16) {
          skipped.MESH = (skipped.MESH ?? 0) + 1
          break
        }
        // Skip the control frame of curve-fitted polylines.
        const verts = (e.vertices ?? []).filter((v: Ent) => !(v.flag & 16))
        emitPolyline(e, ctx, ocs(e, m0), verts, (e.flag & 1) === 1, e.startWidth > 0 && e.startWidth === e.endWidth ? e.startWidth : 0)
        break
      }
      case 'POLYLINE3D': {
        const verts = (e.vertices ?? []).filter((v: Ent) => !(v.flag & 16))
        if (verts.length < 2) break
        begin(stroke(e, ctx, m0))
        moveTo(m0, verts[0].x, verts[0].y)
        for (let i = 1; i < verts.length; i++) lineTo(m0, verts[i].x, verts[i].y)
        if (e.flag & 1) close()
        end()
        break
      }
      case 'SPLINE': {
        begin(stroke(e, ctx, m0))
        emitSpline(m0, e, false)
        end()
        break
      }
      case 'POINT': {
        begin(stroke(e, ctx, m0))
        moveTo(m0, e.position.x, e.position.y)
        lineTo(m0, e.position.x, e.position.y)
        end()
        break
      }
      case 'SOLID':
      case 'TRACE': {
        const m = ocs(e, m0)
        const c4 = e.corner4 ?? e.corner3
        begin(fill(e, ctx))
        moveTo(m, e.corner1.x, e.corner1.y)
        lineTo(m, e.corner2.x, e.corner2.y)
        lineTo(m, c4.x, c4.y)
        lineTo(m, e.corner3.x, e.corner3.y)
        close()
        end()
        break
      }
      case '3DFACE': {
        const c4 = e.corner4 ?? e.corner3
        begin(stroke(e, ctx, m0))
        moveTo(m0, e.corner1.x, e.corner1.y)
        lineTo(m0, e.corner2.x, e.corner2.y)
        lineTo(m0, e.corner3.x, e.corner3.y)
        lineTo(m0, c4.x, c4.y)
        close()
        end()
        break
      }
      case 'TEXT': {
        emitTextBase(e, e, ctx, m0)
        break
      }
      case 'ATTRIB': {
        if (e.flags & 1) break
        if (e.text) emitTextBase(e.text, e, ctx, m0)
        break
      }
      case 'ATTDEF': {
        // Attribute definitions are placeholders: only shown outside of blocks, or when constant.
        if (e.flags & 1) break
        if (ctx.depth > 0 && !(e.flags & 2)) break
        if (e.text) emitTextBase({ ...e.text, text: e.text.text || e.tag }, e, ctx, m0)
        break
      }
      case 'MTEXT': {
        const dir = e.direction
        const rot = dir && (Math.abs(dir.x) > 1e-12 || Math.abs(dir.y) > 1e-12) ? Math.atan2(dir.y, dir.x) : Number(e.rotation) || 0
        emitMText(e, ctx, m0, String(e.text ?? ''), e.insertionPoint, e.textHeight, e.attachmentPoint || 1, rot, e.rectWidth || 0, e.lineSpacing > 0 ? e.lineSpacing : 1)
        break
      }
      case 'INSERT': {
        const block = blocks.get(String(e.name ?? '').toUpperCase())
        if (block && !/^\*(MODEL|PAPER)_SPACE/i.test(String(block.name))) {
          const base = block.basePoint ?? { x: 0, y: 0 }
          const c = Math.cos(e.rotation || 0)
          const s = Math.sin(e.rotation || 0)
          const sx = e.xScale || 1
          const sy = e.yScale || 1
          const mo = ocs(e, m0)
          const cols = Math.max(1, Math.min(e.columnCount | 0 || 1, 200))
          const rows = Math.max(1, Math.min(e.rowCount | 0 || 1, 200))
          for (let r = 0; r < rows; r++) {
            for (let k = 0; k < cols; k++) {
              const ox = k * (e.columnSpacing || 0)
              const oy = r * (e.rowSpacing || 0)
              const local: Mat = [c * sx, s * sx, -s * sy, c * sy, e.insertionPoint.x + c * ox - s * oy, e.insertionPoint.y + s * ox + c * oy]
              emitBlock(block, e, ctx, mul(mul(mo, local), [1, 0, 0, 1, -base.x, -base.y]))
            }
          }
        }
        const li = resolveLayer(e, ctx)
        const inner: Ctx = { layer: li, color: resolveColor(e, ctx, li), lw: resolveLw(e, ctx, li), dash: null, depth: ctx.depth + 1 }
        for (const a of e.attribs ?? []) emit(a, inner, m0)
        break
      }
      case 'DIMENSION': {
        const block = e.name ? blocks.get(String(e.name).toUpperCase()) : null
        if (block) {
          const ip = e.insertionPoint
          emitBlock(block, e, ctx, ip && (ip.x || ip.y) ? mul(m0, [1, 0, 0, 1, ip.x, ip.y]) : m0)
        } else skipped.DIMENSION = (skipped.DIMENSION ?? 0) + 1
        break
      }
      case 'ACAD_TABLE': {
        const block = e.blockRecordHandle ? blocksByHandle.get(String(e.blockRecordHandle).toUpperCase()) : null
        if (block) {
          const sp = e.startPoint ?? { x: 0, y: 0 }
          const d = e.directionVector
          const rot = d ? Math.atan2(d.y, d.x) : 0
          emitBlock(block, e, ctx, mul(m0, [Math.cos(rot), Math.sin(rot), -Math.sin(rot), Math.cos(rot), sp.x, sp.y]))
        } else skipped.TABLE = (skipped.TABLE ?? 0) + 1
        break
      }
      case 'HATCH': {
        const m = ocs(e, m0)
        const paths: Ent[] = e.boundaryPaths ?? []
        if (!paths.length) break
        const solid = e.solidFill === 1 || e.gradientFlag === 1 || !(e.definitionLines?.length > 0)
        if (solid) {
          let alpha = 1
          if (e.gradientFlag === 1 && e.gradientColors?.length) alpha = 0.85
          const li = resolveLayer(e, ctx)
          let color = resolveColor(e, ctx, li)
          if (e.gradientFlag === 1 && e.gradientColors?.length && typeof e.gradientColors[0].rgb === 'number') color = e.gradientColors[0].rgb & 0xffffff
          begin(styleId(1, li, color, 0, 0, null, alpha))
          hatchBoundary(m, paths)
          end()
        } else {
          // Pattern hatch: keep the boundary and the pattern lines; the renderer clips and draws them.
          const li = resolveLayer(e, ctx)
          const mark = n
          begin(-1)
          hatchBoundary(m, paths)
          if (n > mark && isFinite(x0 + y0 + x1 + y1)) {
            const sc = Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2])) || 1
            const rot = Math.atan2(m[1], m[0])
            const lines: PatternLine[] = []
            for (const dl of e.definitionLines as Ent[]) {
              const bx = m[0] * dl.base.x + m[2] * dl.base.y + m[4]
              const by = m[1] * dl.base.x + m[3] * dl.base.y + m[5]
              const ox = m[0] * dl.offset.x + m[2] * dl.offset.y
              const oy = m[1] * dl.offset.x + m[3] * dl.offset.y
              lines.push({ angle: dl.angle + rot, bx, by, ox, oy, dashes: (dl.dashLengths ?? []).map((d: number) => d * sc) })
            }
            patterns.push({ layer: li, color: resolveColor(e, ctx, li), cmds: buf.slice(mark, n), bbox: [x0, y0, x1, y1], lines })
            layers[li].count++
          }
          n = mark
        }
        break
      }
      case 'LEADER': {
        const vs: Ent[] = e.vertices ?? []
        if (vs.length < 2) break
        begin(stroke(e, ctx, m0))
        if (e.isSpline && vs.length > 2) emitSpline(m0, { fitPoints: vs }, false)
        else {
          moveTo(m0, vs[0].x, vs[0].y)
          for (let i = 1; i < vs.length; i++) lineTo(m0, vs[i].x, vs[i].y)
        }
        end()
        if (e.isArrowheadEnabled !== false) {
          const ds = dimStyles.get(String(e.styleName ?? '').toUpperCase())
          const size = (ds?.DIMASZ ?? header.DIMASZ ?? 2.5) * (ds?.DIMSCALE || header.DIMSCALE || 1)
          arrowHead(e, ctx, m0, vs[0], vs[1], size)
        }
        break
      }
      case 'MULTILEADER': {
        const scale = e.contentScale > 0 ? e.contentScale : 1
        for (const sec of e.leaderSections ?? []) {
          const last = sec.lastLeaderLinePoint
          for (const ln of sec.leaderLines ?? []) {
            const vs: Ent[] = [...(ln.vertices ?? [])]
            if (last) vs.push(last)
            if (vs.length < 2) continue
            begin(stroke(e, ctx, m0))
            moveTo(m0, vs[0].x, vs[0].y)
            for (let i = 1; i < vs.length; i++) lineTo(m0, vs[i].x, vs[i].y)
            if (last && sec.doglegVector && sec.doglegLength > 0) lineTo(m0, last.x + sec.doglegVector.x * sec.doglegLength, last.y + sec.doglegVector.y * sec.doglegLength)
            end()
            if (e.arrowheadSize > 0) arrowHead(e, ctx, m0, vs[0], vs[1], e.arrowheadSize * scale)
          }
        }
        if (e.textContent && e.textAnchor && e.textHeight > 0) {
          const d = e.textDirection
          const rot = d && (d.x || d.y) ? Math.atan2(d.y, d.x) : e.textRotation || 0
          emitMText(e, ctx, m0, String(e.textContent), e.textAnchor, e.textHeight, e.textAttachmentPoint || 1, rot, e.textWidth || 0, 1)
        }
        if (e.blockContent?.blockContentId) {
          const block = blocksByHandle.get(String(e.blockContent.blockContentId).toUpperCase())
          const p = e.blockContent.position
          if (block && p) {
            const sc = e.blockContent.scale ?? { x: 1, y: 1 }
            const r = e.blockContent.rotation || 0
            emitBlock(block, e, ctx, mul(m0, [Math.cos(r) * sc.x, Math.sin(r) * sc.x, -Math.sin(r) * sc.y, Math.cos(r) * sc.y, p.x, p.y]))
          }
        }
        break
      }
      case 'MLINE': {
        const vs: Ent[] = e.vertices ?? []
        if (vs.length < 2) break
        const lineCount = Math.max(1, e.numberOfLines | 0)
        for (let k = 0; k < lineCount; k++) {
          begin(stroke(e, ctx, m0))
          let started = false
          for (const v of vs) {
            const off = v.lines?.[k]?.segmentParams?.[0] ?? 0
            const md = v.miterDirection ?? { x: 0, y: 0 }
            const x = v.vertex.x + md.x * off
            const y = v.vertex.y + md.y * off
            if (!started) moveTo(m0, x, y)
            else lineTo(m0, x, y)
            started = true
          }
          if (e.flags & 2) close()
          end()
        }
        break
      }
      case 'XLINE':
      case 'RAY': {
        const p = e.firstPoint
        const d = e.unitDirection
        if (p && d) {
          const sid = stroke(e, ctx, m0)
          infinite.push({
            style: sid,
            x: m0[0] * p.x + m0[2] * p.y + m0[4],
            y: m0[1] * p.x + m0[3] * p.y + m0[5],
            dx: m0[0] * d.x + m0[2] * d.y,
            dy: m0[1] * d.x + m0[3] * d.y,
            ray: e.type === 'RAY',
          })
        }
        break
      }
      case 'IMAGE': {
        // Raster images are not embedded in the drawing; show their frame.
        const p = e.position
        const u = e.uPixel
        const v = e.vPixel
        const sz = e.imageSize
        if (p && u && v && sz) {
          begin(stroke(e, ctx, m0))
          moveTo(m0, p.x, p.y)
          lineTo(m0, p.x + u.x * sz.x, p.y + u.y * sz.x)
          lineTo(m0, p.x + u.x * sz.x + v.x * sz.y, p.y + u.y * sz.x + v.y * sz.y)
          lineTo(m0, p.x + v.x * sz.y, p.y + v.y * sz.y)
          close()
          end()
        }
        break
      }
      case 'VIEWPORT':
      case 'WIPEOUT':
        break
      default:
        skipped[e.type] = (skipped[e.type] ?? 0) + 1
    }
  }

  // ------------------------------------------------------------ build
  const top: Ctx = { layer: -1, color: FG, lw: LW_DEFAULT, dash: null, depth: 0 }
  const source: Ent[] = modelSpace?.entities?.length ? modelSpace.entities : (db.entities ?? []).filter((e: Ent) => !e.isInPaperSpace)
  for (const e of source) {
    try {
      emit(e, top, IDENT)
    } catch {
      // A malformed entity must not prevent the rest of the drawing from showing.
      n = curStart
      skipped.INVALID = (skipped.INVALID ?? 0) + 1
    }
  }

  // ------------------------------------------------------------ extents (ignoring far-away strays)
  const boxes: [number, number, number, number][] = []
  for (const t of texts) boxes.push([t.x, t.y, t.x, t.y])
  let ext = robustExtents(recBox, recCount, patterns, boxes)
  if (!ext) ext = [0, 0, 100, 100]
  const diag = Math.hypot(ext[2] - ext[0], ext[3] - ext[1]) || 100

  for (const inf of infinite) {
    const len = Math.hypot(inf.dx, inf.dy)
    if (!(len > 0)) continue
    const ux = inf.dx / len
    const uy = inf.dy / len
    begin(inf.style)
    const reach = diag * 3 + Math.hypot(inf.x - (ext[0] + ext[2]) / 2, inf.y - (ext[1] + ext[3]) / 2)
    need(6)
    buf[n++] = OP_M
    buf[n++] = inf.ray ? inf.x : inf.x - ux * reach
    buf[n++] = inf.ray ? inf.y : inf.y - uy * reach
    buf[n++] = OP_L
    buf[n++] = inf.x + ux * reach
    buf[n++] = inf.y + uy * reach
    // Give the record a small box so it is always considered on screen near the drawing.
    x0 = ext[0]
    y0 = ext[1]
    x1 = ext[2]
    y1 = ext[3]
    end()
  }

  // ------------------------------------------------------------ group into batches and recentre
  const ox = (ext[0] + ext[2]) / 2
  const oy = (ext[1] + ext[3]) / 2
  const cellW = (ext[2] - ext[0]) / GRID || 1
  const cellH = (ext[3] - ext[1]) / GRID || 1
  const groups = new Map<number, number[]>()
  for (let i = 0; i < recCount; i++) {
    const cx = (recBox[i * 4] + recBox[i * 4 + 2]) / 2
    const cy = (recBox[i * 4 + 1] + recBox[i * 4 + 3]) / 2
    const gx = Math.min(GRID - 1, Math.max(0, Math.floor((cx - ext[0]) / cellW)))
    const gy = Math.min(GRID - 1, Math.max(0, Math.floor((cy - ext[1]) / cellH)))
    const key = recStyle[i] * GRID * GRID + gy * GRID + gx
    let g = groups.get(key)
    if (!g) groups.set(key, (g = []))
    g.push(i)
  }
  const strokes: StrokeBatch[] = []
  const fills: FillBatch[] = []
  for (const [key, recs] of groups) {
    const st = styles[Math.floor(key / (GRID * GRID))]
    let size = 0
    for (const r of recs) size += recEnd[r] - recStart[r] + (st.kind === 1 ? 1 : 0)
    const cmds = new Float64Array(size)
    let p = 0
    let bx0 = Infinity
    let by0 = Infinity
    let bx1 = -Infinity
    let by1 = -Infinity
    for (const r of recs) {
      if (st.kind === 1) cmds[p++] = OP_N
      p = copyShifted(buf, recStart[r], recEnd[r], cmds, p, ox, oy)
      bx0 = Math.min(bx0, recBox[r * 4])
      by0 = Math.min(by0, recBox[r * 4 + 1])
      bx1 = Math.max(bx1, recBox[r * 4 + 2])
      by1 = Math.max(by1, recBox[r * 4 + 3])
    }
    const bbox: [number, number, number, number] = [bx0 - ox, by0 - oy, bx1 - ox, by1 - oy]
    if (st.kind === 0) strokes.push({ layer: st.layer, color: st.color, lw: st.lw, width: st.width, dash: st.dash, cmds, bbox })
    else fills.push({ layer: st.layer, color: st.color, alpha: st.alpha, cmds, bbox })
  }
  for (const p of patterns) {
    const shifted = new Float64Array(p.cmds.length)
    copyShifted(p.cmds, 0, p.cmds.length, shifted, 0, ox, oy)
    p.cmds = shifted
    p.bbox = [p.bbox[0] - ox, p.bbox[1] - oy, p.bbox[2] - ox, p.bbox[3] - oy]
    for (const l of p.lines) {
      l.bx -= ox
      l.by -= oy
    }
  }
  for (const t of texts) {
    t.x -= ox
    t.y -= oy
  }

  textHeights.sort((a, b) => a - b)
  const median = textHeights.length ? textHeights[textHeights.length >> 1] : 0
  const layoutCount = (db.objects?.LAYOUT ?? []).filter((l: Ent) => !/^model$/i.test(String(l.layoutName))).length

  return {
    layers: layers.map((l) => ({ name: l.name, color: l.color, on: l.on, count: l.count })),
    strokes,
    fills,
    patterns,
    texts,
    origin: [ox, oy],
    extents: [ext[0] - ox, ext[1] - oy, ext[2] - ox, ext[3] - oy],
    units: Number(header.INSUNITS) || 0,
    textHeight: median,
    layoutCount,
    truncated,
    version: String(header.ACADVER ?? ''),
    stats: { entities: entityCount, skipped },
  }
}

/** Copy path commands while subtracting the scene origin from every coordinate. */
function copyShifted(src: Float64Array, from: number, to: number, dst: Float64Array, p: number, ox: number, oy: number): number {
  let i = from
  while (i < to) {
    const op = src[i++]
    dst[p++] = op
    if (op === OP_M || op === OP_L) {
      dst[p++] = src[i++] - ox
      dst[p++] = src[i++] - oy
    } else if (op === OP_A) {
      dst[p++] = src[i++] - ox
      dst[p++] = src[i++] - oy
      dst[p++] = src[i++]
      dst[p++] = src[i++]
      dst[p++] = src[i++]
    }
  }
  return p
}

/**
 * Bounding box of the drawing. A few stray objects far from everything else are
 * common in real files and would make "fit to screen" useless, so when the full
 * box is much larger than where 98% of the geometry lives, the strays are ignored.
 */
function robustExtents(recBox: Float64Array, count: number, patterns: PatternHatch[], extra: [number, number, number, number][]): [number, number, number, number] | null {
  const total = count + patterns.length + extra.length
  if (!total) return null
  const box = (i: number): [number, number, number, number] =>
    i < count ? [recBox[i * 4], recBox[i * 4 + 1], recBox[i * 4 + 2], recBox[i * 4 + 3]] : i < count + patterns.length ? patterns[i - count].bbox : extra[i - count - patterns.length]
  let fx0 = Infinity
  let fy0 = Infinity
  let fx1 = -Infinity
  let fy1 = -Infinity
  const step = Math.max(1, Math.floor(total / 100_000))
  const xs: number[] = []
  const ys: number[] = []
  for (let i = 0; i < total; i++) {
    const b = box(i)
    if (b[0] < fx0) fx0 = b[0]
    if (b[1] < fy0) fy0 = b[1]
    if (b[2] > fx1) fx1 = b[2]
    if (b[3] > fy1) fy1 = b[3]
    if (i % step === 0) {
      xs.push((b[0] + b[2]) / 2)
      ys.push((b[1] + b[3]) / 2)
    }
  }
  if (!isFinite(fx0 + fy0 + fx1 + fy1)) return null
  if (xs.length < 20) return [fx0, fy0, fx1, fy1]
  xs.sort((a, b) => a - b)
  ys.sort((a, b) => a - b)
  const q = (arr: number[], f: number) => arr[Math.min(arr.length - 1, Math.max(0, Math.round((arr.length - 1) * f)))]
  const px0 = q(xs, 0.01)
  const px1 = q(xs, 0.99)
  const py0 = q(ys, 0.01)
  const py1 = q(ys, 0.99)
  const coreW = px1 - px0
  const coreH = py1 - py0
  const core = Math.max(coreW, coreH)
  if (!(core > 0) || Math.max(fx1 - fx0, fy1 - fy0) < core * 12) return [fx0, fy0, fx1, fy1]
  // Keep everything whose centre lies within a generous margin around the core.
  const mx = core * 1.5
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (let i = 0; i < total; i++) {
    const b = box(i)
    const cx = (b[0] + b[2]) / 2
    const cy = (b[1] + b[3]) / 2
    if (cx < px0 - mx || cx > px1 + mx || cy < py0 - mx || cy > py1 + mx) continue
    if (b[2] - b[0] > core * 6 || b[3] - b[1] > core * 6) continue
    if (b[0] < x0) x0 = b[0]
    if (b[1] < y0) y0 = b[1]
    if (b[2] > x1) x1 = b[2]
    if (b[3] > y1) y1 = b[3]
  }
  return isFinite(x0 + y0 + x1 + y1) ? [x0, y0, x1, y1] : [fx0, fy0, fx1, fy1]
}
