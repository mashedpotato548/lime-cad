import { goBack, type View } from '../nav'
import { busy, formatBytes, h, icon, iconButton, sheet, toast } from '../ui/dom'
import { shareFiles } from '../util/share'

/** Put text on the clipboard. Must be called from a tap. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Older WebKit, or the clipboard permission was refused: use a hidden field.
    const ta = h('textarea', { class: 'visually-hidden', readonly: true })
    ta.value = text
    document.body.appendChild(ta)
    ta.select()
    ta.setSelectionRange(0, text.length)
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    ta.remove()
    return ok
  }
}

/** Sheet showing the text found in a picture, ready to copy or share. */
function showTextSheet(text: string) {
  const words = text.split(/\s+/).filter(Boolean).length
  const copyLabel = h('span', null, 'Copy all')
  const copy = h(
    'button',
    {
      class: 'btn primary',
      type: 'button',
      onclick: async () => {
        if (await copyText(text)) {
          copyLabel.textContent = 'Copied'
          toast('Copied. You can paste it anywhere.')
          setTimeout(() => (copyLabel.textContent = 'Copy all'), 2200)
        } else {
          toast('Copying was refused. Press and hold the text to select it.', 4500)
        }
      },
    },
    icon('copy', 20),
    copyLabel,
  )
  const share = navigator.share
    ? h(
        'button',
        {
          class: 'btn ghost',
          type: 'button',
          onclick: () => navigator.share({ text }).catch(() => {}),
        },
        icon('share', 20),
        'Share the text',
      )
    : null
  sheet(
    'Text in this picture',
    h(
      'div',
      { class: 'dialog' },
      h('p', { class: 'muted' }, `${words} ${words === 1 ? 'word' : 'words'}. Press and hold the text to copy only a part.`),
      h('div', { class: 'ocr-text', tabindex: 0 }, text),
      h('div', { class: 'dialog-actions stack' }, copy, share),
    ),
    { tall: true },
  )
}

/** Simple viewers for images (pinch to zoom, text recognition) and plain text. */
export async function createPreviewView(blob: Blob, name: string, kind: 'image' | 'text'): Promise<View> {
  const cleanup: (() => void)[] = []
  let stage: HTMLElement
  let textButton: HTMLElement | null = null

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

    // Read the text of the picture, on the device. The result is kept while
    // the picture stays open, so the sheet reopens at once.
    let found: string | null = null
    let reading = false
    const readText = async () => {
      if (reading) return
      if (found) return showTextSheet(found)
      if (!img.complete || !img.naturalWidth) return toast('This picture could not be displayed, so it cannot be read.', 4000)
      reading = true
      const b = busy('Getting the reader ready')
      try {
        const { readImageText } = await import('../ocr/ocr')
        const text = await readImageText(img, (label) => b.set(label))
        b.done()
        if (gone) return
        if (text) {
          found = text
          showTextSheet(text)
        } else {
          toast('No text found in this picture.', 4000)
        }
      } catch (e: any) {
        console.error(e)
        b.done()
        toast(e?.userMessage ?? 'The text could not be read. Close other apps and try again.', 5000)
      } finally {
        reading = false
      }
    }
    textButton = h(
      'button',
      { class: 'topbar-pill', type: 'button', 'aria-label': 'Get the text of this picture', onclick: readText },
      h('span', { class: 'pill-icon' }, icon('scantext', 17)),
      'Text',
    )
    let gone = false
    cleanup.push(() => {
      gone = true
      void import('../ocr/ocr').then((m) => m.stopOcr())
    })
  }

  const el = h(
    'div',
    { class: 'view preview-view' },
    h(
      'header',
      { class: 'topbar' },
      iconButton('back', 'Back', goBack),
      h('div', { class: 'topbar-title' }, h('strong', null, name), h('small', null, formatBytes(blob.size))),
      textButton,
      iconButton('share', 'Share or save to Files', () => shareFiles([{ blob, name }])),
    ),
    stage,
  )
  return { el, destroy: () => cleanup.forEach((f) => f()) }
}
