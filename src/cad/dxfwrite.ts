// DXF export. The original drawing is kept byte for byte (as DXF text produced
// by LibreDWG, or the user's own DXF) and the markups are appended to its
// ENTITIES section as plain LINE / LWPOLYLINE / CIRCLE / ARC / TEXT / SOLID
// entities on a dedicated layer. Working on bytes avoids re-encoding the file.

import { markupPrims, type Markup, type Prim } from './markup'

export const MARKUP_LAYER = 'LimeCAD'

interface Pair {
  code: number
  value: string
  /** Byte offset of the start of the group-code line. */
  at: number
  /** Byte offsets of the value line (without the line ending). */
  vStart: number
  vEnd: number
}

function ascii(bytes: Uint8Array, from: number, to: number): string {
  let s = ''
  for (let i = from; i < to; i++) s += String.fromCharCode(bytes[i])
  return s
}

/** Iterate group code / value pairs of an ASCII DXF without decoding the whole file. */
function* pairs(bytes: Uint8Array, start = 0): Generator<Pair> {
  const n = bytes.length
  let i = start
  const lineEnd = (p: number) => {
    while (p < n && bytes[p] !== 10) p++
    return p
  }
  while (i < n) {
    const at = i
    const e1 = lineEnd(i)
    const code = parseInt(ascii(bytes, i, Math.min(e1, i + 12)), 10)
    i = e1 + 1
    if (i > n) break
    const e2 = lineEnd(i)
    const vEnd = e2 > i && bytes[e2 - 1] === 13 ? e2 - 1 : e2
    if (!isNaN(code)) {
      // Long values (embedded binary data) are never needed; skip decoding them.
      const value = vEnd - i <= 256 ? ascii(bytes, i, vEnd).trim() : ''
      yield { code, value, at, vStart: i, vEnd }
    }
    i = e2 + 1
  }
}

function num(v: number): string {
  if (!isFinite(v)) return '0.0'
  let s = v.toFixed(8)
  if (s.includes('.')) s = s.replace(/0+$/, '').replace(/\.$/, '.0')
  return s === '-0.0' ? '0.0' : s
}

function dxfText(s: string): string {
  let out = ''
  for (const ch of s) {
    const cp = ch.codePointAt(0)!
    if (cp >= 32 && cp < 127) out += ch
    else if (cp > 0xffff || cp < 32) out += ' '
    else out += '\\U+' + cp.toString(16).toUpperCase().padStart(4, '0')
  }
  return out
}

export function buildDxf(original: Uint8Array, markups: Markup[]): Blob {
  if (ascii(original, 0, 18) === 'AutoCAD Binary DXF') throw new Error('Binary DXF files cannot be saved with markups. Export a PDF instead.')
  const eol = original.indexOf(13) >= 0 && original.indexOf(13) < 200 ? '\r\n' : '\n'

  // ---------------------------------------------------------------- scan the file
  let version = ''
  let handSeed: Pair | null = null
  let maxHandle = 0n
  let section = ''
  let table = ''
  let entitiesEnd = -1
  let layerTableEnd = -1
  let layerExists = false
  let modelSpaceHandle = ''
  let last0: Pair | null = null
  let prev: Pair | null = null
  let record: Pair[] | null = null
  let layer0: Pair[] | null = null
  let recordType = ''
  const finishRecord = () => {
    if (!record) return
    const name = record.find((p) => p.code === 2)?.value ?? ''
    if (recordType === 'LAYER') {
      if (name === '0') layer0 = record
      if (name.toUpperCase() === MARKUP_LAYER.toUpperCase()) layerExists = true
    } else if (recordType === 'BLOCK_RECORD' && /^\*MODEL_SPACE$/i.test(name)) {
      modelSpaceHandle = record.find((p) => p.code === 5)?.value ?? ''
    }
    record = null
  }
  for (const p of pairs(original)) {
    if (p.code === 0) {
      finishRecord()
      last0 = p
      if (p.value === 'ENDSEC') {
        if (section === 'ENTITIES') entitiesEnd = p.at
        section = ''
      } else if (p.value === 'ENDTAB') {
        if (table === 'LAYER') layerTableEnd = p.at
        table = ''
      } else if (section === 'TABLES' && (p.value === 'LAYER' || p.value === 'BLOCK_RECORD') && table === p.value) {
        record = [p]
        recordType = p.value
      }
    } else if (p.code === 2 && last0 && prev === last0) {
      if (last0.value === 'SECTION') section = p.value
      else if (last0.value === 'TABLE') table = p.value
    }
    if (record && p.code !== 0) record.push(p)
    if (section === 'HEADER' && prev && prev.code === 9) {
      if (prev.value === '$ACADVER') version = p.value
      else if (prev.value === '$HANDSEED') handSeed = p
    }
    if ((p.code === 5 || p.code === 105) && section !== 'HEADER' && /^[0-9A-Fa-f]{1,16}$/.test(p.value)) {
      const h = BigInt('0x' + p.value)
      if (h > maxHandle) maxHandle = h
    }
    prev = p
  }
  if (entitiesEnd < 0) throw new Error('This DXF has no ENTITIES section to add markups to.')

  const modern = version >= 'AC1012' // R13 and later use handles and subclass markers
  const seed = handSeed as Pair | null
  if (seed && /^[0-9A-Fa-f]+$/.test(seed.value)) {
    const h = BigInt('0x' + seed.value)
    if (h > maxHandle) maxHandle = h - 1n
  }
  let next = maxHandle + 1n
  const handle = () => (next++).toString(16).toUpperCase()

  // ---------------------------------------------------------------- new layer
  let layerText = ''
  const l0 = layer0 as Pair[] | null
  const addLayer = !layerExists && layerTableEnd >= 0 && (!modern || l0)
  const layerName = addLayer || layerExists ? MARKUP_LAYER : '0'
  if (addLayer) {
    const lines: string[] = []
    if (modern && l0) {
      // Clone layer "0" so every handle and marker AutoCAD expects is present.
      let skip = false
      for (const p of l0) {
        if (p.code === 102) {
          skip = p.value.startsWith('{')
          continue
        }
        if (skip || p.code >= 1000 || p.code === 348) continue
        let v = p.code === 0 ? 'LAYER' : ascii(original, p.vStart, p.vEnd)
        if (p.code === 5) v = handle()
        else if (p.code === 2) v = MARKUP_LAYER
        else if (p.code === 62) v = '     1'
        else if (p.code === 70) v = '     0'
        else if (p.code === 420) continue
        lines.push(String(p.code).padStart(3, ' '), v)
      }
    } else lines.push('  0', 'LAYER', '  2', MARKUP_LAYER, ' 70', '     0', ' 62', '     1', '  6', 'CONTINUOUS')
    layerText = lines.join(eol) + eol
  }

  // ---------------------------------------------------------------- entities
  const out: string[] = []
  const g = (code: number, value: string | number) => out.push(String(code).padStart(3, ' '), typeof value === 'number' ? num(value) : value)
  const head = (type: string, color: number, sub: string) => {
    g(0, type)
    if (modern) {
      g(5, handle())
      if (modelSpaceHandle) g(330, modelSpaceHandle)
      g(100, 'AcDbEntity')
    }
    g(8, layerName)
    g(62, String(color).padStart(6, ' '))
    if (modern) g(100, sub)
  }
  const deg = (r: number) => (((r * 180) / Math.PI) % 360 + 360) % 360

  for (const m of markups) {
    for (const q of markupPrims(m) as Prim[]) {
      if (q.t === 'poly') {
        const n = q.pts.length / 2
        if (n < 2) continue
        if (n === 2 && !q.bulge) {
          head('LINE', m.color, 'AcDbLine')
          g(10, q.pts[0]); g(20, q.pts[1]); g(30, 0)
          g(11, q.pts[2]); g(21, q.pts[3]); g(31, 0)
        } else if (modern) {
          head('LWPOLYLINE', m.color, 'AcDbPolyline')
          g(90, String(n).padStart(9, ' '))
          g(70, String(q.closed ? 1 : 0).padStart(6, ' '))
          for (let i = 0; i < n; i++) {
            g(10, q.pts[i * 2]); g(20, q.pts[i * 2 + 1])
            if (q.bulge) g(42, q.bulge)
          }
        } else {
          head('POLYLINE', m.color, '')
          g(66, '     1'); g(10, 0); g(20, 0); g(30, 0)
          g(70, String(q.closed ? 1 : 0).padStart(6, ' '))
          for (let i = 0; i < n; i++) {
            g(0, 'VERTEX'); g(8, layerName)
            g(10, q.pts[i * 2]); g(20, q.pts[i * 2 + 1]); g(30, 0)
            if (q.bulge) g(42, q.bulge)
          }
          g(0, 'SEQEND'); g(8, layerName)
        }
      } else if (q.t === 'circle') {
        head('CIRCLE', m.color, 'AcDbCircle')
        g(10, q.cx); g(20, q.cy); g(30, 0); g(40, q.r)
      } else if (q.t === 'arc') {
        head('ARC', m.color, 'AcDbCircle')
        g(10, q.cx); g(20, q.cy); g(30, 0); g(40, q.r)
        if (modern) g(100, 'AcDbArc')
        g(50, deg(q.a0)); g(51, deg(q.a1))
      } else if (q.t === 'solid') {
        head('SOLID', m.color, 'AcDbTrace')
        g(10, q.pts[0]); g(20, q.pts[1]); g(30, 0)
        g(11, q.pts[2]); g(21, q.pts[3]); g(31, 0)
        g(12, q.pts[4]); g(22, q.pts[5]); g(32, 0)
        g(13, q.pts[4]); g(23, q.pts[5]); g(33, 0)
      } else if (q.t === 'text') {
        head('TEXT', m.color, 'AcDbText')
        g(10, q.x); g(20, q.y); g(30, 0)
        g(40, q.h)
        g(1, dxfText(q.text))
        if (q.rot) g(50, deg(q.rot))
        const aligned = q.ha !== 0 || q.va !== 0
        if (q.ha) g(72, String(q.ha).padStart(6, ' '))
        if (aligned) { g(11, q.x); g(21, q.y); g(31, 0) }
        if (modern) g(100, 'AcDbText')
        if (q.va) g(73, String(q.va).padStart(6, ' '))
      }
    }
  }
  const entityText = out.length ? out.join(eol) + eol : ''

  // ---------------------------------------------------------------- stitch
  const enc = new TextEncoder()
  const edits: { at: number; skipTo: number; text: string }[] = []
  if (seed && modern) edits.push({ at: seed.vStart, skipTo: seed.vEnd, text: next.toString(16).toUpperCase() })
  if (layerText) edits.push({ at: layerTableEnd, skipTo: layerTableEnd, text: layerText })
  edits.push({ at: entitiesEnd, skipTo: entitiesEnd, text: entityText })
  edits.sort((a, b) => a.at - b.at)
  const parts: BlobPart[] = []
  let pos = 0
  for (const e of edits) {
    parts.push(original.subarray(pos, e.at) as BlobPart)
    parts.push(enc.encode(e.text) as BlobPart)
    pos = e.skipTo
  }
  parts.push(original.subarray(pos) as BlobPart)
  return new Blob(parts, { type: 'image/vnd.dxf' })
}
