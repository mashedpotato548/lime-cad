import { pushView } from './nav'
import { busy, toast } from './ui/dom'
import { sniffKind } from './util/filetypes'
import { offerFile } from './util/share'

export interface OpenContext {
  /** Stable key used to remember per-document state such as drawing markups. */
  docKey: string
}

/** Route a file to the viewer that understands it. */
export async function openBlob(blob: Blob, name: string, ctx: OpenContext): Promise<void> {
  const { kind } = await sniffKind(blob, name)
  const b = busy(`Opening ${name}`)
  try {
    if (kind === 'archive') {
      const { createArchiveView } = await import('./views/archive')
      pushView(await createArchiveView(blob, name, ctx))
    } else if (kind === 'pdf') {
      const { createPdfView } = await import('./views/pdf')
      pushView(await createPdfView(blob, name, ctx))
    } else if (kind === 'cad') {
      const { createCadView } = await import('./views/cad')
      pushView(await createCadView(blob, name, ctx))
    } else if (kind === 'image' || kind === 'text') {
      const { createPreviewView } = await import('./views/preview')
      pushView(await createPreviewView(blob, name, kind))
    } else {
      b.done()
      offerFile(blob, name, 'LimeCAD cannot preview this type of file. You can save it to Files or open it in another app.')
      return
    }
  } catch (e: any) {
    console.error(e)
    toast(e?.userMessage ?? `Could not open ${name}. ${e?.message ?? ''}`.trim(), 5000)
  } finally {
    b.done()
  }
}
