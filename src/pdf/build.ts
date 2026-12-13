// Writes PDFs: the user's edits drawn into the pages, merges, and page extracts.
// Pages are copied as they are (vector, text stays selectable). A page is
// re-drawn as an image only when it must be: the source cannot be rewritten
// (encrypted or unreadable by pdf-lib), or the user asked for erased text to
// be removed for good.
import {
  BlendMode,
  degrees,
  LineCapStyle,
  LineJoinStyle,
  PDFDocument,
  type PDFFont,
  type PDFPage,
  lineTo,
  moveTo,
  popGraphicsState,
  pushGraphicsState,
  rgb,
  setLineCap,
  setLineJoin,
  setLineWidth,
  setStrokingRgbColor,
  StandardFonts,
  stroke,
} from 'pdf-lib'
import { HIGHLIGHT_OPACITY, sortedForDrawing, TEXT_LINE, type PdfOp } from './ops'
import { docParams, pdfjsLib, type PdfJsDoc } from './pdfjs'

export interface PdfSource {
  name: string
  bytes: Uint8Array
  ops: PdfOp[]
  /** Zero-based pages to take, in order. Default: every page. */
  pages?: number[]
  /** Password of a protected PDF, if the user typed one to open it. */
  password?: string
}

export interface BuildOptions {
  /** Re-draw pages that have erased areas as images, so the covered text is really gone. */
  removeErased?: boolean
  progress?: (label: string) => void
}

/** 2×3 affine matrix [a, b, c, d, e, f], as in PDF. */
type Mat = [number, number, number, number, number, number]
const IDENTITY: Mat = [1, 0, 0, 1, 0, 0]

const RASTER_DPI = 150
const RASTER_MAX_PIXELS = 9_000_000

export async function buildPdf(sources: PdfSource[], opts: BuildOptions = {}): Promise<Blob> {
  const out = await PDFDocument.create()
  out.setProducer('LimeCAD')
  out.setCreator('LimeCAD')
  const font = await out.embedFont(StandardFonts.Helvetica)
  const total = sources.reduce((n, s) => n + (s.pages?.length ?? 0), 0)
  let done = 0

  for (const src of sources) {
    let lib: PDFDocument | null = null
    try {
      lib = await PDFDocument.load(src.bytes, { ignoreEncryption: true, updateMetadata: false })
      if (lib.isEncrypted) lib = null
    } catch (e) {
      console.warn('pdf-lib could not read', src.name, e)
      lib = null
    }
    let task: ReturnType<typeof pdfjsLib.getDocument> | null = null
    const pdfjs = async (): Promise<PdfJsDoc> => {
      task ??= pdfjsLib.getDocument({ ...docParams(src.bytes.slice()), password: src.password })
      try {
        return await task.promise
      } catch (e: any) {
        if (e?.name === 'PasswordException') throw new Error(`"${src.name}" is password-protected. Open it in LimeCAD first and save it from there.`)
        throw e
      }
    }

    const count = lib ? lib.getPageCount() : (await pdfjs()).numPages
    const pages = (src.pages ?? Array.from({ length: count }, (_, i) => i)).filter((i) => i >= 0 && i < count)
    const opsOf = (i: number) => src.ops.filter((o) => o.page === i)
    const raster = (i: number) => !lib || (opts.removeErased && opsOf(i).some((o) => o.kind === 'erase'))

    // Copy all vector pages in one go so shared fonts and images are stored once.
    const vector = pages.filter((i) => !raster(i))
    const copied = new Map<number, PDFPage>()
    if (lib && vector.length) {
      const unique = [...new Set(vector)]
      const list = await out.copyPages(lib, unique)
      unique.forEach((i, k) => copied.set(i, list[k]))
    }

    for (const i of pages) {
      done++
      opts.progress?.(`Page ${done}${total ? ` of ${total}` : ''}`)
      const ops = opsOf(i)
      if (!raster(i)) {
        // A page listed twice must be copied twice.
        let page = copied.get(i)!
        if (out.getPages().includes(page)) page = (await out.copyPages(lib!, [i]))[0]
        out.addPage(page)
        if (ops.length) {
          isolate(out, page)
          drawOps(page, ops, IDENTITY, font)
        }
      } else {
        const doc = await pdfjs()
        const { page, m } = await rasterPage(out, doc, i, opts.removeErased ? ops.filter((o) => o.kind === 'erase') : [])
        drawOps(page, opts.removeErased ? ops.filter((o) => o.kind !== 'erase') : ops, m, font)
      }
      // Let the page breathe on long documents.
      if (done % 8 === 0) await new Promise((r) => setTimeout(r, 0))
    }
    await (task as ReturnType<typeof pdfjsLib.getDocument> | null)?.destroy()
  }
  if (!out.getPageCount()) throw new Error('No pages to save.')
  const bytes = await out.save({ useObjectStreams: true })
  return new Blob([bytes as BlobPart], { type: 'application/pdf' })
}

/**
 * Wrap the page's existing content in q/Q so a graphics state it leaves
 * behind (a scale, a clip...) cannot shift what we draw after it.
 */
function isolate(doc: PDFDocument, page: PDFPage) {
  const p = page as any
  p.node.normalize()
  const start = doc.context.register(p.createContentStream(pushGraphicsState()))
  const end = doc.context.register(p.createContentStream(popGraphicsState()))
  p.node.wrapContentStreams(start, end)
}

/** Render a page with PDF.js and place it as an image on a new page of the same size. */
async function rasterPage(out: PDFDocument, doc: PdfJsDoc, index: number, erase: PdfOp[]): Promise<{ page: PDFPage; m: Mat }> {
  const p = await doc.getPage(index + 1)
  const base = p.getViewport({ scale: 1 })
  let k = RASTER_DPI / 72
  if (base.width * base.height * k * k > RASTER_MAX_PIXELS) k = Math.sqrt(RASTER_MAX_PIXELS / (base.width * base.height))
  const vp = p.getViewport({ scale: k })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(vp.width)
  canvas.height = Math.ceil(vp.height)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await p.render({ canvas, canvasContext: ctx, viewport: vp }).promise
  // Paint the covers into the pixels, so nothing remains underneath.
  for (const op of erase) {
    if (op.kind !== 'erase') continue
    ctx.save()
    ctx.transform(...(vp.transform as Mat))
    ctx.translate(op.x, op.y)
    ctx.rotate(op.angle)
    ctx.fillStyle = `rgb(${op.color.map((v) => Math.round(v * 255)).join(',')})`
    ctx.fillRect(0, 0, op.w, op.h)
    ctx.restore()
  }
  const jpg = await new Promise<Blob>((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error('Could not encode the page image.'))), 'image/jpeg', 0.88))
  canvas.width = canvas.height = 0
  const image = await out.embedJpg(new Uint8Array(await jpg.arrayBuffer()))
  const page = out.addPage([base.width, base.height])
  page.drawImage(image, { x: 0, y: 0, width: base.width, height: base.height })
  p.cleanup()
  // Source page space -> new page space: the viewport at scale 1, flipped so y goes up.
  const t = base.transform as Mat
  const m: Mat = [t[0], -t[1], t[2], -t[3], t[4], base.height - t[5]]
  return { page, m }
}

function apply(m: Mat, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]
}

function mapAngle(m: Mat, a: number): number {
  const c = Math.cos(a)
  const s = Math.sin(a)
  return Math.atan2(m[1] * c + m[3] * s, m[0] * c + m[2] * s)
}

const deg = (r: number) => degrees((r * 180) / Math.PI)

/** Keep only characters the standard Helvetica font can write. */
function encodable(font: PDFFont, text: string): string {
  let out = ''
  for (const ch of text) {
    if (ch === '\n') {
      out += ch
      continue
    }
    try {
      font.encodeText(ch)
      out += ch
    } catch {
      out += ch.normalize('NFD').replace(/[̀-ͯ]/g, '') || '?'
    }
  }
  return out.replace(/[^\n\x20-\xff€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ]/g, '?')
}

function drawOps(page: PDFPage, ops: PdfOp[], m: Mat, font: PDFFont) {
  for (const op of sortedForDrawing(ops)) {
    const color = rgb(op.color[0], op.color[1], op.color[2])
    switch (op.kind) {
      case 'erase':
      case 'highlight':
      case 'frame': {
        const [x, y] = apply(m, op.x, op.y)
        const rotate = deg(mapAngle(m, op.angle))
        if (op.kind === 'erase') page.drawRectangle({ x, y, width: op.w, height: op.h, rotate, color, borderWidth: 0 })
        else if (op.kind === 'highlight') page.drawRectangle({ x, y, width: op.w, height: op.h, rotate, color, opacity: HIGHLIGHT_OPACITY, blendMode: BlendMode.Multiply, borderWidth: 0 })
        else page.drawRectangle({ x, y, width: op.w, height: op.h, rotate, borderColor: color, borderWidth: op.width })
        break
      }
      case 'underline': {
        const [x0, y0] = apply(m, op.pts[0], op.pts[1])
        const [x1, y1] = apply(m, op.pts[2], op.pts[3])
        page.drawLine({ start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, thickness: op.width, color, lineCap: LineCapStyle.Round })
        break
      }
      case 'pen': {
        const p = op.pts
        const cmds = [pushGraphicsState(), setStrokingRgbColor(op.color[0], op.color[1], op.color[2]), setLineWidth(op.width), setLineCap(LineCapStyle.Round), setLineJoin(LineJoinStyle.Round)]
        const [sx, sy] = apply(m, p[0], p[1])
        cmds.push(moveTo(sx, sy))
        if (p.length === 2) cmds.push(lineTo(sx + 0.01, sy))
        for (let i = 2; i < p.length; i += 2) {
          const [x, y] = apply(m, p[i], p[i + 1])
          cmds.push(lineTo(x, y))
        }
        cmds.push(stroke(), popGraphicsState())
        page.pushOperators(...cmds)
        break
      }
      case 'text': {
        const [x, y] = apply(m, op.x, op.y)
        const text = encodable(font, op.text)
        if (!text.trim()) break
        page.drawText(text, { x, y, size: op.size, font, color, rotate: deg(mapAngle(m, op.angle)), lineHeight: op.size * TEXT_LINE })
        break
      }
    }
  }
}
