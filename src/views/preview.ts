import { goBack, type View } from '../nav'
import { formatBytes, h, iconButton } from '../ui/dom'
import { shareFiles } from '../util/share'

/** Simple viewers for images (pinch to zoom) and plain text. */
export async function createPreviewView(blob: Blob, name: string, kind: 'image' | 'text'): Promise<View> {
  const cleanup: (() => void)[] = []
  let stage: HTMLElement

  if (kind === 'text') {
    const LIMIT = 1_500_000
    const text = await blob.slice(0, LIMIT).text()
    stage = h('div', { class: 'text-stage' }, h('pre', null, text + (blob.size > LIMIT ? '\n\n[Preview truncated]' : '')))
  } else {
    const url = URL.createObjectURL(blob)
    cleanup.push(() => URL.revokeObjectURL(url))
    const img = h('img', { alt: name, draggable: false })
    stage = h('div', { class: 'preview-stage' }, img)
    let scale = 1
    let tx = 0
    let ty = 0
    let minScale = 1
    const apply = () => (img.style.transform = `translate(${tx}px, ${ty}px) scale(${scale})`)
    const fit = () => {
      const r = stage.getBoundingClientRect()
      if (!img.naturalWidth || !r.width) return
      minScale = Math.min(r.width / img.naturalWidth, r.height / img.naturalHeight, 1)
      scale = minScale
      tx = (r.width - img.naturalWidth * scale) / 2
      ty = (r.height - img.naturalHeight * scale) / 2
      apply()
    }
    img.addEventListener('load', fit)
    img.src = url
    window.addEventListener('resize', fit)
    cleanup.push(() => window.removeEventListener('resize', fit))

    const pointers = new Map<number, { x: number; y: number }>()
    let last: { cx: number; cy: number; d: number } | null = null
    const state = () => {
      const pts = [...pointers.values()]
      const cx = pts.reduce((s, p) => s + p.x, 0) / pts.length
      const cy = pts.reduce((s, p) => s + p.y, 0) / pts.length
      const d = pts.length > 1 ? Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) : 0
      return { cx, cy, d }
    }
    stage.addEventListener('pointerdown', (e) => {
      stage.setPointerCapture(e.pointerId)
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      last = state()
    })
    stage.addEventListener('pointermove', (e) => {
      if (!pointers.has(e.pointerId) || !last) return
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      const now = state()
      const r = stage.getBoundingClientRect()
      const px = now.cx - r.left
      const py = now.cy - r.top
      if (last.d && now.d) {
        const next = Math.min(20, Math.max(minScale * 0.8, (scale * now.d) / last.d))
        const k = next / scale
        tx = px - (px - tx) * k
        ty = py - (py - ty) * k
        scale = next
      }
      tx += now.cx - last.cx
      ty += now.cy - last.cy
      last = now
      apply()
    })
    const up = (e: PointerEvent) => {
      pointers.delete(e.pointerId)
      last = pointers.size ? state() : null
      if (!pointers.size && scale < minScale) fit()
    }
    stage.addEventListener('pointerup', up)
    stage.addEventListener('pointercancel', up)
  }

  const el = h(
    'div',
    { class: 'view preview-view' },
    h(
      'header',
      { class: 'topbar' },
      iconButton('back', 'Back', goBack),
      h('div', { class: 'topbar-title' }, h('strong', null, name), h('small', null, formatBytes(blob.size))),
      iconButton('share', 'Share or save to Files', () => shareFiles([{ blob, name }])),
    ),
    stage,
  )
  return { el, destroy: () => cleanup.forEach((f) => f()) }
}
