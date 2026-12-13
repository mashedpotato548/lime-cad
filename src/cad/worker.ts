/// <reference lib="webworker" />
// DWG/DXF parsing is heavy, so it lives in a worker: LibreDWG (WebAssembly)
// reads the file, then the display list is built and transferred to the page.
import { Dwg_File_Type, LibreDwg } from '@mlightcad/libredwg-web'
import { buildScene } from './build'
import { scanDxfLayers } from './dxflayers'

let lib: LibreDwg | null = null
let source: { data: ArrayBuffer; isDxf: boolean } | null = null

// LibreDWG is chatty about recoverable oddities in files; keep the console usable.
const quiet = <T>(fn: () => T): T => {
  const { log, warn, error } = console
  console.log = console.warn = console.error = () => {}
  try {
    return fn()
  } finally {
    Object.assign(console, { log, warn, error })
  }
}

self.onmessage = async (ev: MessageEvent) => {
  const msg = ev.data
  const post = (data: any, transfer: Transferable[] = []) => (self as any).postMessage({ id: msg.id, ...data }, transfer)
  try {
    if (msg.type === 'load') {
      if (!lib) lib = await LibreDwg.create()
      source = { data: msg.data, isDxf: msg.isDxf }
      const scene = quiet(() => {
        const dwg = lib!.dwg_read_data(msg.data, msg.isDxf ? Dwg_File_Type.DXF : Dwg_File_Type.DWG)
        if (!dwg) throw new Error('The file is not a readable DWG or DXF drawing.')
        try {
          const db: any = lib!.convert(dwg)
          if (msg.isDxf) {
            const states = scanDxfLayers(msg.data)
            for (const l of db.tables?.LAYER?.entries ?? []) {
              const st = states.get(String(l.name).toUpperCase())
              if (!st) continue
              if (st.color >= 1 && st.color <= 255) l.colorIndex = st.color
              l.off = st.off
              l.frozen = st.frozen
            }
          }
          return buildScene(db)
        } finally {
          lib!.dwg_free(dwg)
        }
      })
      const transfer: Transferable[] = []
      for (const b of scene.strokes) transfer.push(b.cmds.buffer)
      for (const b of scene.fills) transfer.push(b.cmds.buffer)
      for (const b of scene.patterns) transfer.push(b.cmds.buffer)
      post({ ok: true, scene }, transfer)
    } else if (msg.type === 'dxf') {
      // Produce DXF text for the drawing currently loaded (pass-through for DXF sources).
      if (!lib || !source) throw new Error('No drawing loaded')
      let bytes: Uint8Array
      if (source.isDxf) bytes = new Uint8Array(source.data.slice(0))
      else {
        const out = quiet(() => lib!.dwg_write_dxf(source!.data))
        if (!out) throw new Error('This drawing could not be converted to DXF.')
        bytes = out
      }
      const buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer
      post({ ok: true, dxf: buf }, [buf])
    }
  } catch (e: any) {
    post({ ok: false, error: e?.message ?? String(e) })
  }
}
