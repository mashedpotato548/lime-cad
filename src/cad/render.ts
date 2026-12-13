// Replays a Scene onto a 2D canvas. Paths are compiled once into Path2D objects
// and reused for every frame; batches outside the viewport are skipped.

import { cssColor } from './aci'
import { OP_A, OP_L, OP_M, OP_N, OP_Z, type FillBatch, type PatternHatch, type Scene, type StrokeBatch, type TextItem } from './types'

/** Maps local drawing coordinates to CSS pixels: sx = x * scale + tx, sy = ty - y * scale. */
export interface ViewState {
  scale: number
  tx: number
  ty: number
}

export const FONT = '100px "Helvetica Neue", Helvetica, Arial, sans-serif'
/** Cap height of the font above, in the same 100px units. */
export const CAP = 71.6

export function buildPath(cmds: Float64Array, from = 0, to = cmds.length): Path2D {
  const p = new Path2D()
  let i = from
  while (i < to) {
    const op = cmds[i++]
    if (op === OP_M) p.moveTo(cmds[i++], cmds[i++])
    else if (op === OP_L) p.lineTo(cmds[i++], cmds[i++])
    else if (op === OP_A) {
      const cx = cmds[i++]
      const cy = cmds[i++]
      const r = cmds[i++]
      const a0 = cmds[i++]
      const a1 = cmds[i++]
      p.arc(cx, cy, r, a0, a1, a1 < a0)
    } else if (op === OP_Z) p.closePath()
  }
  return p
}

/** One Path2D per fill item (items are separated by OP_N). */
function buildFillPaths(cmds: Float64Array): Path2D[] {
  const out: Path2D[] = []
  let start = -1
  let i = 0
  while (i < cmds.length) {
    const op = cmds[i]
    if (op === OP_N) {
      if (start >= 0) out.push(buildPath(cmds, start, i))
      start = i + 1
      i++
    } else i += op === OP_M || op === OP_L ? 3 : op === OP_A ? 6 : 1
  }
  if (start >= 0) out.push(buildPath(cmds, start, cmds.length))
  return out
}

export interface PatternSegmentSink {
  (x1: number, y1: number, x2: number, y2: number, dashes: number[] | null, phase: number): void
}

/**
 * Generate the parallel line segments of a hatch pattern covering `region`
 * (x0, y0, x1, y1). Returns false when the pattern is too dense to be worth
 * drawing line by line, in which case the caller shades the area instead.
 */
export function patternSegments(h: PatternHatch, region: [number, number, number, number], maxLines: number, sink: PatternSegmentSink | null): boolean {
  const [rx0, ry0, rx1, ry1] = region
  const corners = [rx0, ry0, rx1, ry0, rx1, ry1, rx0, ry1]
  let total = 0
  const plan: { dx: number; dy: number; k0: number; k1: number; t0: number; t1: number; l: PatternHatch['lines'][number]; dashes: number[] | null; along: number }[] = []
  for (const l of h.lines) {
    const dx = Math.cos(l.angle)
    const dy = Math.sin(l.angle)
    const step = -l.ox * dy + l.oy * dx // spacing between consecutive lines along the normal
    if (!(Math.abs(step) > 1e-12)) continue
    let kMin = Infinity
    let kMax = -Infinity
    let tMin = Infinity
    let tMax = -Infinity
    for (let c = 0; c < 8; c += 2) {
      const px = corners[c] - l.bx
      const py = corners[c + 1] - l.by
      const k = (-px * dy + py * dx) / step
      const t = px * dx + py * dy
      if (k < kMin) kMin = k
      if (k > kMax) kMax = k
      if (t < tMin) tMin = t
      if (t > tMax) tMax = t
    }
    const k0 = Math.ceil(kMin)
    const k1 = Math.floor(kMax)
    if (k1 < k0) continue
    total += k1 - k0 + 1
    if (total > maxLines) return false
    let dashes: number[] | null = null
    if (l.dashes.length >= 2) {
      const period = l.dashes.reduce((s, v) => s + Math.abs(v), 0)
      if (period > 0) {
        dashes = []
        for (const v of l.dashes) {
          const isDash = v >= 0
          if ((dashes.length % 2 === 0) !== isDash) dashes.push(0)
          dashes.push(v === 0 ? period * 0.03 : Math.abs(v))
        }
        if (dashes.length % 2) dashes.push(0)
      }
    }
    plan.push({ dx, dy, k0, k1, t0: tMin, t1: tMax, l, dashes, along: l.ox * dx + l.oy * dy })
  }
  if (!sink) return true
  for (const p of plan) {
    for (let k = p.k0; k <= p.k1; k++) {
      const ox = p.l.bx + p.l.ox * k
      const oy = p.l.by + p.l.oy * k
      // Parameter along the line is measured from this line's own origin, so dashes stay staggered correctly.
      const shift = p.along * k
      const a = p.t0 - shift
      const b = p.t1 - shift
      sink(ox + p.dx * a, oy + p.dy * a, ox + p.dx * b, oy + p.dy * b, p.dashes, a)
    }
  }
  return true
}

/** Smallest distance between neighbouring pattern lines, in world units. */
export function patternSpacing(h: PatternHatch): number {
  let min = Infinity
  for (const l of h.lines) {
    const s = Math.abs(-l.ox * Math.sin(l.angle) + l.oy * Math.cos(l.angle))
    if (s > 1e-12 && s < min) min = s
  }
  return min
}

export class SceneRenderer {
  private strokePaths = new WeakMap<StrokeBatch, Path2D>()
  private fillPaths = new WeakMap<FillBatch, Path2D[]>()
  private patternPaths = new WeakMap<PatternHatch, Path2D>()
  private fitWidths = new WeakMap<TextItem, number>()

  constructor(public scene: Scene) {}

  /**
   * Draw the scene. `w` and `h` are the viewport size in CSS pixels; `dpr` is
   * the backing-store scale. `paper` selects black-on-white.
   */
  draw(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, view: ViewState, w: number, h: number, dpr: number, paper: boolean, background: string | null) {
    const { scene } = this
    const fg = paper ? '#000000' : '#ffffff'
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.globalAlpha = 1
    if (background) {
      ctx.fillStyle = background
      ctx.fillRect(0, 0, w, h)
    } else ctx.clearRect(0, 0, w, h)

    const s = view.scale
    const vx0 = -view.tx / s
    const vx1 = (w - view.tx) / s
    const vy0 = (view.ty - h) / s
    const vy1 = view.ty / s
    const visible = (b: [number, number, number, number]) => b[0] <= vx1 && b[2] >= vx0 && b[1] <= vy1 && b[3] >= vy0
    const layers = scene.layers
    const px = 1 / s

    ctx.setTransform(dpr * s, 0, 0, -dpr * s, dpr * view.tx, dpr * view.ty)

    // --- solid fills first so linework stays readable on top
    for (const b of scene.fills) {
      if (!layers[b.layer].on || !visible(b.bbox)) continue
      let paths = this.fillPaths.get(b)
      if (!paths) this.fillPaths.set(b, (paths = buildFillPaths(b.cmds)))
      ctx.fillStyle = cssColor(b.color, fg)
      ctx.globalAlpha = b.alpha
      for (const p of paths) ctx.fill(p, 'evenodd')
    }
    ctx.globalAlpha = 1

    // --- pattern hatches
    ctx.lineWidth = 0.6 * px
    ctx.lineCap = 'butt'
    for (const hp of scene.patterns) {
      if (!layers[hp.layer].on || !visible(hp.bbox)) continue
      let path = this.patternPaths.get(hp)
      if (!path) this.patternPaths.set(hp, (path = buildPath(hp.cmds)))
      const color = cssColor(hp.color, fg)
      const region: [number, number, number, number] = [Math.max(hp.bbox[0], vx0), Math.max(hp.bbox[1], vy0), Math.min(hp.bbox[2], vx1), Math.min(hp.bbox[3], vy1)]
      const dense = patternSpacing(hp) * s < 3.5
      if (dense || !patternSegments(hp, region, 2500, null)) {
        ctx.fillStyle = color
        ctx.globalAlpha = 0.28
        ctx.fill(path, 'evenodd')
        ctx.globalAlpha = 1
        continue
      }
      ctx.save()
      ctx.clip(path, 'evenodd')
      ctx.strokeStyle = color
      let solid: Path2D | null = null
      patternSegments(hp, region, 2500, (x1, y1, x2, y2, dashes, phase) => {
        const period = dashes ? dashes.reduce((a, v) => a + v, 0) : 0
        if (!dashes || period * s < 4) {
          if (!solid) solid = new Path2D()
          solid.moveTo(x1, y1)
          solid.lineTo(x2, y2)
        } else {
          ctx.setLineDash(dashes)
          ctx.lineDashOffset = ((phase % period) + period) % period
          ctx.beginPath()
          ctx.moveTo(x1, y1)
          ctx.lineTo(x2, y2)
          ctx.stroke()
        }
      })
      ctx.setLineDash([])
      if (solid) ctx.stroke(solid)
      ctx.restore()
    }

    // --- linework
    for (const b of scene.strokes) {
      if (!layers[b.layer].on || !visible(b.bbox)) continue
      let path = this.strokePaths.get(b)
      if (!path) this.strokePaths.set(b, (path = buildPath(b.cmds)))
      ctx.strokeStyle = cssColor(b.color, fg)
      if (b.width > 0 && b.width * s > 1) {
        ctx.lineWidth = b.width
        ctx.lineCap = 'butt'
        ctx.lineJoin = 'miter'
      } else {
        ctx.lineWidth = 0.8 * px
        ctx.lineCap = 'round'
        ctx.lineJoin = 'round'
      }
      if (b.dash) {
        let period = 0
        for (const d of b.dash) period += d
        if (period * s >= 5) ctx.setLineDash(b.dash)
        else ctx.setLineDash([])
      } else ctx.setLineDash([])
      ctx.stroke(path)
    }
    ctx.setLineDash([])

    // --- text
    ctx.font = FONT
    ctx.textBaseline = 'alphabetic'
    let lastColor = ''
    for (const t of scene.texts) {
      if (!layers[t.layer].on) continue
      const hpx = t.h * s
      if (hpx < 2.8) continue
      const sx = t.x * s + view.tx
      const sy = view.ty - t.y * s
      const reach = hpx * (t.text.length + 2)
      if (sx < -reach || sx > w + reach || sy < -reach || sy > h + reach) continue
      const color = cssColor(t.color, fg)
      if (color !== lastColor) ctx.fillStyle = lastColor = color
      this.drawText(ctx, t, sx, sy, hpx, dpr, t.fit ? t.fit * s : 0)
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  }

  private drawText(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, t: TextItem, sx: number, sy: number, hpx: number, dpr: number, fitPx: number) {
    const k = hpx / CAP
    let kx = k * t.wf
    if (fitPx > 0) {
      let wNat = this.fitWidths.get(t)
      if (wNat === undefined) this.fitWidths.set(t, (wNat = ctx.measureText(t.text).width))
      if (wNat > 0) kx = fitPx / wNat
    }
    const c = Math.cos(t.rot)
    const sn = Math.sin(t.rot)
    ctx.setTransform(dpr * kx * c, -dpr * kx * sn, dpr * k * sn, dpr * k * c, dpr * sx, dpr * sy)
    ctx.textAlign = t.ha === 1 ? 'center' : t.ha === 2 ? 'right' : 'left'
    const dy = t.va === 3 ? CAP : t.va === 2 ? CAP / 2 : t.va === 1 ? -20 : 0
    ctx.fillText(t.text, 0, dy)
  }
}
