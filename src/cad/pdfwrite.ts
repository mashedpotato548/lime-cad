// Vector PDF export. The display list is replayed as PDF path operators, so the
// result stays sharp at any zoom and prints at true line quality.

import { aciToColor } from './aci'
import { markupPrims, type Markup, type Prim } from './markup'
import { patternSegments, patternSpacing } from './render'
import { FG, OP_A, OP_L, OP_M, OP_N, OP_Z, type Scene } from './types'

export interface PdfOptions {
  /** Paper size in millimetres (portrait); orientation is chosen to suit the drawing. */
  paper: [number, number]
  mono: boolean
  /** Area to plot, in the scene's local coordinates. */
  region: [number, number, number, number]
  title: string
}

export const PAPER_SIZES: Record<string, [number, number]> = {
  A4: [210, 297],
  A3: [297, 420],
  A2: [420, 594],
  A1: [594, 841],
  A0: [841, 1189],
}

const MM = 72 / 25.4
const CAP = 0.718

// Helvetica advance widths (1/1000 em) for ASCII 32..126.
const W_ASCII = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778,
  722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
]
// Characters outside Latin-1 that WinAnsi can still represent.
const WIN_EXTRA: Record<number, number> = {
  0x20ac: 0x80, 0x201a: 0x82, 0x0192: 0x83, 0x201e: 0x84, 0x2026: 0x85, 0x2020: 0x86, 0x2021: 0x87, 0x02c6: 0x88, 0x2030: 0x89, 0x0160: 0x8a, 0x2039: 0x8b, 0x0152: 0x8c, 0x017d: 0x8e,
  0x2018: 0x91, 0x2019: 0x92, 0x201c: 0x93, 0x201d: 0x94, 0x2022: 0x95, 0x2013: 0x96, 0x2014: 0x97, 0x02dc: 0x98, 0x2122: 0x99, 0x0161: 0x9a, 0x203a: 0x9b, 0x0153: 0x9c, 0x017e: 0x9e, 0x0178: 0x9f,
  0x2205: 0xd8, 0x2300: 0xd8,
}

function winAnsi(text: string): number[] {
  const out: number[] = []
  for (const ch of text) {
    const cp = ch.codePointAt(0)!
    if (cp >= 32 && cp <= 126) out.push(cp)
    else if (cp >= 0xa0 && cp <= 0xff) out.push(cp)
    else if (WIN_EXTRA[cp]) out.push(WIN_EXTRA[cp])
    else if (cp === 9) out.push(32)
    else out.push(63)
  }
  return out
}

function charWidth(code: number): number {
  if (code >= 32 && code <= 126) return W_ASCII[code - 32]
  if (code >= 0xc0 && code <= 0xc5) return 667
  if (code === 0xc7) return 722
  if (code >= 0xc8 && code <= 0xcb) return 667
  if (code >= 0xcc && code <= 0xcf) return 278
  if (code === 0xd1) return 722
  if ((code >= 0xd2 && code <= 0xd6) || code === 0xd8) return 778
  if (code >= 0xd9 && code <= 0xdc) return 722
  if (code >= 0xe0 && code <= 0xe5) return 556
  if (code === 0xe7) return 500
  if (code >= 0xe8 && code <= 0xeb) return 556
  if (code >= 0xec && code <= 0xef) return 278
  if (code >= 0xf1 && code <= 0xf6) return 556
  if (code === 0xf8) return 611
  if (code >= 0xf9 && code <= 0xfc) return 556
  if (code === 0xb0) return 400
  if (code === 0xb1 || code === 0xd7 || code === 0xf7) return 584
  if (code === 0xb2 || code === 0xb3 || code === 0xb9) return 333
  if (code === 0xa0) return 278
  return 556
}

function pdfString(codes: number[]): string {
  let s = '('
  for (const c of codes) {
    if (c === 40 || c === 41 || c === 92) s += '\\' + String.fromCharCode(c)
    else if (c < 127) s += String.fromCharCode(c)
    else s += '\\' + c.toString(8).padStart(3, '0')
  }
  return s + ')'
}

const f2 = (v: number) => {
  const s = v.toFixed(2)
  return s.endsWith('.00') ? s.slice(0, -3) : s
}

/** Colours meant for a dark screen are darkened when they would vanish on white paper. */
export function inkColor(color: number): [number, number, number] {
  if (color === FG) return [0, 0, 0]
  let r = (color >> 16) & 255
  let g = (color >> 8) & 255
  let b = color & 255
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255
  if (lum > 0.62) {
    const k = 0.62 / lum
    r = Math.round(r * k)
    g = Math.round(g * k)
    b = Math.round(b * k)
  }
  return [r / 255, g / 255, b / 255]
}

export async function exportPdf(scene: Scene, markups: Markup[], opts: PdfOptions): Promise<Blob> {
  const [rx0, ry0, rx1, ry1] = opts.region
  const rw = Math.max(rx1 - rx0, 1e-9)
  const rh = Math.max(ry1 - ry0, 1e-9)
  const landscape = rw >= rh
  const pw = (landscape ? opts.paper[1] : opts.paper[0]) * MM
  const ph = (landscape ? opts.paper[0] : opts.paper[1]) * MM
  const margin = 10 * MM
  const k = Math.min((pw - 2 * margin) / rw, (ph - 2 * margin) / rh)
  const offX = (pw - rw * k) / 2 - rx0 * k
  const offY = (ph - rh * k) / 2 - ry0 * k
  const X = (x: number) => f2(x * k + offX)
  const Y = (y: number) => f2(y * k + offY)
  // Thinner pens on small sheets, like a reduced plot.
  const lwScale = Math.min(1, Math.max(0.35, Math.max(opts.paper[0], opts.paper[1]) / 841))

  const chunks: string[] = []
  let cur: string[] = []
  let curLen = 0
  const w = (s: string) => {
    cur.push(s)
    curLen += s.length + 1
    if (curLen > 200_000) {
      chunks.push(cur.join('\n') + '\n')
      cur = []
      curLen = 0
    }
  }
  const alphas = new Map<number, string>()
  const gs = (alpha: number): string => {
    const key = Math.round(alpha * 100)
    let name = alphas.get(key)
    if (!name) alphas.set(key, (name = `GS${alphas.size}`))
    return name
  }
  const rgb = (color: number): string => {
    if (opts.mono) return '0 0 0'
    const [r, g, b] = inkColor(color)
    return `${f2(r)} ${f2(g)} ${f2(b)}`
  }

  const arcBezier = (cx: number, cy: number, r: number, a0: number, a1: number) => {
    const sweep = a1 - a0
    const n = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-9))
    const d = sweep / n
    const t = (4 / 3) * Math.tan(d / 4)
    for (let i = 0; i < n; i++) {
      const a = a0 + d * i
      const b = a + d
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      const cb = Math.cos(b)
      const sb = Math.sin(b)
      w(`${X(cx + r * (ca - t * sa))} ${Y(cy + r * (sa + t * ca))} ${X(cx + r * (cb + t * sb))} ${Y(cy + r * (sb - t * cb))} ${X(cx + r * cb)} ${Y(cy + r * sb)} c`)
    }
  }
  /** Emit path construction operators for a command range. `paint` is inserted every few thousand segments to keep paths small. */
  const path = (cmds: Float64Array, from: number, to: number, paint: string | null) => {
    let i = from
    let segs = 0
    while (i < to) {
      const op = cmds[i++]
      if (op === OP_M) {
        if (paint && segs > 3000) {
          w(paint)
          segs = 0
        }
        w(`${X(cmds[i++])} ${Y(cmds[i++])} m`)
      } else if (op === OP_L) {
        w(`${X(cmds[i++])} ${Y(cmds[i++])} l`)
        segs++
      } else if (op === OP_A) {
        arcBezier(cmds[i++], cmds[i++], cmds[i++], cmds[i++], cmds[i++])
        segs += 4
      } else if (op === OP_Z) w('h')
    }
  }
  const hit = (b: [number, number, number, number]) => b[0] <= rx1 && b[2] >= rx0 && b[1] <= ry1 && b[3] >= ry0

  const text = (x: number, y: number, h: number, rot: number, wf: number, ha: number, va: number, str: string, fit: number | undefined, color: string) => {
    const size = (h * k) / CAP
    if (size < 0.4 || !str) return
    const codes = winAnsi(str)
    let width = 0
    for (const c of codes) width += charWidth(c)
    width = (width / 1000) * size
    let sx = wf
    if (fit && width > 0) sx = (fit * k) / width
    const c = Math.cos(rot)
    const s = Math.sin(rot)
    const along = ha === 1 ? (-width * sx) / 2 : ha === 2 ? -width * sx : 0
    const up = va === 3 ? -CAP * size : va === 2 ? (-CAP * size) / 2 : va === 1 ? 0.2 * size : 0
    const px = x * k + offX + c * along - s * up
    const py = y * k + offY + s * along + c * up
    w(`BT ${color} rg /F1 ${f2(size)} Tf ${(c * sx).toFixed(4)} ${(s * sx).toFixed(4)} ${(-s).toFixed(4)} ${c.toFixed(4)} ${f2(px)} ${f2(py)} Tm ${pdfString(codes)} Tj ET`)
  }

  // ---------------------------------------------------------------- content
  w('q')
  w(`${f2(margin / 2)} ${f2(margin / 2)} ${f2(pw - margin)} ${f2(ph - margin)} re W n`)
  w('1 J 1 j')
  const layers = scene.layers

  for (const b of scene.fills) {
    if (!layers[b.layer].on || !hit(b.bbox)) continue
    w(`/${gs(b.alpha)} gs ${rgb(b.color)} rg`)
    // Each fill item is painted on its own so overlapping items do not cancel out.
    let start = -1
    let i = 0
    const c = b.cmds
    while (i <= c.length) {
      const op = i < c.length ? c[i] : OP_N
      if (op === OP_N) {
        if (start >= 0 && i > start) {
          path(c, start, i, null)
          w('f*')
        }
        start = i + 1
        i++
      } else i += op === OP_M || op === OP_L ? 3 : op === OP_A ? 6 : 1
    }
  }
  w(`/${gs(1)} gs`)

  for (const hp of scene.patterns) {
    if (!layers[hp.layer].on || !hit(hp.bbox)) continue
    const region: [number, number, number, number] = [Math.max(hp.bbox[0], rx0), Math.max(hp.bbox[1], ry0), Math.min(hp.bbox[2], rx1), Math.min(hp.bbox[3], ry1)]
    const dense = patternSpacing(hp) * k < 0.9
    if (dense || !patternSegments(hp, region, 6000, null)) {
      w(`/${gs(0.28)} gs ${rgb(hp.color)} rg`)
      path(hp.cmds, 0, hp.cmds.length, null)
      w(`f* /${gs(1)} gs`)
      continue
    }
    w('q')
    path(hp.cmds, 0, hp.cmds.length, null)
    w(`W* n ${rgb(hp.color)} RG ${f2(0.13 * MM * lwScale)} w 0 J`)
    patternSegments(hp, region, 6000, (x1, y1, x2, y2, dashes, phase) => {
      const period = dashes ? dashes.reduce((a, v) => a + v, 0) : 0
      if (dashes && period * k >= 1.2) w(`[${dashes.map((d) => f2(Math.max(d * k, 0.01))).join(' ')}] ${f2((((phase % period) + period) % period) * k)} d`)
      else w('[] 0 d')
      w(`${X(x1)} ${Y(y1)} m ${X(x2)} ${Y(y2)} l S`)
    })
    w('Q')
  }

  for (const b of scene.strokes) {
    if (!layers[b.layer].on || !hit(b.bbox)) continue
    const wide = b.width > 0 && b.width * k > 0.3
    const lw = wide ? b.width * k : Math.max(0.1, (b.lw / 100) * MM * lwScale)
    let dash = '[] 0 d'
    if (b.dash) {
      const period = b.dash.reduce((a, v) => a + v, 0)
      if (period * k >= 1.5) dash = `[${b.dash.map((d) => f2(Math.max(d * k, 0.01))).join(' ')}] 0 d`
    }
    w(`${rgb(b.color)} RG ${f2(lw)} w ${dash} ${wide ? '0 J 0 j' : '1 J 1 j'}`)
    path(b.cmds, 0, b.cmds.length, 'S')
    w('S')
  }
  w('[] 0 d 1 J 1 j')

  for (const t of scene.texts) {
    if (!layers[t.layer].on) continue
    const reach = t.h * (t.text.length + 2)
    if (t.x < rx0 - reach || t.x > rx1 + reach || t.y < ry0 - reach || t.y > ry1 + reach) continue
    text(t.x, t.y, t.h, t.rot, t.wf, t.ha, t.va, t.text, t.fit, rgb(t.color))
  }

  // ---------------------------------------------------------------- markups
  const [ox, oy] = scene.origin
  for (const m of markups) {
    // Additions keep their colour even on a black-and-white print, so a red
    // remark still stands out from the plan.
    const ink = inkColor(aciToColor(m.color))
    const col = `${f2(ink[0])} ${f2(ink[1])} ${f2(ink[2])}`
    w(`${col} RG ${col} rg ${f2(Math.max(0.35, 0.3 * MM * lwScale))} w`)
    for (const q of markupPrims(m) as Prim[]) {
      if (q.t === 'poly') {
        const n = q.pts.length / 2
        if (n < 2) continue
        w(`${X(q.pts[0] - ox)} ${Y(q.pts[1] - oy)} m`)
        const count = q.closed ? n : n - 1
        for (let i = 0; i < count; i++) {
          const j = (i + 1) % n
          const ax = q.pts[i * 2] - ox
          const ay = q.pts[i * 2 + 1] - oy
          const bx = q.pts[j * 2] - ox
          const by = q.pts[j * 2 + 1] - oy
          if (q.bulge) {
            const bl = q.bulge
            const dx = bx - ax
            const dy = by - ay
            const kk = (1 - bl * bl) / (4 * bl)
            const cx = (ax + bx) / 2 - dy * kk
            const cy = (ay + by) / 2 + dx * kk
            const r = (Math.hypot(dx, dy) * (1 + bl * bl)) / (4 * Math.abs(bl))
            const a0 = Math.atan2(ay - cy, ax - cx)
            arcBezier(cx, cy, r, a0, a0 + 4 * Math.atan(bl))
          } else w(`${X(bx)} ${Y(by)} l`)
        }
        w(q.closed ? 'h S' : 'S')
      } else if (q.t === 'circle') {
        w(`${X(q.cx - ox + q.r)} ${Y(q.cy - oy)} m`)
        arcBezier(q.cx - ox, q.cy - oy, q.r, 0, Math.PI * 2)
        w('h S')
      } else if (q.t === 'arc') {
        w(`${X(q.cx - ox + q.r * Math.cos(q.a0))} ${Y(q.cy - oy + q.r * Math.sin(q.a0))} m`)
        arcBezier(q.cx - ox, q.cy - oy, q.r, q.a0, q.a1)
        w('S')
      } else if (q.t === 'solid') {
        w(`${X(q.pts[0] - ox)} ${Y(q.pts[1] - oy)} m ${X(q.pts[2] - ox)} ${Y(q.pts[3] - oy)} l ${X(q.pts[4] - ox)} ${Y(q.pts[5] - oy)} l h f`)
      } else if (q.t === 'text') text(q.x - ox, q.y - oy, q.h, q.rot, 1, q.ha, q.va, q.text, undefined, col)
    }
  }
  w('Q')
  chunks.push(cur.join('\n') + '\n')

  // ---------------------------------------------------------------- file structure
  const stream = new Blob(chunks).stream().pipeThrough(new CompressionStream('deflate'))
  const content = new Uint8Array(await new Response(stream).arrayBuffer())
  const enc = new TextEncoder()
  const parts: (Uint8Array | string)[] = []
  const offsets: number[] = []
  let pos = 0
  const add = (p: Uint8Array | string) => {
    parts.push(p)
    pos += typeof p === 'string' ? enc.encode(p).length : p.length
  }
  const obj = (id: number, body: string) => {
    offsets[id] = pos
    add(`${id} 0 obj\n${body}\nendobj\n`)
  }
  const extG = [...alphas.entries()].map(([key, name]) => `/${name} << /ca ${(key / 100).toFixed(2)} /CA ${(key / 100).toFixed(2)} >>`).join(' ')
  const title = pdfString(winAnsi(opts.title))
  add('%PDF-1.4\n')
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>')
  obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f2(pw)} ${f2(ph)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /ExtGState << ${extG} >> >> >>`)
  offsets[4] = pos
  add(`4 0 obj\n<< /Length ${content.length} /Filter /FlateDecode >>\nstream\n`)
  add(content)
  add('\nendstream\nendobj\n')
  obj(5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
  obj(6, `<< /Title ${title} /Producer (LimeCAD) /Creator (LimeCAD) >>`)
  const xref = pos
  let table = `xref\n0 7\n0000000000 65535 f \n`
  for (let i = 1; i <= 6; i++) table += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  add(table)
  add(`trailer\n<< /Size 7 /Root 1 0 R /Info 6 0 R >>\nstartxref\n${xref}\n%%EOF\n`)
  return new Blob(parts as BlobPart[], { type: 'application/pdf' })
}
