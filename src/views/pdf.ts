// PDF reader and editor. PDF.js draws the pages; each rendered page carries
// three SVG layers in the page's own coordinates (covers, highlights, ink),
// so edits stay aligned at any zoom. Every change is saved on the device
// straight away and comes back the next time the same file is opened.
import { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import 'pdfjs-dist/legacy/web/pdf_viewer.css'
import { goBack, type View } from '../nav'
import type { OpenContext } from '../open'
import {
  boxCorners,
  css,
  HIGHLIGHT_OPACITY,
  inBox,
  layerOf,
  opBox,
  opDistance,
  opsKey,
  PDF_COLORS,
  TEXT_LINE,
  translateOp,
  type Box,
  type PdfOp,
  type Rgb,
} from '../pdf/ops'
import { docParams, pdfjsLib, type PdfJsDoc } from '../pdf/pdfjs'
import { addFile, getSetting, loadMarkups, saveMarkups, setSetting } from '../store'
import { actionSheet, busy, clear, confirmDialog, h, icon, iconButton, promptDialog, sheet, toast } from '../ui/dom'
import { offerFile, shareFiles } from '../util/share'

type Tool = 'hand' | 'pen' | 'text' | 'edittext' | 'erase' | 'frame' | 'highlight' | 'underline' | 'select'

const TOOLS: { id: Tool; label: string; icon: string; hint: string }[] = [
  { id: 'hand', label: 'Scroll', icon: 'hand', hint: 'Pick a tool below. Two fingers always scroll and zoom.' },
  { id: 'pen', label: 'Draw', icon: 'pen', hint: 'Draw with one finger' },
  { id: 'text', label: 'Add text', icon: 'text', hint: 'Tap where the text goes' },
  { id: 'edittext', label: 'Edit text', icon: 'textedit', hint: 'Tap a line of text to change or remove it' },
  { id: 'erase', label: 'Erase', icon: 'eraser', hint: 'Tap a word to remove it, or drag over an area' },
  { id: 'frame', label: 'Box', icon: 'rect', hint: 'Drag to draw a box' },
  { id: 'highlight', label: 'Highlight', icon: 'highlight', hint: 'Drag across the text to highlight it' },
  { id: 'underline', label: 'Underline', icon: 'underline', hint: 'Drag across the text to underline it' },
  { id: 'select', label: 'Select', icon: 'cursor', hint: 'Tap an edit to select it, drag to move it' },
]

const SIZES = [
  { label: 'Small', pen: 1, frame: 1, under: 1, text: 10 },
  { label: 'Medium', pen: 2.2, frame: 2, under: 1.5, text: 14 },
  { label: 'Large', pen: 4.5, frame: 3.5, under: 2.4, text: 22 },
]

const COLORED: Tool[] = ['pen', 'text', 'edittext', 'frame', 'highlight', 'underline']
const SIZED: Tool[] = ['pen', 'text', 'frame', 'underline']
const DEFAULT_COLORS: Partial<Record<Tool, Rgb>> = {
  pen: PDF_COLORS[1].rgb,
  text: PDF_COLORS[0].rgb,
  edittext: PDF_COLORS[0].rgb,
  frame: PDF_COLORS[1].rgb,
  highlight: PDF_COLORS[4].rgb,
  underline: PDF_COLORS[1].rgb,
}

const SVG = 'http://www.w3.org/2000/svg'
function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG, tag)
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v))
  return el
}

/** A word or chunk of text as PDF.js reports it, measured in page space. */
interface TextPiece {
  str: string
  box: Box
  /** Bounds in unscaled viewport space (y down). */
  vr: [number, number, number, number]
  horizontal: boolean
  ox: number
  oy: number
  angle: number
  size: number
  /** CSS font family PDF.js suggests for this text, used to measure words. */
  family: string
}

interface Overlay {
  page: number
  vp: any
  W: number
  H: number
  layers: SVGSVGElement[]
  groups: SVGGElement[]
  ink: SVGSVGElement
}

interface Pt {
  x: number
  y: number
  vx: number
  vy: number
  cx: number
  cy: number
}

export async function createPdfView(blob: Blob, name: string, ctx: OpenContext): Promise<View> {
  const task = pdfjsLib.getDocument(docParams(new Uint8Array(await blob.arrayBuffer())))
  let cancelled = false
  let protectedDoc = false
  let password: string | undefined
  task.onPassword = async (update: (pw: string) => void, reason: number) => {
    protectedDoc = true
    const pw = await promptDialog(reason === 2 ? 'Wrong password' : 'Password required', {
      label: `"${name}" is protected. Enter its password.`,
      type: 'password',
      okLabel: 'Unlock',
    })
    if (pw == null) {
      cancelled = true
      task.destroy()
    } else {
      password = pw
      update(pw)
    }
  }

  let doc: PdfJsDoc
  try {
    doc = await task.promise
  } catch (e: any) {
    if (cancelled) throw Object.assign(new Error('cancelled'), { userMessage: 'The PDF was not opened.' })
    throw Object.assign(new Error(e?.message), { userMessage: `"${name}" could not be read. The PDF may be damaged.` })
  }
  const stem = name.replace(/\.pdf$/i, '')
  const pageCount = doc.numPages

  // ------------------------------------------------------------ saved state
  const stored = await loadMarkups<{ v: number; ops: PdfOp[] }>(opsKey(ctx.docKey)).catch(() => null)
  let ops: PdfOp[] = (stored?.ops ?? []).filter((o) => o.page < pageCount)
  let nextId = ops.reduce((m, o) => Math.max(m, o.id), 0) + 1
  let undoStack: PdfOp[][] = []
  let redoStack: PdfOp[][] = []
  const colors: Partial<Record<Tool, Rgb>> = { ...DEFAULT_COLORS, ...(await getSetting('pdf.colors', {})) }
  let sizeStep = await getSetting('pdf.size', 1)
  let saveState: 'saved' | 'error' = 'saved'

  // ------------------------------------------------------------ viewer
  const viewerEl = h('div', { class: 'pdfViewer' })
  const container = h('div', { class: 'pdf-container' }, viewerEl)
  const pill = h('div', { class: 'page-pill' }, `1 / ${pageCount}`)
  const subtitle = h('small', null)
  const hint = h('div', { class: 'cad-hint', hidden: true })
  const undoBtn = h('button', { class: 'fab', type: 'button', 'aria-label': 'Undo', onclick: () => undo() }, icon('undo', 22))
  const redoBtn = h('button', { class: 'fab', type: 'button', 'aria-label': 'Redo', onclick: () => redo() }, icon('redo', 22))
  const fabs = h('div', { class: 'cad-fabs', hidden: true }, undoBtn, redoBtn)
  const toolRow = h('div', { class: 'tool-row' })
  const bottom = h('div', { class: 'cad-bottom pdf-bottom', hidden: true }, toolRow)
  const editLabel = h('span', null, 'Edit')
  const editIcon = h('span', { class: 'pill-icon' }, icon('pencil', 17))
  const editBtn = h('button', { class: 'topbar-pill', type: 'button', onclick: () => setEditing(!editing) }, editIcon, editLabel)

  const eventBus = new EventBus()
  const linkService = new PDFLinkService({ eventBus })
  const viewer = new PDFViewer({
    container,
    viewer: viewerEl,
    eventBus,
    linkService,
    textLayerMode: 0,
    annotationMode: 1,
    removePageBorders: true,
    // iOS caps a canvas at about 16.7 million pixels; stay well below and let
    // PDF.js render a sharp "detail" canvas for the visible part when zoomed in.
    maxCanvasPixels: 5_000_000,
    enableDetailCanvas: true,
  } as any)
  linkService.setViewer(viewer)

  let fitted = true
  let pillTimer = 0
  const showPill = () => {
    pill.classList.remove('faded')
    clearTimeout(pillTimer)
    pillTimer = window.setTimeout(() => pill.classList.add('faded'), 1800)
  }
  eventBus.on('pagesinit', () => {
    viewer.currentScaleValue = 'page-width'
  })
  eventBus.on('pagechanging', (e: { pageNumber: number }) => {
    pill.textContent = `${e.pageNumber} / ${pageCount}`
    showPill()
  })

  // ------------------------------------------------------------ edit layers
  const overlays = new Map<number, Overlay>()
  let editing = false
  let tool: Tool = 'hand'
  let selected: number | null = null

  function makeOverlay(i: number, pdfPage: any): Overlay {
    const vp = pdfPage.getViewport({ scale: 1 })
    const layers: SVGSVGElement[] = []
    const groups: SVGGElement[] = []
    for (const cls of ['l-erase', 'l-hl', 'l-ink']) {
      const s = svg('svg', { class: `pdf-layer ${cls}`, viewBox: `0 0 ${vp.width} ${vp.height}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' })
      const g = svg('g', { transform: `matrix(${vp.transform.join(' ')})` })
      s.appendChild(g)
      layers.push(s)
      groups.push(g)
    }
    const ov: Overlay = { page: i, vp, W: vp.width, H: vp.height, layers, groups, ink: layers[2] }
    ov.ink.addEventListener('pointerdown', (e) => onDown(ov, e))
    ov.ink.addEventListener('pointermove', (e) => onMove(ov, e))
    ov.ink.addEventListener('pointerup', (e) => onUp(e))
    ov.ink.addEventListener('pointercancel', () => cancelAct())
    overlays.set(i, ov)
    renderPage(i)
    return ov
  }

  /** PDF.js rebuilds page contents while zooming and scrolling: put our layers back each time. */
  function attachAll() {
    for (let i = 0; i < viewer.pagesCount; i++) {
      const pv = viewer.getPageView(i)
      if (!pv?.pdfPage || !pv.div) continue
      const ov = overlays.get(i) ?? makeOverlay(i, pv.pdfPage)
      if (ov.ink.parentNode !== pv.div) pv.div.append(...ov.layers)
    }
  }
  let attachRaf = 0
  const observer = new MutationObserver(() => {
    if (attachRaf) return
    attachRaf = requestAnimationFrame(() => {
      attachRaf = 0
      attachAll()
    })
  })
  observer.observe(viewerEl, { childList: true, subtree: true })
  eventBus.on('pagerendered', () => attachAll())

  // ------------------------------------------------------------ drawing the edits
  const matrixFor = (angle: number, x: number, y: number) => `matrix(${Math.cos(angle)} ${Math.sin(angle)} ${-Math.sin(angle)} ${Math.cos(angle)} ${x} ${y})`

  function opElement(op: PdfOp): SVGElement {
    const color = css(op.color)
    switch (op.kind) {
      case 'pen':
      case 'underline': {
        const p = op.pts
        let d = `M${p[0]} ${p[1]}`
        if (p.length === 2) d += `L${p[0] + 0.01} ${p[1]}`
        for (let i = 2; i < p.length; i += 2) d += `L${p[i]} ${p[i + 1]}`
        return svg('path', { d, fill: 'none', stroke: color, 'stroke-width': op.width, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })
      }
      case 'frame':
        return svg('rect', { x: 0, y: 0, width: op.w, height: op.h, transform: matrixFor(op.angle, op.x, op.y), fill: 'none', stroke: color, 'stroke-width': op.width })
      case 'highlight':
        return svg('rect', { x: 0, y: 0, width: op.w, height: op.h, transform: matrixFor(op.angle, op.x, op.y), fill: color, 'fill-opacity': HIGHLIGHT_OPACITY })
      case 'erase':
        return svg('rect', { x: 0, y: 0, width: op.w, height: op.h, transform: matrixFor(op.angle, op.x, op.y), fill: color })
      case 'text': {
        const t = svg('text', { transform: `${matrixFor(op.angle, op.x, op.y)} scale(1 -1)`, fill: color, 'font-size': op.size, 'font-family': 'Helvetica, Arial, sans-serif' })
        op.text.split('\n').forEach((line, k) => {
          const span = svg('tspan', { x: 0, dy: k ? op.size * TEXT_LINE : 0 })
          span.textContent = line || ' '
          t.appendChild(span)
        })
        return t
      }
    }
  }

  function outline(op: PdfOp, cls: string): SVGElement {
    const b = opBox(op)
    let pts: number[]
    if (b) pts = boxCorners(b)
    else {
      const p = (op as any).pts as number[]
      const pad = (op as any).width / 2 + 2
      let x0 = Infinity
      let y0 = Infinity
      let x1 = -Infinity
      let y1 = -Infinity
      for (let i = 0; i < p.length; i += 2) {
        x0 = Math.min(x0, p[i])
        x1 = Math.max(x1, p[i])
        y0 = Math.min(y0, p[i + 1])
        y1 = Math.max(y1, p[i + 1])
      }
      pts = [x0 - pad, y0 - pad, x1 + pad, y0 - pad, x1 + pad, y1 + pad, x0 - pad, y1 + pad]
    }
    return svg('polygon', { points: pts.join(' '), class: cls, 'vector-effect': 'non-scaling-stroke' })
  }

  let moving: { id: number; dx: number; dy: number } | null = null

  function renderPage(i: number) {
    const ov = overlays.get(i)
    if (!ov) return
    for (const g of ov.groups) clear(g)
    const list = ops.filter((o) => o.page === i).map((o) => (moving && o.id === moving.id ? translateOp(o, moving.dx, moving.dy) : o))
    for (const op of list) ov.groups[layerOf(op)].appendChild(opElement(op))
    const pv = previewOps().filter((o) => o.page === i)
    for (const op of pv) {
      const el = opElement(op)
      el.classList.add('preview')
      ov.groups[layerOf(op)].appendChild(el)
      if (op.kind === 'erase' || op.kind === 'highlight') ov.groups[2].appendChild(outline(op, 'pdf-drag'))
    }
    if (editing && selected != null) {
      const op = list.find((o) => o.id === selected)
      if (op) ov.groups[2].appendChild(outline(op, 'pdf-selection'))
    }
  }
  function renderAll() {
    for (const i of overlays.keys()) renderPage(i)
  }
  const dirtyPages = new Set<number>()
  let renderRaf = 0
  function renderSoon(i: number) {
    dirtyPages.add(i)
    if (renderRaf) return
    renderRaf = requestAnimationFrame(() => {
      renderRaf = 0
      for (const p of dirtyPages) renderPage(p)
      dirtyPages.clear()
    })
  }

  // ------------------------------------------------------------ page geometry
  function pointAt(ov: Overlay, e: PointerEvent): Pt {
    const r = ov.ink.getBoundingClientRect()
    const vx = ((e.clientX - r.left) * ov.W) / r.width
    const vy = ((e.clientY - r.top) * ov.H) / r.height
    const [x, y] = ov.vp.convertToPdfPoint(vx, vy)
    return { x, y, vx, vy, cx: e.clientX, cy: e.clientY }
  }
  /** Page units per screen pixel. */
  const unitsPerPx = (ov: Overlay) => ov.W / Math.max(1, ov.ink.getBoundingClientRect().width)

  /** Screen-aligned rectangle (viewport units) to a box in page space. */
  function vrectToBox(ov: Overlay, x0: number, y0: number, x1: number, y1: number): Box {
    const l = Math.min(x0, x1)
    const r = Math.max(x0, x1)
    const t = Math.min(y0, y1)
    const b = Math.max(y0, y1)
    const [ax, ay] = ov.vp.convertToPdfPoint(l, b)
    const [bx, by] = ov.vp.convertToPdfPoint(r, b)
    const [cx, cy] = ov.vp.convertToPdfPoint(l, t)
    return { x: ax, y: ay, w: Math.hypot(bx - ax, by - ay), h: Math.hypot(cx - ax, cy - ay), angle: Math.atan2(by - ay, bx - ax) }
  }

  /** Direction of "right" on screen, in page space. */
  function uprightAngle(ov: Overlay): number {
    const [ax, ay] = ov.vp.convertToPdfPoint(0, 0)
    const [bx, by] = ov.vp.convertToPdfPoint(1, 0)
    return Math.atan2(by - ay, bx - ax)
  }

  function padBox(b: Box, p: number): Box {
    const c = Math.cos(b.angle)
    const s = Math.sin(b.angle)
    return { x: b.x - p * c + p * s, y: b.y - p * s - p * c, w: b.w + 2 * p, h: b.h + 2 * p, angle: b.angle }
  }

  const textCache = new Map<number, Promise<TextPiece[]>>()
  function textPieces(i: number): Promise<TextPiece[]> {
    let p = textCache.get(i)
    if (!p) {
      p = (async () => {
        const page = await doc.getPage(i + 1)
        const vp = page.getViewport({ scale: 1 })
        const content = await page.getTextContent()
        const styles = (content as any).styles ?? {}
        const out: TextPiece[] = []
        for (const it of content.items as any[]) {
          if (!it.str || !it.str.trim() || !(it.width > 0)) continue
          const t = it.transform as number[]
          const angle = Math.atan2(t[1], t[0])
          const size = it.height > 0 ? it.height : Math.hypot(t[2], t[3])
          if (!(size > 0)) continue
          const c = Math.cos(angle)
          const s = Math.sin(angle)
          const box: Box = { x: t[4] + 0.24 * size * s, y: t[5] - 0.24 * size * c, w: it.width, h: size * 1.18, angle }
          const q = boxCorners(box)
          let x0 = Infinity
          let y0 = Infinity
          let x1 = -Infinity
          let y1 = -Infinity
          for (let k = 0; k < 8; k += 2) {
            const [vx, vy] = vp.convertToViewportPoint(q[k], q[k + 1])
            x0 = Math.min(x0, vx)
            x1 = Math.max(x1, vx)
            y0 = Math.min(y0, vy)
            y1 = Math.max(y1, vy)
          }
          const [ax, ay] = vp.convertToViewportPoint(t[4], t[5])
          const [bx, by] = vp.convertToViewportPoint(t[4] + c, t[5] + s)
          const horizontal = bx - ax > 0 && Math.abs(by - ay) < 0.25 * (bx - ax)
          out.push({ str: it.str, box, vr: [x0, y0, x1, y1], horizontal, ox: t[4], oy: t[5], angle, size, family: styles[it.fontName]?.fontFamily || 'sans-serif' })
        }
        return out
      })().catch(() => [])
      textCache.set(i, p)
    }
    return p
  }

  async function pieceAt(i: number, x: number, y: number, pad: number): Promise<TextPiece | null> {
    let best: TextPiece | null = null
    for (const t of await textPieces(i)) {
      if (!inBox(t.box, x, y, pad)) continue
      if (!best || t.box.w * t.box.h < best.box.w * best.box.h) best = t
    }
    return best
  }

  /**
   * The word of `piece` under a point. PDF.js often returns a whole line as one
   * piece; the word positions are estimated by measuring the text in a similar font.
   */
  let measurer: CanvasRenderingContext2D | null = null
  function wordAt(piece: TextPiece, x: number, y: number): Box {
    const words = [...piece.str.matchAll(/\S+/g)]
    if (words.length < 2) return piece.box
    measurer ??= document.createElement('canvas').getContext('2d')
    if (!measurer) return piece.box
    measurer.font = `100px ${piece.family}`
    const full = measurer.measureText(piece.str).width
    if (!(full > 0)) return piece.box
    const k = piece.box.w / full
    const c = Math.cos(piece.angle)
    const s = Math.sin(piece.angle)
    const u = (x - piece.ox) * c + (y - piece.oy) * s
    let best: { a: number; b: number; d: number } | null = null
    for (const m of words) {
      const a = measurer.measureText(piece.str.slice(0, m.index)).width * k
      const b = measurer.measureText(piece.str.slice(0, m.index! + m[0].length)).width * k
      const d = u < a ? a - u : u > b ? u - b : 0
      if (!best || d < best.d) best = { a, b, d }
    }
    const { a, b } = best!
    return { ...piece.box, x: piece.box.x + a * c, y: piece.box.y + a * s, w: b - a }
  }

  /** The run of pieces on the same baseline around `piece`: usually the whole line. */
  async function lineAround(i: number, piece: TextPiece): Promise<TextPiece> {
    const all = (await textPieces(i)).filter((t) => Math.abs(t.angle - piece.angle) < 0.02 && Math.abs(t.size - piece.size) < piece.size * 0.3)
    const c = Math.cos(piece.angle)
    const s = Math.sin(piece.angle)
    // Position of each piece along and across the baseline of `piece`.
    const along = (t: TextPiece) => (t.ox - piece.ox) * c + (t.oy - piece.oy) * s
    const across = (t: TextPiece) => -(t.ox - piece.ox) * s + (t.oy - piece.oy) * c
    const same = all.filter((t) => Math.abs(across(t)) < piece.size * 0.2).sort((a, b) => along(a) - along(b))
    let k = same.indexOf(piece)
    if (k < 0) return piece
    let lo = k
    let hi = k
    const gap = (a: TextPiece, b: TextPiece) => along(b) - (along(a) + a.box.w)
    while (lo > 0 && gap(same[lo - 1], same[lo]) < piece.size * 0.9) lo--
    while (hi < same.length - 1 && gap(same[hi], same[hi + 1]) < piece.size * 0.9) hi++
    if (lo === hi) return piece
    let str = ''
    for (k = lo; k <= hi; k++) {
      if (k > lo && gap(same[k - 1], same[k]) > piece.size * 0.15 && !/\s$/.test(str) && !/^\s/.test(same[k].str)) str += ' '
      str += same[k].str
    }
    const first = same[lo]
    const w = along(same[hi]) + same[hi].box.w - along(first)
    return { ...first, str, box: { ...first.box, w } }
  }

  /** Paper colour around an area, read from the rendered page, so covers blend in. */
  function paperColor(i: number, vr: [number, number, number, number]): Rgb {
    try {
      const ov = overlays.get(i)!
      const canvas = viewer.getPageView(i)?.div?.querySelector('.canvasWrapper canvas') as HTMLCanvasElement | null
      if (!canvas || !canvas.width) return [1, 1, 1]
      const c2 = canvas.getContext('2d')!
      const kx = canvas.width / ov.W
      const ky = canvas.height / ov.H
      const d = 2.5
      const [x0, y0, x1, y1] = vr
      const xs = [x0 - d, (x0 + x1) / 2, x1 + d]
      const ys = [y0 - d, (y0 + y1) / 2, y1 + d]
      const buckets = new Map<string, number[][]>()
      for (const x of xs)
        for (const y of ys) {
          if (x === xs[1] && y === ys[1]) continue
          const px = Math.max(0, Math.min(canvas.width - 1, Math.round(x * kx)))
          const py = Math.max(0, Math.min(canvas.height - 1, Math.round(y * ky)))
          const [r, g, b] = c2.getImageData(px, py, 1, 1).data
          const key = `${r >> 4},${g >> 4},${b >> 4}`
          if (!buckets.has(key)) buckets.set(key, [])
          buckets.get(key)!.push([r, g, b])
        }
      let best: number[][] = []
      for (const v of buckets.values()) {
        const lum = (q: number[][]) => q[0][0] + q[0][1] + q[0][2]
        if (v.length > best.length || (v.length === best.length && lum(v) > lum(best))) best = v
      }
      if (!best.length) return [1, 1, 1]
      const avg = [0, 1, 2].map((k) => best.reduce((s, q) => s + q[k], 0) / best.length / 255)
      return avg as Rgb
    } catch {
      return [1, 1, 1]
    }
  }

  function boxVr(i: number, b: Box): [number, number, number, number] {
    const ov = overlays.get(i)!
    const q = boxCorners(b)
    let x0 = Infinity
    let y0 = Infinity
    let x1 = -Infinity
    let y1 = -Infinity
    for (let k = 0; k < 8; k += 2) {
      const [vx, vy] = ov.vp.convertToViewportPoint(q[k], q[k + 1])
      x0 = Math.min(x0, vx)
      x1 = Math.max(x1, vx)
      y0 = Math.min(y0, vy)
      y1 = Math.max(y1, vy)
    }
    return [x0, y0, x1, y1]
  }

  // ------------------------------------------------------------ changes, undo, saving
  async function persist() {
    try {
      await saveMarkups(opsKey(ctx.docKey), { v: 1, ops })
      saveState = 'saved'
    } catch (e) {
      console.error(e)
      if (saveState !== 'error') toast('Your edits could not be saved on this iPhone. Storage may be full.', 5000)
      saveState = 'error'
    }
    updateStatus()
  }
  function commit(next: PdfOp[]) {
    undoStack.push(ops)
    if (undoStack.length > 200) undoStack.shift()
    redoStack = []
    ops = next
    afterChange()
    persist()
  }
  type NewOp = PdfOp extends infer T ? (T extends PdfOp ? Omit<T, 'id'> : never) : never
  function add(...list: NewOp[]) {
    if (!list.length) return
    commit([...ops, ...list.map((o) => ({ ...o, id: nextId++ }) as PdfOp)])
  }
  function undo() {
    const prev = undoStack.pop()
    if (!prev) return
    redoStack.push(ops)
    ops = prev
    selected = null
    afterChange()
    persist()
  }
  function redo() {
    const next = redoStack.pop()
    if (!next) return
    undoStack.push(ops)
    ops = next
    afterChange()
    persist()
  }
  function afterChange() {
    if (selected != null && !ops.some((o) => o.id === selected)) selected = null
    renderAll()
    renderToolRow()
    updateStatus()
  }
  function updateStatus() {
    undoBtn.disabled = !undoStack.length
    redoBtn.disabled = !redoStack.length
    subtitle.textContent = ops.length
      ? `${ops.length} edit${ops.length === 1 ? '' : 's'} · ${saveState === 'saved' ? 'saved' : 'not saved'}`
      : `${pageCount} page${pageCount === 1 ? '' : 's'}`
  }

  // ------------------------------------------------------------ pointer input on the pages
  interface Act {
    page: number
    pointerId: number
    start: Pt
    cur: Pt
    moved: boolean
    pts?: number[]
    moveId?: number
  }
  let act: Act | null = null

  function previewOps(): PdfOp[] {
    if (!act) return []
    const ov = overlays.get(act.page)
    if (!ov) return []
    const base = { id: -1, page: act.page, color: colors[tool] ?? PDF_COLORS[0].rgb }
    const { start: a, cur: b } = act
    switch (tool) {
      case 'pen':
        return act.pts && act.pts.length >= 2 ? [{ ...base, kind: 'pen', pts: act.pts, width: SIZES[sizeStep].pen }] : []
      case 'frame':
        return act.moved ? [{ ...base, kind: 'frame', ...vrectToBox(ov, a.vx, a.vy, b.vx, b.vy), width: SIZES[sizeStep].frame }] : []
      case 'erase':
        return act.moved ? [{ ...base, color: [1, 1, 1], kind: 'erase', ...vrectToBox(ov, a.vx, a.vy, b.vx, b.vy) }] : []
      case 'highlight':
        return act.moved ? [{ ...base, kind: 'highlight', ...vrectToBox(ov, a.vx, a.vy, b.vx, b.vy) }] : []
      case 'underline':
        return act.moved ? [{ ...base, kind: 'underline', pts: [a.x, a.y, b.x, b.y], width: SIZES[sizeStep].under }] : []
      default:
        return []
    }
  }

  function cancelAct() {
    if (!act) return
    const p = act.page
    act = null
    moving = null
    renderSoon(p)
  }

  function hitTest(i: number, x: number, y: number, tol: number): PdfOp | null {
    const list = ops.filter((o) => o.page === i).sort((a, b) => layerOf(b) - layerOf(a))
    // Later edits sit on top: search from the end within each layer.
    let best: PdfOp | null = null
    let bestD = tol
    for (let k = list.length - 1; k >= 0; k--) {
      const d = opDistance(list[k], x, y)
      if (d < bestD) {
        bestD = d
        best = list[k]
        if (d === 0) break
      }
    }
    return best
  }

  function onDown(ov: Overlay, e: PointerEvent) {
    if (!editing || tool === 'hand') return
    if (act) {
      // A second finger means scroll or zoom: drop the shape in progress.
      cancelAct()
      return
    }
    e.preventDefault()
    try {
      ov.ink.setPointerCapture(e.pointerId)
    } catch {}
    const p = pointAt(ov, e)
    act = { page: ov.page, pointerId: e.pointerId, start: p, cur: p, moved: false, pts: tool === 'pen' ? [p.x, p.y] : undefined }
    if (tool === 'select') {
      const hit = hitTest(ov.page, p.x, p.y, 16 * unitsPerPx(ov))
      selected = hit?.id ?? null
      if (hit) act.moveId = hit.id
      renderAll()
      renderToolRow()
      updateHint()
    }
  }

  function onMove(ov: Overlay, e: PointerEvent) {
    if (!act || e.pointerId !== act.pointerId || ov.page !== act.page) return
    const p = pointAt(ov, e)
    if (!act.moved && Math.hypot(p.cx - act.start.cx, p.cy - act.start.cy) > 6) act.moved = true
    if (tool === 'pen' && act.pts) {
      const n = act.pts.length
      if (Math.hypot(p.x - act.pts[n - 2], p.y - act.pts[n - 1]) / unitsPerPx(ov) > 1.5) act.pts.push(p.x, p.y)
    }
    act.cur = p
    if (tool === 'select' && act.moveId != null && act.moved) moving = { id: act.moveId, dx: p.x - act.start.x, dy: p.y - act.start.y }
    renderSoon(act.page)
  }

  function onUp(e: PointerEvent) {
    if (!act || e.pointerId !== act.pointerId) return
    const a = act
    act = null
    moving = null
    finish(a).catch((err) => {
      console.error(err)
      renderPage(a.page)
    })
  }

  async function finish(a: Act) {
    const ov = overlays.get(a.page)!
    const i = a.page
    const color = colors[tool] ?? PDF_COLORS[0].rgb
    const upp = unitsPerPx(ov)
    const { start: s, cur: c } = a
    switch (tool) {
      case 'pen':
        if (a.pts && a.pts.length >= 2) add({ kind: 'pen', page: i, color, pts: a.pts, width: SIZES[sizeStep].pen })
        break
      case 'frame': {
        const b = vrectToBox(ov, s.vx, s.vy, c.vx, c.vy)
        if (b.w > 4 * upp && b.h > 4 * upp) add({ kind: 'frame', page: i, color, ...b, width: SIZES[sizeStep].frame })
        break
      }
      case 'erase': {
        if (a.moved) {
          const b = vrectToBox(ov, s.vx, s.vy, c.vx, c.vy)
          if (b.w > 2 * upp && b.h > 2 * upp) add({ kind: 'erase', page: i, color: paperColor(i, [Math.min(s.vx, c.vx), Math.min(s.vy, c.vy), Math.max(s.vx, c.vx), Math.max(s.vy, c.vy)]), ...b })
        } else {
          const piece = await pieceAt(i, s.x, s.y, 3 * upp)
          if (!piece) {
            toast('No text right here. Drag over an area to cover it.')
            break
          }
          const b = padBox(wordAt(piece, s.x, s.y), Math.max(0.6, piece.size * 0.05))
          add({ kind: 'erase', page: i, color: paperColor(i, boxVr(i, b)), ...b })
        }
        break
      }
      case 'edittext': {
        const piece = await pieceAt(i, s.x, s.y, 3 * upp)
        if (!piece) {
          toast('Tap directly on a line of text.')
          break
        }
        const line = await lineAround(i, piece)
        const text = await promptDialog('Edit text', { value: line.str, okLabel: 'Replace', label: 'Leave empty to remove the text.' })
        if (text == null) break
        const b = padBox(line.box, Math.max(0.6, line.size * 0.05))
        const cover: NewOp = { kind: 'erase', page: i, color: paperColor(i, boxVr(i, b)), ...b }
        if (!text.trim()) add(cover)
        else add(cover, { kind: 'text', page: i, color: colors.edittext ?? PDF_COLORS[0].rgb, x: line.ox, y: line.oy, angle: line.angle, size: Math.round(line.size * 10) / 10, text: text.trim() })
        break
      }
      case 'text': {
        const size = SIZES[sizeStep].text
        const text = await promptDialog('Add text', { placeholder: 'Type your text', okLabel: 'Add', multiline: true })
        if (!text || !text.trim()) break
        const angle = uprightAngle(ov)
        // The tap marks the top-left corner of the text.
        add({ kind: 'text', page: i, color, x: s.x + Math.sin(angle) * size * 0.85, y: s.y - Math.cos(angle) * size * 0.85, angle, size, text: text.replace(/\s+$/, '') })
        break
      }
      case 'highlight':
      case 'underline':
        add(...(await markText(i, a)))
        break
      case 'select':
        if (a.moveId != null && a.moved) {
          const dx = c.x - s.x
          const dy = c.y - s.y
          commit(ops.map((o) => (o.id === a.moveId ? translateOp(o, dx, dy) : o)))
        } else renderPage(i)
        break
    }
    renderSoon(i)
  }

  /** Highlights or underlines that follow the lines of text crossed by a drag. */
  async function markText(i: number, a: Act): Promise<NewOp[]> {
    const ov = overlays.get(i)!
    const color = colors[tool] ?? PDF_COLORS[4].rgb
    const width = SIZES[sizeStep].under
    const { start: s, cur: c } = a
    const pieces = (await textPieces(i)).filter((t) => t.horizontal)
    let hits: TextPiece[]
    if (!a.moved) hits = pieces.filter((t) => s.vx >= t.vr[0] - 1 && s.vx <= t.vr[2] + 1 && s.vy >= t.vr[1] - 1 && s.vy <= t.vr[3] + 1)
    else {
      const r = [Math.min(s.vx, c.vx), Math.min(s.vy, c.vy) - 2, Math.max(s.vx, c.vx), Math.max(s.vy, c.vy) + 2]
      hits = pieces.filter((t) => t.vr[0] < r[2] && t.vr[2] > r[0] && t.vr[1] < r[3] && t.vr[3] > r[1])
    }
    const out: NewOp[] = []
    const mark = (x0: number, y0: number, x1: number, y1: number) => {
      if (x1 - x0 < 0.5) return
      if (tool === 'highlight') out.push({ kind: 'highlight', page: i, color, ...vrectToBox(ov, x0, y0, x1, y1) })
      else {
        const y = y1 - (y1 - y0) * 0.12
        const [ax, ay] = ov.vp.convertToPdfPoint(x0, y)
        const [bx, by] = ov.vp.convertToPdfPoint(x1, y)
        out.push({ kind: 'underline', page: i, color, pts: [ax, ay, bx, by], width })
      }
    }
    if (!hits.length) {
      if (!a.moved) {
        toast('Drag across the text.')
        return []
      }
      // No text found (a scan, for example): mark the area itself.
      if (tool === 'highlight') {
        const minH = 10
        const cy = (s.vy + c.vy) / 2
        const hh = Math.max(Math.abs(c.vy - s.vy), minH) / 2
        mark(Math.min(s.vx, c.vx), cy - hh, Math.max(s.vx, c.vx), cy + hh)
      } else out.push({ kind: 'underline', page: i, color, pts: [s.x, s.y, c.x, c.y], width })
      return out
    }
    // Group the pieces into lines, top to bottom.
    hits.sort((p, q) => (p.vr[1] + p.vr[3]) / 2 - (q.vr[1] + q.vr[3]) / 2)
    const lines: { x0: number; y0: number; x1: number; y1: number }[] = []
    for (const t of hits) {
      const cy = (t.vr[1] + t.vr[3]) / 2
      const l = lines[lines.length - 1]
      if (l && Math.abs(cy - (l.y0 + l.y1) / 2) < (l.y1 - l.y0) * 0.5) {
        l.x0 = Math.min(l.x0, t.vr[0])
        l.x1 = Math.max(l.x1, t.vr[2])
        l.y0 = Math.min(l.y0, t.vr[1])
        l.y1 = Math.max(l.y1, t.vr[3])
      } else lines.push({ x0: t.vr[0], y0: t.vr[1], x1: t.vr[2], y1: t.vr[3] })
    }
    if (!a.moved) {
      for (const l of lines) mark(l.x0, l.y0, l.x1, l.y1)
      return out
    }
    // Like a text selection: from the start point to the end point, in reading order.
    const [top, bot] = s.vy <= c.vy ? [s, c] : [c, s]
    if (lines.length === 1) {
      const l = lines[0]
      mark(Math.max(l.x0, Math.min(s.vx, c.vx)), l.y0, Math.min(l.x1, Math.max(s.vx, c.vx)), l.y1)
    } else
      lines.forEach((l, k) => {
        const x0 = k === 0 ? Math.max(l.x0, top.vx) : l.x0
        const x1 = k === lines.length - 1 ? Math.min(l.x1, bot.vx) : l.x1
        mark(x0, l.y0, x1, l.y1)
      })
    return out
  }

  // ------------------------------------------------------------ two-finger scroll and zoom, double tap
  let pinch: { dist: number; scale: number; cx: number; cy: number } | null = null
  let raf = 0
  let lastTap = { t: 0, x: 0, y: 0 }
  const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)
  const mid = (t: TouchList) => [(t[0].clientX + t[1].clientX) / 2, (t[0].clientY + t[1].clientY) / 2]

  container.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2) {
        cancelAct()
        const [cx, cy] = mid(e.touches)
        pinch = { dist: dist(e.touches), scale: viewer.currentScale, cx, cy }
        e.preventDefault()
      }
    },
    { passive: false },
  )
  container.addEventListener(
    'touchmove',
    (e) => {
      if (!pinch || e.touches.length !== 2) return
      e.preventDefault()
      const [cx, cy] = mid(e.touches)
      // Two fingers also scroll, which matters while a drawing tool holds one-finger moves.
      container.scrollLeft -= cx - pinch.cx
      container.scrollTop -= cy - pinch.cy
      pinch.cx = cx
      pinch.cy = cy
      const target = Math.min(12, Math.max(0.1, (pinch.scale * dist(e.touches)) / pinch.dist))
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const factor = target / viewer.currentScale
        if (Math.abs(factor - 1) > 0.012) {
          fitted = false
          viewer.updateScale({ scaleFactor: factor, origin: [cx, cy], drawingDelay: 350 })
        }
      })
    },
    { passive: false },
  )
  container.addEventListener('touchend', (e) => {
    if (pinch) {
      if (e.touches.length < 2) pinch = null
      return
    }
    if (editing && tool !== 'hand') return
    if (e.changedTouches.length !== 1 || e.touches.length) return
    const t = e.changedTouches[0]
    const now = performance.now()
    if (now - lastTap.t < 320 && Math.hypot(t.clientX - lastTap.x, t.clientY - lastTap.y) < 30) {
      e.preventDefault()
      if (fitted) {
        fitted = false
        viewer.updateScale({ scaleFactor: 2.5, origin: [t.clientX, t.clientY], drawingDelay: 0 })
      } else {
        fitted = true
        viewer.currentScaleValue = 'page-width'
      }
      lastTap.t = 0
    } else lastTap = { t: now, x: t.clientX, y: t.clientY }
  })

  const onResize = () => {
    // PDF.js cannot lay out a page that is not on screen (another view is in front).
    if (fitted && container.offsetParent) viewer.currentScaleValue = 'page-width'
  }
  window.addEventListener('resize', onResize)

  // ------------------------------------------------------------ edit mode and toolbar
  function setEditing(on: boolean) {
    editing = on
    act = null
    selected = null
    editLabel.textContent = on ? 'Done' : 'Edit'
    clear(editIcon)
    editIcon.appendChild(icon(on ? 'check' : 'pencil', 17))
    editBtn.classList.toggle('on', on)
    bottom.hidden = !on
    fabs.hidden = !on
    setTool(on ? tool : 'hand', true)
    if (on) for (let i = 0; i < pageCount; i++) if (i < 4) textPieces(i)
    requestAnimationFrame(onResize)
  }

  function setTool(t: Tool, keepSelection = false) {
    tool = t
    if (!keepSelection) selected = null
    container.classList.toggle('pdf-drawing', editing && tool !== 'hand')
    renderToolRow()
    updateHint()
    renderAll()
  }

  let hintTimer = 0
  function updateHint() {
    hint.hidden = !editing
    if (!editing) return
    if (tool === 'select' && selected != null) hint.textContent = 'Drag to move it, or use the buttons below'
    else hint.textContent = TOOLS.find((x) => x.id === tool)!.hint
    // The hint covers the top of the page: let it fade once read.
    hint.classList.remove('faded')
    clearTimeout(hintTimer)
    hintTimer = window.setTimeout(() => hint.classList.add('faded'), 4000)
  }

  function chip(label: string, iconName: string | null, onClick: () => void, opts: { on?: boolean; plain?: boolean; el?: Node; danger?: boolean } = {}) {
    return h(
      'button',
      { class: `tool${opts.on ? ' on' : ''}${opts.plain ? ' plain' : ''}${opts.danger ? ' danger' : ''}`, type: 'button', onclick: onClick },
      opts.el ?? (iconName ? icon(iconName, 20) : null),
      label,
    )
  }

  function renderToolRow() {
    clear(toolRow)
    if (!editing) return
    const sel = selected != null ? ops.find((o) => o.id === selected) : undefined
    if (sel) {
      toolRow.appendChild(chip('Delete', 'trash', () => commit(ops.filter((o) => o.id !== sel.id)), { plain: true, danger: true }))
      if (sel.kind === 'text') toolRow.appendChild(chip('Change text', 'textedit', () => editTextOp(sel), { plain: true }))
      if (sel.kind !== 'erase') toolRow.appendChild(chip('Color', null, pickColor, { plain: true, el: h('span', { class: 'swatch', style: { background: css(sel.color) } }) }))
      toolRow.appendChild(chip('Done', 'check', () => setTool('select'), { plain: true }))
      toolRow.appendChild(h('span', { class: 'tool-sep' }))
    }
    for (const t of TOOLS) toolRow.appendChild(chip(t.label, t.icon, () => setTool(t.id), { on: tool === t.id }))
    if (!sel && (COLORED.includes(tool) || SIZED.includes(tool))) toolRow.appendChild(h('span', { class: 'tool-sep' }))
    if (!sel && COLORED.includes(tool)) toolRow.appendChild(chip('Color', null, pickColor, { plain: true, el: h('span', { class: 'swatch', style: { background: css(colors[tool]!) } }) }))
    if (!sel && SIZED.includes(tool)) toolRow.appendChild(chip(`Size: ${SIZES[sizeStep].label}`, 'text', pickSize, { plain: true }))
    // Keep the active tool in view.
    requestAnimationFrame(() => toolRow.querySelector('.tool.on')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
  }

  async function editTextOp(op: Extract<PdfOp, { kind: 'text' }>) {
    const text = await promptDialog('Change text', { value: op.text, okLabel: 'Save', multiline: true })
    if (text == null) return
    if (!text.trim()) commit(ops.filter((o) => o.id !== op.id))
    else commit(ops.map((o) => (o.id === op.id ? { ...op, text: text.replace(/\s+$/, '') } : o)))
  }

  function pickColor() {
    const sel = selected != null ? ops.find((o) => o.id === selected) : undefined
    const current = sel ? sel.color : colors[tool]
    const grid = h('div', { class: 'color-grid' })
    const s = sheet('Color', grid)
    for (const c of PDF_COLORS) {
      const on = !!current && c.rgb.every((v, k) => Math.abs(v - current[k]) < 0.01)
      grid.appendChild(
        h(
          'button',
          {
            class: `color-cell${on ? ' on' : ''}`,
            type: 'button',
            onclick: () => {
              s.close()
              if (sel) commit(ops.map((o) => (o.id === sel.id ? { ...o, color: c.rgb } : o)))
              else {
                colors[tool] = c.rgb
                setSetting('pdf.colors', colors).catch(() => {})
                renderToolRow()
              }
            },
          },
          h('i', { style: { background: css(c.rgb) } }),
          c.name,
        ),
      )
    }
  }

  function pickSize() {
    actionSheet(
      'Size',
      SIZES.map((st, k) => ({
        label: st.label,
        icon: k === sizeStep ? 'check' : 'text',
        hint: `Text ${st.text} pt · lines ${st.pen} pt`,
        action: () => {
          sizeStep = k
          setSetting('pdf.size', k).catch(() => {})
          renderToolRow()
        },
      })),
    )
  }

  // ------------------------------------------------------------ saving and page tools
  async function saveEdited() {
    if (!ops.length) {
      toast('Tap Edit and make some changes first.')
      return
    }
    if (!ops.some((o) => o.kind === 'erase')) return exportEdited(false)
    const s = sheet(
      'Save PDF',
      h(
        'div',
        { class: 'dialog' },
        h('p', { class: 'muted' }, 'Some text is erased. It is covered on the page, but a covered text can still be found by copying or searching the file.'),
        h(
          'div',
          { class: 'dialog-actions stack' },
          h('button', { class: 'btn primary', type: 'button', onclick: () => (s.close(), exportEdited(true)) }, 'Remove erased text for good'),
          h('button', { class: 'btn ghost', type: 'button', onclick: () => (s.close(), exportEdited(false)) }, 'Just cover it'),
        ),
        h('p', { class: 'muted small' }, 'Removing for good turns the pages with erased text into images. Other pages stay sharp and searchable.'),
      ),
    )
  }

  async function exportEdited(removeErased: boolean) {
    const b = busy('Creating PDF')
    try {
      const { buildPdf } = await import('../pdf/build')
      const bytes = new Uint8Array(await blob.arrayBuffer())
      const out = await buildPdf([{ name, bytes, ops, password }], { removeErased, progress: (l) => b.set(`Creating PDF · ${l}`) })
      const outName = `${stem} - edited.pdf`
      await addFile(out, outName, { replaceSameName: true }).catch(() => {})
      b.done()
      offerFile(out, outName, 'A copy is also kept in LimeCAD under Recent. Your edits stay editable here.')
    } catch (e: any) {
      console.error(e)
      b.done()
      toast(`The PDF could not be created. ${e?.message ?? ''}`.trim(), 6000)
    }
  }

  async function extractPages() {
    const { openExtractSheet } = await import('./pdftools')
    openExtractSheet({ doc, blob, name, ops, password })
  }

  async function mergeWith() {
    const { openMergeSheet } = await import('./pdftools')
    openMergeSheet([{ name, blob, docKey: ctx.docKey, password }])
  }

  function menu() {
    actionSheet(name, [
      {
        label: 'Save PDF with my edits',
        icon: 'save',
        hint: ops.length ? `${ops.length} edit${ops.length === 1 ? '' : 's'} · creates a new PDF` : 'Tap Edit first to change the PDF',
        action: saveEdited,
      },
      { label: 'Extract pages', icon: 'pages', hint: 'Make a new PDF from some of the pages', action: extractPages },
      { label: 'Merge with other PDFs', icon: 'merge', hint: 'Combine this PDF with others into one', action: mergeWith },
      { label: 'Share the original file', icon: 'share', action: () => shareFiles([{ blob, name }]) },
      ...(ops.length
        ? [
            {
              label: 'Remove all my edits',
              icon: 'trash',
              danger: true,
              action: async () => {
                if (await confirmDialog('Remove all edits?', `All ${ops.length} edits on this PDF will be removed. The original file is not affected.`, 'Remove', true)) commit([])
              },
            },
          ]
        : []),
    ])
  }

  // ------------------------------------------------------------ layout
  const el = h(
    'div',
    { class: 'view pdf-view' },
    h('header', { class: 'topbar' }, iconButton('back', 'Back', goBack), h('div', { class: 'topbar-title' }, h('strong', null, name), subtitle), editBtn, iconButton('more', 'Save, extract, merge', menu)),
    h('div', { class: 'pdf-stage' }, container, pill, hint, fabs),
    bottom,
  )
  updateStatus()
  if (protectedDoc) editBtn.title = 'Password-protected PDFs are saved as images when edited.'

  let attached = false
  return {
    el,
    onShow() {
      // The viewer measures its container, so attach the document once it is in the page.
      if (!attached) {
        attached = true
        viewer.setDocument(doc)
        linkService.setDocument(doc, null)
        showPill()
        if (ops.length) toast(`Your ${ops.length} earlier edit${ops.length === 1 ? ' is' : 's are'} back.`)
      } else onResize()
    },
    destroy() {
      window.removeEventListener('resize', onResize)
      observer.disconnect()
      cancelAnimationFrame(raf)
      cancelAnimationFrame(attachRaf)
      cancelAnimationFrame(renderRaf)
      clearTimeout(pillTimer)
      clearTimeout(hintTimer)
      viewer.cleanup()
      task.destroy()
    },
  }
}
