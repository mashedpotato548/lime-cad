// Page tools: extract some pages of a PDF into a new one, and merge PDFs.
// Edits made in LimeCAD are drawn into the new files.
import { formatPageRange, opsKey, parsePageRange, type PdfOp } from '../pdf/ops'
import type { PdfJsDoc } from '../pdf/pdfjs'
import { addFile, getFileBlob, listFiles, loadMarkups } from '../store'
import { busy, clear, formatBytes, h, icon, iconButton, sheet, toast } from '../ui/dom'
import { offerFile } from '../util/share'

const stemOf = (name: string) => name.replace(/\.pdf$/i, '')

async function looksLikePdf(blob: Blob, name: string): Promise<boolean> {
  if (/\.pdf$/i.test(name)) return true
  const head = new Uint8Array(await blob.slice(0, 1024).arrayBuffer())
  return new TextDecoder('latin1').decode(head).includes('%PDF')
}

async function opsFor(docKey?: string): Promise<PdfOp[]> {
  if (!docKey) return []
  const saved = await loadMarkups<{ ops: PdfOp[] }>(opsKey(docKey)).catch(() => null)
  return saved?.ops ?? []
}

async function saveResult(out: Blob, outName: string, b: ReturnType<typeof busy>) {
  await addFile(out, outName, { replaceSameName: true }).catch(() => {})
  b.done()
  offerFile(out, outName, 'A copy is also kept in LimeCAD under Recent.')
}

// ---------------------------------------------------------------- extract

export function openExtractSheet(src: { doc: PdfJsDoc; blob: Blob; name: string; ops: PdfOp[]; password?: string }) {
  const count = src.doc.numPages
  const chosen = new Set<number>()
  const grid = h('div', { class: 'thumb-grid' })
  const range = h('input', {
    class: 'field',
    type: 'text',
    inputmode: 'text',
    placeholder: count > 2 ? `e.g. 1-2, ${count}` : 'e.g. 1',
    autocomplete: 'off',
    'aria-label': 'Pages',
  })
  const go = h('button', { class: 'btn primary', type: 'button', disabled: true, onclick: () => run() }, icon('pages', 20), 'Extract')
  const cells: HTMLButtonElement[] = []

  function sync(fromField = false) {
    cells.forEach((c, i) => c.classList.toggle('on', chosen.has(i)))
    if (!fromField) range.value = formatPageRange([...chosen].sort((a, b) => a - b))
    const n = chosen.size
    go.disabled = !n
    go.lastChild!.textContent = n ? `Extract ${n} page${n === 1 ? '' : 's'}` : 'Choose pages'
  }

  range.addEventListener('input', () => {
    chosen.clear()
    for (const i of parsePageRange(range.value, count)) chosen.add(i)
    sync(true)
  })

  const io = new IntersectionObserver(
    (entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue
        io.unobserve(e.target)
        const i = Number((e.target as HTMLElement).dataset.page)
        drawThumb(src.doc, i, e.target.querySelector('canvas')!).catch(() => {})
      }
    },
    { rootMargin: '200px' },
  )

  for (let i = 0; i < count; i++) {
    const canvas = h('canvas', { width: 1, height: 1 })
    const cell = h(
      'button',
      {
        class: 'thumb',
        type: 'button',
        'data-page': String(i),
        'aria-label': `Page ${i + 1}`,
        onclick: () => {
          if (chosen.has(i)) chosen.delete(i)
          else chosen.add(i)
          sync()
        },
      },
      h('span', { class: 'thumb-paper' }, canvas),
      h('span', { class: 'thumb-num' }, String(i + 1)),
      h('span', { class: 'thumb-check' }, icon('check', 16)),
    )
    cells.push(cell)
    grid.appendChild(cell)
    io.observe(cell)
  }

  const s = sheet(
    'Extract pages',
    h(
      'div',
      { class: 'dialog extract' },
      h('p', { class: 'muted small' }, 'Tap the pages to keep, or type them. Your edits are included.'),
      h(
        'div',
        { class: 'extract-bar' },
        range,
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => (Array.from({ length: count }, (_, i) => chosen.add(i)), sync()) }, 'All'),
        h('button', { class: 'btn ghost small', type: 'button', onclick: () => (chosen.clear(), sync()) }, 'None'),
      ),
      grid,
      h('div', { class: 'dialog-actions stack sticky-actions' }, go),
    ),
    { tall: true, onClose: () => io.disconnect() },
  )
  sync()

  async function run() {
    const pages = [...chosen].sort((a, b) => a - b)
    if (!pages.length) return
    s.close()
    const b = busy('Creating PDF')
    try {
      const { buildPdf } = await import('../pdf/build')
      const out = await buildPdf([{ name: src.name, bytes: new Uint8Array(await src.blob.arrayBuffer()), ops: src.ops, pages, password: src.password }], {
        progress: (l) => b.set(`Creating PDF · ${l}`),
      })
      const label = formatPageRange(pages).replace(/\s+/g, '')
      await saveResult(out, `${stemOf(src.name)} - p${label.length > 40 ? `${pages[0] + 1}-${pages[pages.length - 1] + 1}` : label}.pdf`, b)
    } catch (e: any) {
      console.error(e)
      b.done()
      toast(`The PDF could not be created. ${e?.message ?? ''}`.trim(), 6000)
    }
  }
}

async function drawThumb(doc: PdfJsDoc, i: number, canvas: HTMLCanvasElement) {
  const page = await doc.getPage(i + 1)
  const base = page.getViewport({ scale: 1 })
  const scale = (150 * Math.min(2, window.devicePixelRatio || 1)) / Math.max(base.width, base.height)
  const vp = page.getViewport({ scale })
  canvas.width = Math.ceil(vp.width)
  canvas.height = Math.ceil(vp.height)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  await page.render({ canvas, canvasContext: ctx, viewport: vp } as any).promise
  canvas.classList.add('ready')
}

// ---------------------------------------------------------------- merge

export interface MergeItem {
  name: string
  blob: Blob
  /** Where this PDF's edits are saved, if it was opened in LimeCAD. */
  docKey?: string
  password?: string
}

export function openMergeSheet(initial: MergeItem[] = []) {
  const items: MergeItem[] = [...initial]
  const list = h('div', { class: 'merge-list' })
  const go = h('button', { class: 'btn primary', type: 'button', onclick: () => run() }, icon('merge', 20), 'Merge')
  // No "accept" filter: on iOS it would grey out PDFs saved without an extension.
  const input = h('input', { type: 'file', multiple: true, class: 'visually-hidden', 'aria-label': 'Choose PDFs' })
  input.addEventListener('change', async () => {
    const files = Array.from(input.files ?? [])
    input.value = ''
    let skipped = 0
    for (const f of files) {
      if (await looksLikePdf(f, f.name)) {
        // Keep a copy in the library, so the file stays readable and its edits can be found later.
        const copy = new Blob([await f.arrayBuffer()], { type: 'application/pdf' })
        items.push({ name: f.name, blob: copy, docKey: `lib:${f.name}:${copy.size}` })
        addFile(copy, f.name).catch(() => {})
      } else skipped++
    }
    if (skipped) toast(skipped === 1 ? 'One file was not a PDF and was left out.' : `${skipped} files were not PDFs and were left out.`)
    render()
  })

  function move(i: number, d: number) {
    const j = i + d
    if (j < 0 || j >= items.length) return
    ;[items[i], items[j]] = [items[j], items[i]]
    render()
  }

  function render() {
    clear(list)
    if (!items.length) list.appendChild(h('p', { class: 'muted merge-empty' }, 'Add two or more PDFs. They are joined in this order.'))
    items.forEach((it, i) => {
      list.appendChild(
        h(
          'div',
          { class: 'merge-row' },
          h('span', { class: 'merge-num' }, String(i + 1)),
          h('span', { class: 'merge-name' }, h('strong', null, it.name), h('small', null, formatBytes(it.blob.size))),
          iconButton('up', 'Move up', () => move(i, -1), i === 0 ? 'dim' : ''),
          iconButton('down', 'Move down', () => move(i, 1), i === items.length - 1 ? 'dim' : ''),
          iconButton(
            'close',
            'Remove',
            () => {
              items.splice(i, 1)
              render()
            },
            'merge-remove',
          ),
        ),
      )
    })
    go.disabled = items.length < 2
    go.lastChild!.textContent = items.length < 2 ? 'Add at least 2 PDFs' : `Merge ${items.length} PDFs`
  }

  async function addFromLibrary() {
    const pdfs = (await listFiles()).filter((f) => /\.pdf$/i.test(f.name))
    if (!pdfs.length) {
      toast('No PDFs in LimeCAD yet. Add them from Files.')
      return
    }
    const picks = h('div', { class: 'action-list' })
    const pick = sheet('PDFs in LimeCAD', picks)
    for (const f of pdfs) {
      picks.appendChild(
        h(
          'button',
          {
            class: 'action-row',
            type: 'button',
            onclick: async () => {
              pick.close()
              const blob = await getFileBlob(f.id)
              if (!blob) return toast('This file is no longer stored on the device.')
              items.push({ name: f.name, blob, docKey: `lib:${f.name}:${f.size}` })
              render()
            },
          },
          icon('file', 22),
          h('span', { class: 'action-text' }, h('span', null, f.name), h('small', null, formatBytes(f.size))),
        ),
      )
    }
  }

  const s = sheet(
    'Merge PDFs',
    h(
      'div',
      { class: 'dialog merge' },
      list,
      h(
        'div',
        { class: 'merge-add' },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => input.click() }, icon('plus', 20), 'Files'),
        h('button', { class: 'btn ghost', type: 'button', onclick: addFromLibrary }, icon('file', 20), 'LimeCAD'),
        input,
      ),
      h('p', { class: 'muted small' }, 'Edits you made in LimeCAD on these PDFs are included.'),
      h('div', { class: 'dialog-actions stack' }, go),
    ),
    { tall: true },
  )
  render()

  async function run() {
    if (items.length < 2) return
    s.close()
    const b = busy('Merging PDFs')
    try {
      const { buildPdf } = await import('../pdf/build')
      const sources = []
      for (const it of items) sources.push({ name: it.name, bytes: new Uint8Array(await it.blob.arrayBuffer()), ops: await opsFor(it.docKey), password: it.password })
      const out = await buildPdf(sources, { progress: (l) => b.set(`Merging PDFs · ${l}`) })
      await saveResult(out, `${stemOf(items[0].name)} + ${items.length - 1} merged.pdf`, b)
    } catch (e: any) {
      console.error(e)
      b.done()
      toast(`The PDFs could not be merged. ${e?.message ?? ''}`.trim(), 6000)
    }
  }
}
