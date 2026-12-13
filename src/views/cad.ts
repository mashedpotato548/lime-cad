// The drawing screen: pan / zoom viewer, layer control, measuring, drawing and
// annotation tools, and export to DXF or PDF.

import { aciToColor, cssColor } from '../cad/aci'
import { buildDxf } from '../cad/dxfwrite'
import { drawPrims, MARKUP_COLORS, markupCss, markupDistance, markupPrims, markupSegments, type Markup, type MarkupKind, type Prim } from '../cad/markup'
import { exportPdf, inkColor, PAPER_SIZES } from '../cad/pdfwrite'
import { SceneRenderer, type ViewState } from '../cad/render'
import { findSnap, SNAP_LABEL, type SnapHit } from '../cad/snap'
import type { Scene } from '../cad/types'
import { dimText, formatAngle, formatArea, formatLength, lengthAlt, UNIT_LABEL, unitFromCode, type UnitId } from '../cad/units'
import { goBack, type View } from '../nav'
import type { OpenContext } from '../open'
import { getSetting, loadMarkups, saveMarkups, setSetting } from '../store'
import { actionSheet, busy, clear, confirmDialog, h, icon, iconButton, promptDialog, sheet, toast } from '../ui/dom'
import { offerFile, shareFiles } from '../util/share'

type Mode = 'view' | 'measure' | 'draw' | 'annotate'
type ToolId = 'distance' | 'area' | 'angle' | MarkupKind | 'select'

interface ToolDef {
  id: ToolId
  label: string
  icon: string
  hints: string[]
}

const TOOLS: Record<Exclude<Mode, 'view'>, ToolDef[]> = {
  measure: [
    { id: 'distance', label: 'Distance', icon: 'distance', hints: ['Tap the first point', 'Tap the next point'] },
    { id: 'area', label: 'Area', icon: 'area', hints: ['Tap the first corner', 'Tap the next corner'] },
    { id: 'angle', label: 'Angle', icon: 'angle', hints: ['Tap a point on the first side', 'Tap the corner of the angle', 'Tap a point on the second side'] },
  ],
  draw: [
    { id: 'line', label: 'Line', icon: 'line', hints: ['Tap the start point', 'Tap the end point'] },
    { id: 'polyline', label: 'Polyline', icon: 'polyline', hints: ['Tap the first point', 'Tap the next point, then Done'] },
    { id: 'rect', label: 'Rectangle', icon: 'rect', hints: ['Tap the first corner', 'Tap the opposite corner'] },
    { id: 'circle', label: 'Circle', icon: 'circle', hints: ['Tap the center', 'Tap a point on the circle'] },
    { id: 'arc', label: 'Arc', icon: 'arc', hints: ['Tap the start of the arc', 'Tap a point on the arc', 'Tap the end of the arc'] },
  ],
  annotate: [
    { id: 'dim', label: 'Dimension', icon: 'dim', hints: ['Tap the first point to measure', 'Tap the second point', 'Tap where the dimension line goes'] },
    { id: 'text', label: 'Text', icon: 'text', hints: ['Tap where the text starts'] },
    { id: 'leader', label: 'Leader', icon: 'leader', hints: ['Tap what the note points to', 'Tap where the note goes'] },
    { id: 'cloud', label: 'Cloud', icon: 'cloud', hints: ['Tap one corner of the cloud', 'Tap the opposite corner'] },
    { id: 'pen', label: 'Pen', icon: 'pen', hints: ['Draw with one finger'] },
    { id: 'select', label: 'Select', icon: 'cursor', hints: ['Tap one of your additions to select it'] },
  ],
}

const MODES: { id: Mode; label: string; icon: string }[] = [
  { id: 'view', label: 'View', icon: 'hand' },
  { id: 'measure', label: 'Measure', icon: 'ruler' },
  { id: 'draw', label: 'Draw', icon: 'pencil' },
  { id: 'annotate', label: 'Annotate', icon: 'note' },
]

const DARK_BG = '#15110f'
const SIZE_STEPS: { label: string; factor: number }[] = [
  { label: 'Small', factor: 0.6 },
  { label: 'Medium', factor: 1 },
  { label: 'Large', factor: 1.7 },
  { label: 'Extra large', factor: 2.8 },
]

function loadScene(blob: Blob, isDxf: boolean): Promise<{ scene: Scene; worker: Worker }> {
  return new Promise(async (resolve, reject) => {
    const worker = new Worker(new URL('../cad/worker.ts', import.meta.url), { type: 'module' })
    const fail = (message: string) => {
      worker.terminate()
      reject(Object.assign(new Error(message), { userMessage: message }))
    }
    worker.onerror = (e) => fail(`The drawing could not be opened. ${e.message ?? ''}`.trim())
    worker.onmessage = (ev) => {
      if (ev.data.ok) resolve({ scene: ev.data.scene, worker })
      else fail(`The drawing could not be opened. ${ev.data.error ?? ''}`.trim())
    }
    const data = await blob.arrayBuffer()
    worker.postMessage({ id: 1, type: 'load', data, isDxf }, [data])
  })
}

export async function createCadView(blob: Blob, name: string, ctx: OpenContext): Promise<View> {
  const head = new Uint8Array(await blob.slice(0, 6).arrayBuffer())
  const isDwg = head[0] === 0x41 && head[1] === 0x43 && head[2] >= 0x31 && head[2] <= 0x32 // "AC1" / "AC2"
  const { scene, worker } = await loadScene(blob, !isDwg)
  const empty = !scene.strokes.length && !scene.fills.length && !scene.texts.length && !scene.patterns.length
  const renderer = new SceneRenderer(scene)
  const [ox, oy] = scene.origin

  // ------------------------------------------------------------ state
  let paper = await getSetting('cad.paper', false)
  let snapOn = true
  let orthoOn = false
  let mode: Mode = 'view'
  let tool: ToolId | null = null
  /** Points picked so far for the active tool, in local coordinates. */
  let pts: number[] = []
  let cursor: { x: number; y: number; sx: number; sy: number; snap: SnapHit | null } | null = null
  let penPts: number[] | null = null
  let markups: Markup[] = (await loadMarkups<Markup[]>(ctx.docKey).catch(() => null)) ?? []
  let undoStack: Markup[][] = []
  let redoStack: Markup[][] = []
  let selected: number | null = null
  let color = await getSetting('cad.color', 1)
  let sizeStep = await getSetting('cad.size', 1)
  let unit: UnitId = (await getSetting<UnitId | 'auto'>(`cad.unit`, 'auto')) as UnitId
  if ((unit as string) === 'auto') unit = unitFromCode(scene.units)
  let decimals = await getSetting('cad.decimals', unit === 'mm' ? 0 : 2)
  let nextId = markups.reduce((m, k) => Math.max(m, k.id), 0) + 1

  const view: ViewState = { scale: 1, tx: 0, ty: 0 }
  let W = 0
  let H = 0
  let dpr = Math.min(window.devicePixelRatio || 1, 3)
  let rendered: ViewState | null = null
  let renderCost = 0
  let mainDirty = true
  let frameQueued = false
  let idleTimer = 0
  let destroyed = false

  // ------------------------------------------------------------ DOM
  const canvas = h('canvas', { class: 'main' })
  const overlay = h('canvas', { class: 'overlay' })
  const loupeCanvas = h('canvas', null)
  const loupe = h('div', { class: 'cad-loupe', hidden: true }, loupeCanvas)
  const hint = h('div', { class: 'cad-hint', hidden: true })
  const readout = h('div', { class: 'cad-readout', hidden: true })
  const undoBtn = h('button', { class: 'fab', type: 'button', 'aria-label': 'Undo', onclick: () => undo() }, icon('undo', 22))
  const redoBtn = h('button', { class: 'fab', type: 'button', 'aria-label': 'Redo', onclick: () => redo() }, icon('redo', 22))
  const fabs = h('div', { class: 'cad-fabs' }, undoBtn, redoBtn, h('button', { class: 'fab', type: 'button', 'aria-label': 'Fit drawing to screen', onclick: () => fit() }, icon('fit', 22)))
  const stage = h('div', { class: 'cad-stage' }, canvas, overlay, loupe, hint, readout, fabs)
  const toolRow = h('div', { class: 'tool-row' })
  const modeTabs = h('div', { class: 'mode-tabs', role: 'tablist' })
  const subtitle = h('small', null, '')
  const ctx2d = canvas.getContext('2d')!
  const octx = overlay.getContext('2d')!
  const lctx = loupeCanvas.getContext('2d')!
  canvas.style.transformOrigin = '0 0'

  const bg = () => (paper ? '#ffffff' : DARK_BG)
  const accent = () => (paper ? '#e8320f' : '#c8ff1a')
  const toLocal = (sx: number, sy: number): [number, number] => [(sx - view.tx) / view.scale, (view.ty - sy) / view.scale]
  const sX = (x: number) => x * view.scale + view.tx
  const sY = (y: number) => view.ty - y * view.scale

  // ------------------------------------------------------------ rendering
  function requestFrame(main = false) {
    if (main) mainDirty = true
    if (frameQueued || destroyed) return
    frameQueued = true
    requestAnimationFrame(frame)
  }

  function fullRender() {
    const t0 = performance.now()
    canvas.style.transform = ''
    renderer.draw(ctx2d, view, W, H, dpr, paper, bg())
    rendered = { ...view }
    renderCost = performance.now() - t0
    mainDirty = false
  }

  function frame() {
    frameQueued = false
    if (destroyed || !W) return
    if (mainDirty) {
      const moving = pointers.size > 0 && !cursor
      if (moving && renderCost > 22 && rendered) {
        // Heavy drawing: slide the existing bitmap now and redraw once the fingers pause.
        const k = view.scale / rendered.scale
        canvas.style.transform = `translate(${view.tx - rendered.tx * k}px, ${view.ty - rendered.ty * k}px) scale(${k})`
        clearTimeout(idleTimer)
        idleTimer = window.setTimeout(() => {
          fullRender()
          drawOverlay()
        }, 90)
      } else fullRender()
    }
    drawOverlay()
  }

  function resize() {
    const r = stage.getBoundingClientRect()
    if (!r.width || !r.height) return
    const first = !W
    const cx = W / 2
    const cy = H / 2
    const centre = first ? null : toLocal(cx, cy)
    W = r.width
    H = r.height
    dpr = Math.min(window.devicePixelRatio || 1, 3)
    for (const c of [canvas, overlay]) {
      c.width = Math.round(W * dpr)
      c.height = Math.round(H * dpr)
    }
    loupeCanvas.width = loupeCanvas.height = Math.round(132 * dpr)
    if (first) fit(false)
    else if (centre) {
      view.tx = W / 2 - centre[0] * view.scale
      view.ty = H / 2 + centre[1] * view.scale
    }
    rendered = null
    requestFrame(true)
  }

  function fit(animate = true) {
    const [x0, y0, x1, y1] = scene.extents
    const w = Math.max(x1 - x0, 1e-9)
    const hgt = Math.max(y1 - y0, 1e-9)
    const pad = 20
    view.scale = Math.min((W - pad * 2) / w, (H - pad * 2) / hgt)
    if (!isFinite(view.scale) || view.scale <= 0) view.scale = 1
    view.tx = W / 2 - ((x0 + x1) / 2) * view.scale
    view.ty = H / 2 + ((y0 + y1) / 2) * view.scale
    void animate
    requestFrame(true)
  }

  function zoomAt(sx: number, sy: number, factor: number) {
    const [x0, y0, x1, y1] = scene.extents
    const base = Math.min(W / Math.max(x1 - x0, 1e-9), H / Math.max(y1 - y0, 1e-9))
    const next = Math.min(base * 20000, Math.max(base / 40, view.scale * factor))
    const k = next / view.scale
    view.tx = sx - (sx - view.tx) * k
    view.ty = sy - (sy - view.ty) * k
    view.scale = next
    requestFrame(true)
  }

  // ------------------------------------------------------------ markups
  const world = (x: number, y: number): [number, number] => [x + ox, y + oy]
  const annoSize = () => {
    const raw = ((13 * SIZE_STEPS[sizeStep].factor) / view.scale) || 1
    // Round to two significant digits so sizes are tidy numbers in the DXF.
    const mag = Math.pow(10, Math.floor(Math.log10(raw)) - 1)
    return Math.round(raw / mag) * mag
  }
  let saveTimer = 0
  function persist() {
    clearTimeout(saveTimer)
    saveTimer = window.setTimeout(() => saveMarkups(ctx.docKey, markups).catch(() => {}), 300)
  }
  function commit(next: Markup[]) {
    undoStack.push(markups)
    if (undoStack.length > 100) undoStack.shift()
    redoStack = []
    markups = next
    persist()
    updateButtons()
    requestFrame()
  }
  function addMarkup(m: Omit<Markup, 'id' | 'color'>) {
    commit([...markups, { ...m, id: nextId++, color }])
  }
  function undo() {
    if (pts.length && tool && tool !== 'select') {
      // While a shape is in progress, undo removes its last point first.
      pts = pts.slice(0, -2)
      refreshTool()
      return
    }
    const prev = undoStack.pop()
    if (!prev) return
    redoStack.push(markups)
    markups = prev
    selected = null
    persist()
    refreshTool()
  }
  function redo() {
    const next = redoStack.pop()
    if (!next) return
    undoStack.push(markups)
    markups = next
    persist()
    refreshTool()
  }
  function updateButtons() {
    undoBtn.disabled = !undoStack.length && !(pts.length && tool && tool !== 'select')
    redoBtn.disabled = !redoStack.length
    subtitle.textContent = [isDwg ? 'DWG' : 'DXF', `${scene.layers.filter((l) => l.count > 0).length} layers`, markups.length ? `${markups.length} addition${markups.length === 1 ? '' : 's'}` : '']
      .filter(Boolean)
      .join(' · ')
  }

  // ------------------------------------------------------------ overlay
  /** The shape the active tool would create with the points so far plus the cursor. */
  function previewMarkup(): Markup | null {
    if (!tool || mode === 'measure' || tool === 'select') return null
    const p = [...pts]
    if (cursor) p.push(cursor.x, cursor.y)
    const w: number[] = []
    for (let i = 0; i < p.length; i += 2) w.push(p[i] + ox, p[i + 1] + oy)
    const base = { id: -1, color, size: annoSize() }
    if (tool === 'pen') return penPts && penPts.length >= 4 ? { ...base, kind: 'pen', pts: penPts.map((v, i) => v + (i % 2 ? oy : ox)) } : null
    if (w.length < 4) return null
    if (tool === 'dim') return { ...base, kind: 'dim', pts: w, text: dimText(Math.hypot(w[2] - w[0], w[3] - w[1]), decimals) }
    if (tool === 'leader') return { ...base, kind: 'leader', pts: w, text: '' }
    if (tool === 'arc' && w.length === 4) return { ...base, kind: 'line', pts: w }
    return { ...base, kind: tool as MarkupKind, pts: w }
  }

  function drawOverlay() {
    octx.setTransform(dpr, 0, 0, dpr, 0, 0)
    octx.clearRect(0, 0, W, H)
    for (const m of markups) {
      const sel = m.id === selected
      if (sel) drawPrims(octx, markupPrims(m), view, scene.origin, paper ? 'rgba(232,50,15,0.3)' : 'rgba(200,255,26,0.4)', dpr, 7)
      drawPrims(octx, markupPrims(m), view, scene.origin, markupCss(m.color, paper), dpr)
    }
    const pv = previewMarkup()
    if (pv) {
      octx.globalAlpha = 0.85
      drawPrims(octx, markupPrims(pv), view, scene.origin, markupCss(pv.color, paper), dpr)
      octx.globalAlpha = 1
    }
    octx.setTransform(dpr, 0, 0, dpr, 0, 0)
    if (mode === 'measure') drawMeasure()
    // Picked points of the shape in progress.
    if (tool && tool !== 'select' && tool !== 'pen') {
      octx.fillStyle = accent()
      octx.strokeStyle = bg()
      octx.lineWidth = 1.5
      for (let i = 0; i < pts.length; i += 2) {
        octx.beginPath()
        octx.arc(sX(pts[i]), sY(pts[i + 1]), 4, 0, Math.PI * 2)
        octx.fill()
        octx.stroke()
      }
    }
    if (cursor) drawCursor(octx, cursor.sx, cursor.sy, cursor.snap, 1)
    drawLoupe()
  }

  function measurePoints(): number[] {
    const p = [...pts]
    if (cursor) p.push(cursor.x, cursor.y)
    return p
  }

  function drawMeasure() {
    const p = measurePoints()
    if (p.length < 2) return
    const a = accent()
    octx.lineWidth = 2
    octx.strokeStyle = a
    octx.lineJoin = 'round'
    octx.setLineDash([])
    octx.beginPath()
    octx.moveTo(sX(p[0]), sY(p[1]))
    for (let i = 2; i < p.length; i += 2) octx.lineTo(sX(p[i]), sY(p[i + 1]))
    if (tool === 'area' && p.length >= 6) {
      octx.closePath()
      octx.fillStyle = paper ? 'rgba(232,50,15,0.12)' : 'rgba(200,255,26,0.16)'
      octx.fill()
    }
    octx.stroke()
    if (tool === 'angle' && p.length >= 6) {
      const a0 = Math.atan2(-(p[1] - p[3]), p[0] - p[2])
      const a1 = Math.atan2(-(p[5] - p[3]), p[4] - p[2])
      let d = a1 - a0
      while (d > Math.PI) d -= Math.PI * 2
      while (d < -Math.PI) d += Math.PI * 2
      octx.beginPath()
      octx.arc(sX(p[2]), sY(p[3]), 26, a0, a0 + d, d < 0)
      octx.stroke()
    }
  }

  function drawCursor(c: CanvasRenderingContext2D, sx: number, sy: number, snap: SnapHit | null, scale: number) {
    const a = accent()
    c.setLineDash([])
    c.lineWidth = 1
    c.strokeStyle = paper ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.7)'
    const r = 22 * scale
    c.beginPath()
    c.moveTo(sx - r, sy)
    c.lineTo(sx - 5, sy)
    c.moveTo(sx + 5, sy)
    c.lineTo(sx + r, sy)
    c.moveTo(sx, sy - r)
    c.lineTo(sx, sy - 5)
    c.moveTo(sx, sy + 5)
    c.lineTo(sx, sy + r)
    c.stroke()
    if (!snap) return
    // Snap glyphs follow the usual CAD conventions.
    c.strokeStyle = a
    c.lineWidth = 2
    const g = 7 * scale
    c.beginPath()
    if (snap.kind === 'end') c.rect(sx - g, sy - g, g * 2, g * 2)
    else if (snap.kind === 'mid') {
      c.moveTo(sx, sy - g)
      c.lineTo(sx + g, sy + g)
      c.lineTo(sx - g, sy + g)
      c.closePath()
    } else if (snap.kind === 'center') c.arc(sx, sy, g, 0, Math.PI * 2)
    else if (snap.kind === 'int') {
      c.moveTo(sx - g, sy - g)
      c.lineTo(sx + g, sy + g)
      c.moveTo(sx + g, sy - g)
      c.lineTo(sx - g, sy + g)
    } else {
      c.moveTo(sx - g, sy - g)
      c.lineTo(sx + g, sy - g)
      c.lineTo(sx - g, sy + g)
      c.lineTo(sx + g, sy + g)
      c.closePath()
    }
    c.stroke()
  }

  /** Magnified view of what is under the finger, so the target is never hidden. */
  function drawLoupe() {
    const show = !!cursor && lastPointerType !== 'mouse' && tool !== 'pen'
    loupe.hidden = !show
    if (!show || !cursor) return
    loupe.classList.toggle('right', cursor.sx < 170 && cursor.sy < 190)
    loupe.style.background = bg()
    const Z = 2.4
    const lv: ViewState = { scale: view.scale * Z, tx: 66 - cursor.x * view.scale * Z, ty: 66 + cursor.y * view.scale * Z }
    renderer.draw(lctx, lv, 132, 132, dpr, paper, bg())
    for (const m of markups) drawPrims(lctx, markupPrims(m), lv, scene.origin, markupCss(m.color, paper), dpr)
    const pv = previewMarkup()
    if (pv) drawPrims(lctx, markupPrims(pv), lv, scene.origin, markupCss(pv.color, paper), dpr)
    lctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    drawCursor(lctx, 66, 66, cursor.snap, 1.3)
  }

  // ------------------------------------------------------------ readout and hints
  function updateReadout() {
    const p = measurePoints()
    let big = ''
    let sub = ''
    if (tool === 'distance' && p.length >= 4) {
      let total = 0
      for (let i = 2; i < p.length; i += 2) total += Math.hypot(p[i] - p[i - 2], p[i + 1] - p[i - 1])
      big = formatLength(total, unit, decimals)
      const parts: string[] = []
      const alt = lengthAlt(total, unit)
      if (alt) parts.push(alt)
      if (p.length === 4) parts.push(`ΔX ${formatLength(Math.abs(p[2] - p[0]), 'none', decimals)}`, `ΔY ${formatLength(Math.abs(p[3] - p[1]), 'none', decimals)}`)
      else parts.push(`${p.length / 2 - 1} segments, last ${formatLength(Math.hypot(p[p.length - 2] - p[p.length - 4], p[p.length - 1] - p[p.length - 3]), unit, decimals)}`)
      sub = parts.join(' · ')
    } else if (tool === 'area' && p.length >= 6) {
      let area = 0
      let per = 0
      const n = p.length / 2
      for (let i = 0; i < n; i++) {
        const j = (i + 1) % n
        area += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1]
        per += Math.hypot(p[j * 2] - p[i * 2], p[j * 2 + 1] - p[i * 2 + 1])
      }
      big = formatArea(Math.abs(area) / 2, unit, decimals)
      sub = `Perimeter ${formatLength(per, unit, decimals)}`
    } else if (tool === 'angle' && p.length >= 6) {
      const a0 = Math.atan2(p[1] - p[3], p[0] - p[2])
      const a1 = Math.atan2(p[5] - p[3], p[4] - p[2])
      let d = Math.abs(a1 - a0)
      if (d > Math.PI) d = Math.PI * 2 - d
      big = formatAngle(d)
      sub = `Other side ${formatAngle(Math.PI * 2 - d)}`
    }
    readout.hidden = !big
    if (big) {
      clear(readout)
      readout.append(h('div', { class: 'big' }, big), h('div', { class: 'sub' }, sub))
    }
  }

  function updateHint() {
    const def = tool && mode !== 'view' ? TOOLS[mode].find((t) => t.id === tool) : null
    if (!def) {
      hint.hidden = true
      return
    }
    let text = def.hints[Math.min(pts.length / 2, def.hints.length - 1)]
    if (tool === 'select' && selected != null) text = 'Selected. Use Delete below, or tap another'
    if (cursor) {
      const parts: string[] = []
      if (cursor.snap) parts.push(SNAP_LABEL[cursor.snap.kind])
      if (pts.length >= 2 && mode !== 'measure') {
        const lx = pts[pts.length - 2]
        const ly = pts[pts.length - 1]
        parts.push(formatLength(Math.hypot(cursor.x - lx, cursor.y - ly), unit, decimals))
      }
      if (!parts.length) {
        const [wx, wy] = world(cursor.x, cursor.y)
        parts.push(`X ${wx.toFixed(decimals)}  Y ${wy.toFixed(decimals)}`)
      }
      text = parts.join(' · ')
    }
    hint.hidden = false
    hint.textContent = text
  }

  // ------------------------------------------------------------ tools
  function refreshTool() {
    renderToolRow()
    updateButtons()
    updateHint()
    updateReadout()
    requestFrame()
  }

  function setMode(next: Mode) {
    mode = next
    tool = next === 'view' ? null : (TOOLS[next][0].id as ToolId)
    pts = []
    cursor = null
    selected = null
    for (const b of Array.from(modeTabs.children)) b.classList.toggle('on', (b as HTMLElement).dataset.mode === mode)
    refreshTool()
  }

  function setTool(id: ToolId) {
    tool = id
    pts = []
    cursor = null
    selected = null
    refreshTool()
  }

  function chip(label: string, iconName: string | null, onClick: () => void, opts: { on?: boolean; plain?: boolean; disabled?: boolean; el?: Node } = {}) {
    return h('button', { class: `tool${opts.on ? ' on' : ''}${opts.plain ? ' plain' : ''}`, type: 'button', disabled: !!opts.disabled, onclick: onClick }, opts.el ?? (iconName ? icon(iconName, 20) : null), label)
  }

  function renderToolRow() {
    clear(toolRow)
    if (mode === 'view') return
    for (const t of TOOLS[mode]) toolRow.appendChild(chip(t.label, t.icon, () => setTool(t.id), { on: tool === t.id }))
    const sep = () => toolRow.appendChild(h('span', { class: 'tool-sep' }))
    if (mode === 'measure') {
      sep()
      toolRow.appendChild(chip('New', 'plus', () => setTool(tool!), { plain: true, disabled: !pts.length }))
    }
    if (tool === 'polyline' && pts.length >= 4) {
      sep()
      toolRow.appendChild(chip('Done', 'check', () => finishPolyline(false), { plain: true }))
      if (pts.length >= 6) toolRow.appendChild(chip('Close', 'rect', () => finishPolyline(true), { plain: true }))
    }
    if ((tool === 'line' || tool === 'polyline') && pts.length >= 2) toolRow.appendChild(chip('Length…', 'distance', typedSegment, { plain: true }))
    if (tool === 'select' && selected != null) {
      sep()
      toolRow.appendChild(
        chip('Delete', 'trash', () => {
          commit(markups.filter((m) => m.id !== selected))
          selected = null
          refreshTool()
        }, { plain: true }),
      )
    }
    sep()
    if (mode !== 'measure') {
      const sw = h('span', { class: 'swatch', style: { background: markupCss(color, paper) } })
      toolRow.appendChild(chip('Color', null, pickColor, { plain: true, el: sw }))
    }
    if (mode === 'annotate') toolRow.appendChild(chip(`Size: ${SIZE_STEPS[sizeStep].label}`, 'text', pickSize, { plain: true }))
    toolRow.appendChild(
      chip('Snap', 'snap', () => {
        snapOn = !snapOn
        renderToolRow()
      }, { plain: true, on: snapOn }),
    )
    if (mode === 'draw')
      toolRow.appendChild(
        chip('Ortho', 'ortho', () => {
          orthoOn = !orthoOn
          renderToolRow()
        }, { plain: true, on: orthoOn }),
      )
  }

  function finishPolyline(closed: boolean) {
    if (pts.length >= 4) {
      const w: number[] = []
      for (let i = 0; i < pts.length; i += 2) w.push(pts[i] + ox, pts[i + 1] + oy)
      addMarkup({ kind: 'polyline', pts: w, closed })
    }
    pts = []
    refreshTool()
  }

  /** Add a segment by typing its length and angle, for exact geometry. */
  function typedSegment() {
    const len = h('input', { class: 'field', id: 'seg-length', type: 'text', inputmode: 'decimal', placeholder: unit === 'none' ? 'Length' : `Length in ${unit}`, autocomplete: 'off' })
    const ang = h('input', { class: 'field', id: 'seg-angle', type: 'text', inputmode: 'decimal', value: '0', autocomplete: 'off' })
    const s = sheet(
      'Segment by length',
      h(
        'form',
        {
          class: 'dialog',
          onsubmit: (e: Event) => {
            e.preventDefault()
            const l = parseFloat(len.value.replace(',', '.'))
            const a = (parseFloat(ang.value.replace(',', '.')) || 0) * (Math.PI / 180)
            if (!(l > 0)) {
              toast('Enter a length greater than zero.')
              return
            }
            s.close()
            placePoint(pts[pts.length - 2] + l * Math.cos(a), pts[pts.length - 1] + l * Math.sin(a))
          },
        },
        h('label', { for: 'seg-length' }, 'Length'),
        len,
        h('label', { for: 'seg-angle' }, 'Angle in degrees (0 = right, 90 = up)'),
        ang,
        h('div', { class: 'dialog-actions' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => s.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Add segment')),
      ),
    )
    setTimeout(() => len.focus(), 60)
  }

  function pickColor() {
    const grid = h('div', { class: 'color-grid' })
    const s = sheet('Color', grid)
    for (const c of MARKUP_COLORS) {
      grid.appendChild(
        h(
          'button',
          {
            class: `color-cell${c.aci === color ? ' on' : ''}`,
            type: 'button',
            onclick: () => {
              color = c.aci
              setSetting('cad.color', color).catch(() => {})
              s.close()
              renderToolRow()
              requestFrame()
            },
          },
          h('i', { style: { background: markupCss(c.aci, paper) } }),
          c.name,
        ),
      )
    }
  }

  function pickSize() {
    actionSheet(
      'Annotation size',
      SIZE_STEPS.map((st, i) => ({
        label: st.label,
        icon: i === sizeStep ? 'check' : 'text',
        hint: i === 1 ? 'Sized to read well at the current zoom' : undefined,
        action: () => {
          sizeStep = i
          setSetting('cad.size', i).catch(() => {})
          renderToolRow()
        },
      })),
    )
  }

  /** A point was picked for the active tool (local coordinates). */
  async function placePoint(x: number, y: number) {
    if (!tool) return
    if (tool === 'select') {
      const [wx, wy] = world(x, y)
      let best: Markup | null = null
      let bestD = 18 / view.scale
      for (const m of markups) {
        const d = markupDistance(m, wx, wy)
        if (d < bestD) {
          bestD = d
          best = m
        }
      }
      selected = best?.id ?? null
      refreshTool()
      return
    }
    pts.push(x, y)
    const n = pts.length / 2
    const w: number[] = []
    for (let i = 0; i < pts.length; i += 2) w.push(pts[i] + ox, pts[i + 1] + oy)
    const done = (m: Omit<Markup, 'id' | 'color'> | null) => {
      if (m) addMarkup(m)
      pts = []
    }
    if (tool === 'angle' && n === 4) pts = pts.slice(6)
    else if (tool === 'line' && n === 2) done({ kind: 'line', pts: w })
    else if ((tool === 'rect' || tool === 'circle' || tool === 'cloud') && n === 2) {
      const degenerate = Math.hypot(w[2] - w[0], w[3] - w[1]) < 2 / view.scale
      done(degenerate ? null : { kind: tool, pts: w, size: annoSize() })
    } else if (tool === 'arc' && n === 3) done({ kind: 'arc', pts: w })
    else if (tool === 'dim' && n === 3) done({ kind: 'dim', pts: w, size: annoSize(), text: dimText(Math.hypot(w[2] - w[0], w[3] - w[1]), decimals) })
    else if (tool === 'text' && n === 1) {
      const size = annoSize()
      const text = await promptDialog('Text', { placeholder: 'Type your note', okLabel: 'Add', multiline: true })
      done(text && text.trim() ? { kind: 'text', pts: w, text: text.trim(), size } : null)
    } else if (tool === 'leader' && n === 2) {
      const size = annoSize()
      const text = await promptDialog('Leader note', { placeholder: 'Type your note', okLabel: 'Add', multiline: true })
      done(text && text.trim() ? { kind: 'leader', pts: w, text: text.trim(), size } : null)
    }
    refreshTool()
  }

  // ------------------------------------------------------------ pointer input
  const pointers = new Map<number, { x: number; y: number }>()
  let lastPointerType = 'touch'
  let gesture: { cx: number; cy: number; dist: number } | null = null
  let tap: { x: number; y: number; t: number; moved: boolean } | null = null
  let lastTapTime = 0
  let cursorPointer = -1

  const stagePos = (e: PointerEvent): [number, number] => {
    const r = stage.getBoundingClientRect()
    return [e.clientX - r.left, e.clientY - r.top]
  }
  const centroid = () => {
    const p = [...pointers.values()]
    const cx = p.reduce((s, q) => s + q.x, 0) / p.length
    const cy = p.reduce((s, q) => s + q.y, 0) / p.length
    const dist = p.length > 1 ? Math.hypot(p[0].x - p[1].x, p[0].y - p[1].y) : 0
    return { cx, cy, dist }
  }

  function moveCursor(sx: number, sy: number) {
    let [x, y] = toLocal(sx, sy)
    let snap: SnapHit | null = null
    if (snapOn && tool !== 'select') {
      const extra: number[] = []
      for (const m of markups) markupSegments(m, extra)
      for (let i = 0; i < extra.length; i += 2) {
        extra[i] -= ox
        extra[i + 1] -= oy
      }
      snap = findSnap(scene, x, y, (lastPointerType === 'mouse' ? 10 : 16) / view.scale, extra)
      if (snap) {
        x = snap.x
        y = snap.y
      }
    }
    if (orthoOn && mode === 'draw' && pts.length >= 2 && tool !== 'arc') {
      const lx = pts[pts.length - 2]
      const ly = pts[pts.length - 1]
      if (Math.abs(x - lx) >= Math.abs(y - ly)) y = ly
      else x = lx
      snap = null
    }
    cursor = { x, y, sx: sX(x), sy: sY(y), snap }
    updateHint()
    updateReadout()
    requestFrame()
  }

  stage.addEventListener('pointerdown', (e) => {
    if ((e.target as HTMLElement).closest('.fab')) return
    stage.setPointerCapture(e.pointerId)
    lastPointerType = e.pointerType
    const [sx, sy] = stagePos(e)
    pointers.set(e.pointerId, { x: sx, y: sy })
    if (pointers.size === 1) {
      tap = { x: sx, y: sy, t: performance.now(), moved: false }
      if (tool === 'pen') {
        const [x, y] = toLocal(sx, sy)
        penPts = [x, y]
        cursorPointer = e.pointerId
      } else if (tool) {
        cursorPointer = e.pointerId
        moveCursor(sx, sy)
      }
    } else {
      // A second finger always means pan / zoom: drop the point being placed.
      cursor = null
      penPts = null
      cursorPointer = -1
      tap = null
      updateHint()
      updateReadout()
    }
    gesture = centroid()
    requestFrame()
  })

  stage.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId)
    if (!p) {
      // Hovering mouse: show the snap cursor on desktop.
      if (e.pointerType === 'mouse' && tool && tool !== 'pen' && !pointers.size) {
        lastPointerType = 'mouse'
        const [sx, sy] = stagePos(e)
        moveCursor(sx, sy)
      }
      return
    }
    const [sx, sy] = stagePos(e)
    if (tap && Math.hypot(sx - tap.x, sy - tap.y) > 8) tap.moved = true
    p.x = sx
    p.y = sy
    if (e.pointerId === cursorPointer) {
      if (tool === 'pen' && penPts) {
        const [x, y] = toLocal(sx, sy)
        const lx = penPts[penPts.length - 2]
        const ly = penPts[penPts.length - 1]
        if (Math.hypot(x - lx, y - ly) * view.scale > 2.5) penPts.push(x, y)
        requestFrame()
      } else moveCursor(sx, sy)
      return
    }
    if (!gesture) return
    const now = centroid()
    if (gesture.dist && now.dist) {
      const k = now.dist / gesture.dist
      zoomAt(now.cx, now.cy, k)
    }
    view.tx += now.cx - gesture.cx
    view.ty += now.cy - gesture.cy
    gesture = now
    requestFrame(true)
  })

  const release = (e: PointerEvent, cancelled: boolean) => {
    if (!pointers.has(e.pointerId)) return
    pointers.delete(e.pointerId)
    if (e.pointerId === cursorPointer) {
      cursorPointer = -1
      if (tool === 'pen') {
        if (!cancelled && penPts && penPts.length >= 4) addMarkup({ kind: 'pen', pts: penPts.map((v, i) => v + (i % 2 ? oy : ox)) })
        penPts = null
        refreshTool()
      } else if (cursor) {
        const c = cursor
        if (e.pointerType !== 'mouse') cursor = null
        if (!cancelled) placePoint(c.x, c.y)
        else refreshTool()
      }
    } else if (!tool && tap && !tap.moved && !cancelled && performance.now() - tap.t < 300) {
      // Double tap zooms in on the spot.
      const now = performance.now()
      if (now - lastTapTime < 320) {
        zoomAt(tap.x, tap.y, 2.2)
        lastTapTime = 0
      } else lastTapTime = now
    }
    tap = null
    gesture = pointers.size ? centroid() : null
    if (!pointers.size && mainDirty) requestFrame(true)
    else if (!pointers.size && canvas.style.transform) {
      clearTimeout(idleTimer)
      requestFrame(true)
    }
  }
  stage.addEventListener('pointerup', (e) => release(e, false))
  stage.addEventListener('pointercancel', (e) => release(e, true))
  stage.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'mouse' && cursor && !pointers.size) {
      cursor = null
      refreshTool()
    }
  })
  stage.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault()
      const r = stage.getBoundingClientRect()
      zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0018))
    },
    { passive: false },
  )

  // ------------------------------------------------------------ layers
  function showLayers() {
    const list = h('div', { class: 'action-list' })
    const used = scene.layers.map((l, i) => ({ l, i })).filter((x) => x.l.count > 0)
    used.sort((a, b) => a.l.name.localeCompare(b.l.name, 'en', { numeric: true }))
    const render = () => {
      clear(list)
      for (const { l } of used) {
        const rgb = paper ? inkColor(l.color).map((v) => Math.round(v * 255)) : null
        const chipColor = rgb ? `rgb(${rgb.join(',')})` : cssColor(l.color, '#ffffff')
        list.appendChild(
          h(
            'button',
            {
              class: `layer-row${l.on ? '' : ' off'}`,
              type: 'button',
              'aria-pressed': String(l.on),
              onclick: () => {
                l.on = !l.on
                render()
                requestFrame(true)
              },
            },
            h('span', { class: 'layer-chip', style: { background: chipColor } }),
            h('span', { class: 'layer-name' }, l.name),
            h('span', { class: 'layer-eye' }, icon(l.on ? 'eye' : 'eyeoff', 22)),
          ),
        )
      }
    }
    const all = (on: boolean) => {
      for (const { l } of used) l.on = on
      render()
      requestFrame(true)
    }
    sheet(
      `Layers (${used.length})`,
      h(
        'div',
        null,
        h('div', { class: 'layer-tools' }, h('button', { class: 'btn ghost', type: 'button', onclick: () => all(true) }, 'Show all'), h('button', { class: 'btn ghost', type: 'button', onclick: () => all(false) }, 'Hide all')),
        list,
      ),
      { tall: true },
    )
    render()
  }

  // ------------------------------------------------------------ export
  const stem = name.replace(/\.(dwg|dxf)$/i, '')

  /** Extents of the drawing together with the user's additions (local coordinates). */
  function fullExtents(): [number, number, number, number] {
    const e = empty ? [Infinity, Infinity, -Infinity, -Infinity] : [...scene.extents]
    const seg: number[] = []
    for (const m of markups) markupSegments(m, seg)
    for (let i = 0; i < seg.length; i += 2) {
      const x = seg[i] - ox
      const y = seg[i + 1] - oy
      if (x < e[0]) e[0] = x
      if (y < e[1]) e[1] = y
      if (x > e[2]) e[2] = x
      if (y > e[3]) e[3] = y
    }
    if (!(e[2] > e[0]) || !(e[3] > e[1])) return scene.extents
    return e as [number, number, number, number]
  }

  function exportPdfDialog() {
    let size = 'A3'
    let area: 'all' | 'view' = 'all'
    let mono = true
    const seg = <T extends string | boolean>(options: { v: T; label: string }[], get: () => T, set: (v: T) => void) => {
      const el = h('div', { class: 'segmented' })
      const render = () => {
        clear(el)
        for (const o of options)
          el.appendChild(
            h(
              'button',
              {
                type: 'button',
                class: get() === o.v ? 'on' : '',
                onclick: () => {
                  set(o.v)
                  render()
                },
              },
              o.label,
            ),
          )
      }
      render()
      return el
    }
    const s = sheet(
      'Export PDF',
      h(
        'div',
        { class: 'dialog' },
        h('div', { class: 'option-group' }, h('span', null, 'Paper size'), seg(Object.keys(PAPER_SIZES).map((k) => ({ v: k, label: k })), () => size, (v) => (size = v))),
        h('div', { class: 'option-group' }, h('span', null, 'Area'), seg([{ v: 'all' as const, label: 'Whole drawing' }, { v: 'view' as const, label: 'Current view' }], () => area, (v) => (area = v))),
        h('div', { class: 'option-group' }, h('span', null, 'Colors'), seg([{ v: true, label: 'Black on white' }, { v: false, label: 'Original colors' }], () => mono, (v) => (mono = v))),
        h(
          'button',
          {
            class: 'btn primary',
            type: 'button',
            onclick: async () => {
              s.close()
              const b = busy('Creating PDF')
              try {
                const region: [number, number, number, number] = area === 'all' ? fullExtents() : [...toLocal(0, H), ...toLocal(W, 0)] as [number, number, number, number]
                const pdf = await exportPdf(scene, markups, { paper: PAPER_SIZES[size], mono, region, title: stem })
                b.done()
                offerFile(pdf, `${stem}.pdf`, 'Vector PDF with the visible layers and your additions.')
              } catch (e: any) {
                console.error(e)
                b.done()
                toast(`The PDF could not be created. ${e?.message ?? ''}`.trim(), 5000)
              }
            },
          },
          'Create PDF',
        ),
      ),
    )
  }

  function exportDxf() {
    const b = busy('Creating DXF')
    const done = (ev: MessageEvent) => {
      worker.removeEventListener('message', done)
      try {
        if (!ev.data.ok) throw new Error(ev.data.error)
        const out = buildDxf(new Uint8Array(ev.data.dxf), markups)
        b.done()
        offerFile(out, `${stem}${markups.length ? ' - marked up' : ''}.dxf`, markups.length ? `Your ${markups.length} addition${markups.length === 1 ? ' is' : 's are'} on the layer "LimeCAD". DXF opens in AutoCAD and other CAD programs.` : 'DXF opens in AutoCAD and other CAD programs.')
      } catch (e: any) {
        console.error(e)
        b.done()
        toast(`The DXF could not be created. ${e?.message ?? ''}`.trim(), 6000)
      }
    }
    worker.addEventListener('message', done)
    worker.postMessage({ id: 2, type: 'dxf' })
  }

  function unitsDialog() {
    const units: UnitId[] = ['mm', 'cm', 'm', 'in', 'ft', 'none']
    const body = h('div', { class: 'dialog' })
    const render = () => {
      clear(body)
      const u = h('div', { class: 'segmented' })
      for (const id of units)
        u.appendChild(
          h(
            'button',
            {
              type: 'button',
              class: id === unit ? 'on' : '',
              onclick: () => {
                unit = id
                setSetting('cad.unit', id).catch(() => {})
                render()
                updateReadout()
              },
            },
            id === 'none' ? 'None' : id,
          ),
        )
      const d = h('div', { class: 'segmented' })
      for (let i = 0; i <= 4; i++)
        d.appendChild(
          h(
            'button',
            {
              type: 'button',
              class: i === decimals ? 'on' : '',
              onclick: () => {
                decimals = i
                setSetting('cad.decimals', i).catch(() => {})
                render()
                updateReadout()
              },
            },
            (1.23456).toFixed(i),
          ),
        )
      body.append(
        h('div', { class: 'option-group' }, h('span', null, 'One drawing unit is'), u),
        h('p', { class: 'muted small' }, scene.units ? `The file says its unit is ${UNIT_LABEL[unitFromCode(scene.units)].toLowerCase()}.` : 'The file does not say which unit it uses. Check against a known dimension.'),
        h('div', { class: 'option-group' }, h('span', null, 'Decimals'), d),
      )
    }
    render()
    sheet('Units', body)
  }

  function showInfo() {
    const skipped = Object.entries(scene.stats.skipped)
    sheet(
      'Drawing information',
      h(
        'div',
        { class: 'dialog prose' },
        h('p', null, `${isDwg ? 'DWG' : 'DXF'} ${scene.version} · ${scene.stats.entities.toLocaleString('en')} objects · ${scene.layers.filter((l) => l.count > 0).length} layers`),
        scene.layoutCount ? h('p', null, `This file also has ${scene.layoutCount} sheet layout${scene.layoutCount === 1 ? '' : 's'}. LimeCAD shows the model space, where the drawing itself lives.`) : null,
        skipped.length ? h('p', null, `Not displayed: ${skipped.map(([k, v]) => `${v} ${k}`).join(', ')}. These are 3D solids or special objects.`) : null,
        scene.truncated ? h('p', null, 'This drawing is very large. Some repeated details were left out to fit in memory.') : null,
        h('p', null, 'Fonts are replaced by a standard typeface, so text can be slightly wider or narrower than in AutoCAD.'),
      ),
    )
  }

  function menu() {
    actionSheet(name, [
      { label: 'Export PDF', icon: 'pdf', hint: 'To share or print', action: exportPdfDialog },
      { label: 'Export DXF', icon: 'cad', hint: markups.length ? 'The drawing with your additions, for CAD programs' : 'For CAD programs', action: exportDxf },
      { label: 'Share the original file', icon: 'share', action: () => shareFiles([{ blob, name }]) },
      {
        label: paper ? 'Dark background' : 'White background',
        icon: 'sun',
        action: () => {
          paper = !paper
          setSetting('cad.paper', paper).catch(() => {})
          stage.classList.toggle('paper', paper)
          renderToolRow()
          requestFrame(true)
        },
      },
      { label: 'Units', icon: 'ruler', hint: `${UNIT_LABEL[unit]}, ${decimals} decimal${decimals === 1 ? '' : 's'}`, action: unitsDialog },
      ...(markups.length
        ? [
            {
              label: 'Remove all my additions',
              icon: 'trash',
              danger: true,
              action: async () => {
                if (await confirmDialog('Remove all additions?', 'Everything you drew or annotated on this drawing will be removed. The original drawing is not changed.', 'Remove', true)) {
                  commit([])
                  selected = null
                  refreshTool()
                }
              },
            },
          ]
        : []),
      { label: 'Drawing information', icon: 'info', action: showInfo },
    ])
  }

  // ------------------------------------------------------------ assemble
  for (const m of MODES) modeTabs.appendChild(h('button', { class: `mode-tab${m.id === mode ? ' on' : ''}`, type: 'button', role: 'tab', dataset: { mode: m.id }, onclick: () => setMode(m.id) }, icon(m.icon, 24), m.label))
  stage.classList.toggle('paper', paper)

  const el = h(
    'div',
    { class: 'view cad-view' },
    h('header', { class: 'topbar' }, iconButton('back', 'Back', goBack), h('div', { class: 'topbar-title' }, h('strong', null, name), subtitle), iconButton('layers', 'Layers', showLayers), iconButton('more', 'Export and options', menu)),
    stage,
    h('div', { class: 'cad-bottom' }, toolRow, modeTabs),
  )

  const ro = new ResizeObserver(resize)
  updateButtons()
  renderToolRow()

  return {
    el,
    onShow() {
      ro.observe(stage)
      resize()
      if (empty) toast('This drawing has nothing to show in its model space.', 5000)
      else if (scene.truncated) toast('Very large drawing: some repeated details were left out.', 5000)
    },
    onHide() {
      ro.disconnect()
    },
    destroy() {
      destroyed = true
      ro.disconnect()
      clearTimeout(idleTimer)
      clearTimeout(saveTimer)
      saveMarkups(ctx.docKey, markups).catch(() => {})
      worker.terminate()
    },
  }
}
