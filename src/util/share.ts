import { formatBytes, h, icon, sheet, toast } from '../ui/dom'
import { mimeOf } from './filetypes'

function toFile(blob: Blob, name: string, type?: string): File {
  return new File([blob], name, { type: type ?? (blob.type && blob.type !== 'application/octet-stream' ? blob.type : mimeOf(name)) })
}

function canShareFiles(files: File[]): boolean {
  try {
    return !!navigator.canShare && navigator.canShare({ files })
  } catch {
    return false
  }
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(toFile(blob, name))
  const a = h('a', { href: url, download: name, style: { display: 'none' } })
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/**
 * Hand files to the iOS share sheet (Save to Files, WhatsApp, Mail...).
 * Must be called from a tap: Safari refuses to open the share sheet otherwise.
 */
export async function shareFiles(items: { blob: Blob; name: string }[]): Promise<void> {
  let files = items.map((i) => toFile(i.blob, i.name))
  if (!canShareFiles(files)) files = items.map((i) => toFile(i.blob, i.name, 'application/octet-stream'))
  if (canShareFiles(files)) {
    try {
      await navigator.share({ files })
    } catch (e: any) {
      if (e?.name === 'AbortError') return
      if (items.length === 1) downloadBlob(items[0].blob, items[0].name)
      else toast('Sharing failed. Try saving the files one at a time.')
    }
    return
  }
  if (items.length === 1) downloadBlob(items[0].blob, items[0].name)
  else for (const i of items) downloadBlob(i.blob, i.name)
}

/**
 * Show a sheet announcing a freshly generated file with explicit share and
 * download buttons. Generation is slow, so we cannot open the share sheet
 * directly: the tap that started it is no longer "fresh" for Safari.
 */
export function offerFile(blob: Blob, name: string, note?: string) {
  const s = sheet(
    'File ready',
    h(
      'div',
      { class: 'dialog' },
      h('div', { class: 'ready-file' }, icon('file', 28), h('div', null, h('strong', null, name), h('small', null, formatBytes(blob.size)))),
      note ? h('p', { class: 'muted' }, note) : null,
      h(
        'div',
        { class: 'dialog-actions stack' },
        h(
          'button',
          {
            class: 'btn primary',
            type: 'button',
            onclick: async () => {
              await shareFiles([{ blob, name }])
              s.close()
            },
          },
          icon('share', 20),
          'Share or save to Files',
        ),
        h(
          'button',
          {
            class: 'btn ghost',
            type: 'button',
            onclick: () => {
              downloadBlob(blob, name)
              s.close()
            },
          },
          icon('download', 20),
          'Download',
        ),
      ),
    ),
  )
}
