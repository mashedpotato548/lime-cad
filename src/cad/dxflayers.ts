// LibreDWG's DXF reader loses the sign of a layer's colour number, which is how
// DXF marks a layer as switched off. This reads the LAYER table straight from
// the DXF text so those layers start hidden, as they do in a CAD program.

export interface DxfLayerState {
  color: number
  off: boolean
  frozen: boolean
}

export function scanDxfLayers(data: ArrayBuffer): Map<string, DxfLayerState> {
  const out = new Map<string, DxfLayerState>()
  // Tables sit near the top of the file; there is no need to decode a huge drawing in full.
  const head = new Uint8Array(data, 0, Math.min(data.byteLength, 6 * 1024 * 1024))
  const text = new TextDecoder('utf-8').decode(head)
  if (text.startsWith('AutoCAD Binary DXF')) return out
  const lines = text.split(/\r\n|\r|\n/)
  let inTable = false
  let cur: { name: string; color: number; flags: number } | null = null
  const flush = () => {
    if (cur && cur.name) out.set(cur.name.toUpperCase(), { color: Math.abs(cur.color), off: cur.color < 0, frozen: (cur.flags & 1) !== 0 })
    cur = null
  }
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i], 10)
    const value = lines[i + 1].trim()
    if (code === 0) {
      flush()
      if (value === 'TABLE') inTable = lines[i + 2] !== undefined && parseInt(lines[i + 2], 10) === 2 && lines[i + 3]?.trim() === 'LAYER'
      else if (value === 'ENDTAB') {
        if (inTable) break
      } else if (inTable && value === 'LAYER') cur = { name: '', color: 7, flags: 0 }
      else if (value === 'SECTION' && lines[i + 3]?.trim() === 'ENTITIES') break
    } else if (cur) {
      if (code === 2) cur.name = value
      else if (code === 62) cur.color = parseInt(value, 10) || 7
      else if (code === 70) cur.flags = parseInt(value, 10) || 0
    }
  }
  flush()
  return out
}
