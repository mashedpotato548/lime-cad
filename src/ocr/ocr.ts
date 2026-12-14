// Text recognition for photos and screenshots. Everything runs on the device:
// the Tesseract engine and its English and French models are shipped with the
// app (see scripts/copy-assets.mjs), so no picture ever leaves the phone.
import type { Worker as OcrWorker } from 'tesseract.js'

export type OcrProgress = (label: string) => void

/** Longest side handed to the engine. Bigger photos only cost time and memory. */
const MAX_SIDE = 3200
/** Small pictures are enlarged up to this side: tiny letters read badly. */
const MIN_SIDE = 1500

let workerPromise: Promise<OcrWorker> | null = null
let report: OcrProgress | null = null

// The smallest module that uses a SIMD instruction (same probe as wasm-feature-detect).
const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11,
])

function hasSimd(): boolean {
  try {
    return WebAssembly.validate(SIMD_PROBE)
  } catch {
    return false
  }
}

function startWorker(): Promise<OcrWorker> {
  const assets = new URL('./ocr/', document.baseURI).href
  return import('tesseract.js').then(({ createWorker, OEM }) =>
    createWorker(['eng', 'fra'], OEM.LSTM_ONLY, {
      // A real same-origin worker (not a blob) so the engine finds its .wasm next to it.
      workerBlobURL: false,
      workerPath: `${assets}worker.min.js`,
      corePath: `${assets}${hasSimd() ? 'tesseract-core-simd-lstm.js' : 'tesseract-core-lstm.js'}`,
      langPath: assets,
      gzip: true,
      // The service worker already keeps these files offline; no second copy in IndexedDB.
      cacheMethod: 'none',
      logger: (m: { status: string; progress: number }) => {
        if (!report) return
        if (m.status === 'recognizing text') report(`Reading text ${Math.round(((pass + m.progress) / 2) * 100)}%`)
        else report('Getting the reader ready')
      },
    }),
  )
}

/** True while a picture is being read. */
let busyReading = false
let stopWanted = false

/**
 * Free the engine (about 100 MB of memory). The next read starts it again.
 * If a read is running it finishes first, so its caller always gets an answer.
 */
export function stopOcr() {
  if (busyReading) {
    stopWanted = true
    return
  }
  stopWanted = false
  const p = workerPromise
  workerPromise = null
  p?.then((w) => w.terminate()).catch(() => {})
}

/**
 * Draw the picture on a white canvas at a size the engine likes. Light text on
 * a dark background (dark mode screenshots) is flipped to dark on light, which
 * the engine reads noticeably better.
 */
function prepare(img: HTMLImageElement): HTMLCanvasElement {
  const w = img.naturalWidth
  const h = img.naturalHeight
  if (!w || !h) throw Object.assign(new Error('empty image'), { userMessage: 'This picture has no size, so it cannot be read.' })
  const long = Math.max(w, h)
  let k = 1
  if (long > MAX_SIDE) k = MAX_SIDE / long
  else if (long < MIN_SIDE) k = Math.min(3, MIN_SIDE / long)
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(w * k))
  canvas.height = Math.max(1, Math.round(h * k))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height)

  const data = ctx.getImageData(0, 0, canvas.width, canvas.height)
  const px = data.data
  // Sample about 40 000 pixels to decide whether the picture is mostly dark.
  const step = Math.max(1, Math.floor(px.length / 4 / 40_000)) * 4
  let dark = 0
  let seen = 0
  for (let i = 0; i < px.length; i += step) {
    if (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114 < 110) dark++
    seen++
  }
  if (dark > seen * 0.6) {
    for (let i = 0; i < px.length; i += 4) {
      px[i] = 255 - px[i]
      px[i + 1] = 255 - px[i + 1]
      px[i + 2] = 255 - px[i + 2]
    }
    ctx.putImageData(data, 0, 0)
  }
  return canvas
}

/** Tidy the raw output: no trailing spaces, no runs of empty lines. */
function tidy(text: string): string {
  return text
    .replace(/\r/g, '')
    .split('\n')
    .map((l) => l.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

interface Para {
  /** Top and bottom of the paragraph on the picture. */
  y0: number
  y1: number
  lines: FoundLine[]
}

interface FoundLine {
  text: string
  conf: number
  x0: number
  y0: number
  x1: number
  y1: number
}

type OcrPage = Awaited<ReturnType<OcrWorker['recognize']>>['data']

/** Lines of one reading, grouped in paragraphs, without the obvious noise. */
function paragraphs(page: OcrPage): Para[] {
  const out: Para[] = []
  for (const block of page.blocks ?? []) {
    for (const para of block.paragraphs) {
      const lines: FoundLine[] = []
      for (const line of para.lines) {
        const text = line.text.replace(/\s+$/g, '')
        // Textures and icons come back as low-confidence scraps.
        if (!text.trim() || line.confidence < 25) continue
        lines.push({ text, conf: line.confidence, ...line.bbox })
      }
      if (lines.length) out.push({ y0: Math.min(...lines.map((l) => l.y0)), y1: Math.max(...lines.map((l) => l.y1)), lines })
    }
  }
  return out
}

/** Share of the smaller line covered by the other one, in both directions (0..1). */
function overlap(a: FoundLine, b: FoundLine): number {
  const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)
  const h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)
  if (w <= 0 || h <= 0) return 0
  return (w / Math.min(a.x1 - a.x0, b.x1 - b.x0)) * (h / Math.min(a.y1 - a.y0, b.y1 - b.y0))
}

/**
 * Add to the first reading the lines only the second one found. Each reading
 * misses different lines (one copes with coloured backgrounds, the other with
 * uneven photos), so together they cover more than either alone.
 */
function merge(first: Para[], second: Para[]): Para[] {
  const known = first.flatMap((p) => p.lines)
  const out = [...first]
  for (const para of second) {
    const fresh = para.lines.filter((l) => !known.some((k) => overlap(k, l) > 0.25))
    if (!fresh.length) continue
    const extra: Para = { y0: Math.min(...fresh.map((l) => l.y0)), y1: Math.max(...fresh.map((l) => l.y1)), lines: fresh }
    // Keep the reading order of the first pass; slot the new paragraph in by height.
    const at = out.findIndex((p) => p.y0 > (extra.y0 + extra.y1) / 2)
    out.splice(at < 0 ? out.length : at, 0, extra)
  }
  return out
}

/** Which of the two readings is running, for the progress label. */
let pass = 0

/** Read the text of a loaded image. Returns an empty string when there is none. */
export async function readImageText(img: HTMLImageElement, progress: OcrProgress): Promise<string> {
  report = progress
  pass = 0
  busyReading = true
  progress('Getting the reader ready')
  try {
    const canvas = prepare(img)
    workerPromise ??= startWorker()
    let worker: OcrWorker
    try {
      worker = await workerPromise
    } catch (e) {
      workerPromise = null
      throw e
    }
    const { PSM } = await import('tesseract.js')
    const read = async (thresholding: string) => {
      await worker.setParameters({
        // AUTO finds columns and separate blocks, which screenshots are full of.
        tessedit_pageseg_mode: PSM.AUTO,
        thresholding_method: thresholding,
      } as Parameters<OcrWorker['setParameters']>[0])
      const { data } = await worker.recognize(canvas, {}, { text: false, blocks: true })
      return paragraphs(data)
    }
    progress('Reading text 0%')
    // Local (Sauvola) thresholding first: the global one turns coloured areas,
    // such as chat bubbles, into solid blocks and loses their text.
    const local = await read('2')
    pass = 1
    // Then the global one, which holds up better on photos of paper.
    const global = await read('0')
    const text = merge(local, global)
      .map((p) => p.lines.map((l) => l.text).join('\n'))
      .join('\n\n')
    return tidy(text)
  } finally {
    report = null
    busyReading = false
    if (stopWanted) stopOcr()
  }
}
