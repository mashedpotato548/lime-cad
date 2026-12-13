import { BlobReader, BlobWriter, ZipReader, type Entry } from '@zip.js/zip.js'
import { isRar, mimeOf } from '../util/filetypes'

export interface ArchiveEntry {
  /** Path inside the archive, "/"-separated, no leading or trailing slash. */
  path: string
  isDir: boolean
  size: number
  date?: Date
  encrypted: boolean
}

export interface Archive {
  format: 'ZIP' | 'RAR'
  entries: ArchiveEntry[]
  extract(path: string, password?: string): Promise<Blob>
  close(): void
}

export class PasswordError extends Error {
  constructor(public wrong: boolean) {
    super(wrong ? 'Wrong password' : 'Password required')
  }
}

function normalise(path: string): string {
  return path.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/')
}

/** Archives often omit explicit folder records; make sure every parent folder exists. */
function withParents(entries: ArchiveEntry[]): ArchiveEntry[] {
  const byPath = new Map<string, ArchiveEntry>()
  for (const e of entries) if (e.path) byPath.set(e.path, e)
  for (const e of [...byPath.values()]) {
    const parts = e.path.split('/')
    for (let i = 1; i < parts.length; i++) {
      const p = parts.slice(0, i).join('/')
      if (!byPath.has(p)) byPath.set(p, { path: p, isDir: true, size: 0, encrypted: false })
    }
  }
  return [...byPath.values()]
}

async function openZip(blob: Blob): Promise<Archive> {
  const reader = new ZipReader(new BlobReader(blob))
  const raw = await reader.getEntries()
  const map = new Map<string, Entry>()
  const entries: ArchiveEntry[] = []
  for (const e of raw) {
    const path = normalise(e.filename)
    if (!path || path.startsWith('__MACOSX/') || path.endsWith('.DS_Store')) continue
    map.set(path, e)
    entries.push({ path, isDir: e.directory, size: e.uncompressedSize, date: e.lastModDate, encrypted: e.encrypted })
  }
  return {
    format: 'ZIP',
    entries: withParents(entries),
    async extract(path, password) {
      const e = map.get(path)
      if (!e || e.directory || !('getData' in e) || !e.getData) throw new Error('File not found in archive')
      if (e.encrypted && !password) throw new PasswordError(false)
      try {
        return await e.getData(new BlobWriter(mimeOf(path)), { password })
      } catch (err: any) {
        if (/password/i.test(err?.message ?? '')) throw new PasswordError(true)
        throw err
      }
    },
    close() {
      reader.close().catch(() => {})
    },
  }
}

interface RarReply {
  id: number
  ok: boolean
  error?: string
  password?: 'missing' | 'wrong'
  entries?: ArchiveEntry[]
  data?: ArrayBuffer
}

async function openRar(blob: Blob): Promise<Archive> {
  const worker = new Worker(new URL('./rar.worker.ts', import.meta.url), { type: 'module' })
  let seq = 0
  const pending = new Map<number, (r: RarReply) => void>()
  worker.onmessage = (ev: MessageEvent<RarReply>) => {
    pending.get(ev.data.id)?.(ev.data)
    pending.delete(ev.data.id)
  }
  const call = (msg: Record<string, unknown>, transfer: Transferable[] = []) =>
    new Promise<RarReply>((resolve, reject) => {
      const id = ++seq
      pending.set(id, resolve)
      worker.onerror = (e) => reject(new Error(e.message || 'RAR reader failed'))
      worker.postMessage({ ...msg, id }, transfer)
    })
  const check = (r: RarReply) => {
    if (r.password) throw new PasswordError(r.password === 'wrong')
    if (!r.ok) throw new Error(r.error ?? 'Could not read the RAR archive')
    return r
  }

  const data = await blob.arrayBuffer()
  const wasmUrl = new URL('./wasm/unrar.wasm', document.baseURI).href
  let listed: RarReply
  try {
    listed = check(await call({ type: 'open', data, wasmUrl }, [data]))
  } catch (e) {
    worker.terminate()
    throw e
  }
  return {
    format: 'RAR',
    entries: withParents((listed.entries ?? []).map((e) => ({ ...e, path: normalise(e.path), date: e.date ? new Date(e.date) : undefined }))),
    async extract(path, password) {
      const r = check(await call({ type: 'extract', path, password }))
      return new Blob([r.data!], { type: mimeOf(path) })
    },
    close() {
      worker.terminate()
    },
  }
}

export async function openArchive(blob: Blob): Promise<Archive> {
  return (await isRar(blob)) ? openRar(blob) : openZip(blob)
}
