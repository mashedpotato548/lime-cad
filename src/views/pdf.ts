import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import { EventBus, PDFLinkService, PDFViewer } from 'pdfjs-dist/legacy/web/pdf_viewer.mjs'
import 'pdfjs-dist/legacy/web/pdf_viewer.css'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import { goBack, type View } from '../nav'
import { h, iconButton, promptDialog } from '../ui/dom'
import { shareFiles } from '../util/share'

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

export async function createPdfView(blob: Blob, name: string): Promise<View> {
  const assets = new URL('./pdfjs/', document.baseURI).href
  const data = new Uint8Array(await blob.arrayBuffer())
  const task = pdfjsLib.getDocument({
    data,
    cMapUrl: `${assets}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
  })
  let cancelled = false
  task.onPassword = async (update: (pw: string) => void, reason: number) => {
    const pw = await promptDialog(reason === 2 ? 'Wrong password' : 'Password required', {
      label: `"${name}" is protected. Enter its password.`,
      type: 'password',
      okLabel: 'Unlock',
    })
    if (pw == null) {
      cancelled = true
      task.destroy()
    } else update(pw)
  }

  let doc: Awaited<typeof task.promise>
  try {
    doc = await task.promise
  } catch (e: any) {
    if (cancelled) throw Object.assign(new Error('cancelled'), { userMessage: 'The PDF was not opened.' })
    throw Object.assign(new Error(e?.message), { userMessage: `"${name}" could not be read. The PDF may be damaged.` })
  }

  const viewerEl = h('div', { class: 'pdfViewer' })
  const container = h('div', { class: 'pdf-container' }, viewerEl)
  const pill = h('div', { class: 'page-pill' }, `1 / ${doc.numPages}`)
  const subtitle = h('small', null, `${doc.numPages} page${doc.numPages === 1 ? '' : 's'}`)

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
    pill.textContent = `${e.pageNumber} / ${doc.numPages}`
    showPill()
  })

  // ---- two-finger pinch zoom and double-tap zoom
  let pinch: { dist: number; scale: number } | null = null
  let raf = 0
  let lastTap = { t: 0, x: 0, y: 0 }
  const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY)

  container.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length === 2) {
        pinch = { dist: dist(e.touches), scale: viewer.currentScale }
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
      const target = Math.min(12, Math.max(0.1, (pinch.scale * dist(e.touches)) / pinch.dist))
      const origin = [(e.touches[0].clientX + e.touches[1].clientX) / 2, (e.touches[0].clientY + e.touches[1].clientY) / 2]
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => {
        const factor = target / viewer.currentScale
        if (Math.abs(factor - 1) > 0.012) {
          fitted = false
          viewer.updateScale({ scaleFactor: factor, origin, drawingDelay: 350 })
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
    if (fitted) viewer.currentScaleValue = 'page-width'
  }
  window.addEventListener('resize', onResize)

  const el = h(
    'div',
    { class: 'view pdf-view' },
    h(
      'header',
      { class: 'topbar' },
      iconButton('back', 'Back', goBack),
      h('div', { class: 'topbar-title' }, h('strong', null, name), subtitle),
      iconButton('share', 'Share or save to Files', () => shareFiles([{ blob, name }])),
    ),
    h('div', { class: 'pdf-stage' }, container, pill),
  )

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
      } else onResize()
    },
    destroy() {
      window.removeEventListener('resize', onResize)
      cancelAnimationFrame(raf)
      clearTimeout(pillTimer)
      viewer.cleanup()
      task.destroy()
    },
  }
}
