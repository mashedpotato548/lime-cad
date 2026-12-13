/// <reference lib="webworker" />
// RAR extraction runs off the main thread: unpacking a solid archive can take seconds.
import { createExtractorFromData, UnrarError, type FileHeader } from 'node-unrar-js'

let data: ArrayBuffer | null = null
let wasmBinary: ArrayBuffer | null = null
// RAR stores names with the original separators; keep them to address files on extraction.
const rawNames = new Map<string, string>()

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')

function passwordIssue(e: unknown): 'missing' | 'wrong' | null {
  if (e instanceof UnrarError) {
    if (e.reason === 'ERAR_MISSING_PASSWORD') return 'missing'
    if (e.reason === 'ERAR_BAD_PASSWORD') return 'wrong'
  }
  return null
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data
  try {
    if (msg.type === 'open') {
      data = msg.data
      wasmBinary = await (await fetch(msg.wasmUrl)).arrayBuffer()
      const extractor = await createExtractorFromData({ wasmBinary: wasmBinary!, data: data! })
      const list = extractor.getFileList()
      const headers: FileHeader[] = [...list.fileHeaders]
      const entries = headers.map((hd) => {
        const path = norm(hd.name)
        rawNames.set(path, hd.name)
        return { path, isDir: hd.flags.directory, size: hd.unpSize, date: hd.time, encrypted: hd.flags.encrypted }
      })
      ;(self as any).postMessage({ id: msg.id, ok: true, entries })
    } else if (msg.type === 'extract') {
      const name = rawNames.get(msg.path) ?? msg.path
      const extractor = await createExtractorFromData({ wasmBinary: wasmBinary!, data: data!, password: msg.password || undefined })
      const result = extractor.extract({ files: [name], password: msg.password || undefined })
      const files = [...result.files]
      const file = files.find((f) => f.fileHeader.name === name) ?? files[0]
      if (!file?.extraction) throw new Error('File not found in archive')
      const out = file.extraction
      const buf = out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength) as ArrayBuffer
      ;(self as any).postMessage({ id: msg.id, ok: true, data: buf }, [buf])
    }
  } catch (e: any) {
    let pw = passwordIssue(e)
    // Older RAR formats cannot tell a wrong password from damaged data: when a
    // password was supplied and decoding fails, ask for the password again.
    if (!pw && msg.type === 'extract' && msg.password && e instanceof UnrarError) pw = 'wrong'
    ;(self as any).postMessage({ id: msg.id, ok: false, password: pw ?? undefined, error: e?.message ?? String(e) })
  }
}
