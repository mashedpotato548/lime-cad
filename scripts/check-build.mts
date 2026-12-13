import { Dwg_File_Type, LibreDwg } from '@mlightcad/libredwg-web'
import fs from 'node:fs'
import { buildScene } from '../src/cad/build.ts'
const lib = await LibreDwg.create('./node_modules/@mlightcad/libredwg-web/wasm/')
const log = console.log
for (const f of process.argv.slice(2)) {
  const buf = fs.readFileSync(f)
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  console.log = console.warn = console.error = () => {}
  const dwg = lib.dwg_read_data(ab, f.endsWith('.dxf') ? Dwg_File_Type.DXF : Dwg_File_Type.DWG)
  const db = lib.convert(dwg!)
  lib.dwg_free(dwg!)
  const t = Date.now()
  const sc = buildScene(db)
  console.log = log
  const floats = sc.strokes.reduce((s, b) => s + b.cmds.length, 0) + sc.fills.reduce((s, b) => s + b.cmds.length, 0)
  console.log(f.split('/').pop(), `build ${Date.now() - t}ms`, 'strokes', sc.strokes.length, 'fills', sc.fills.length, 'patterns', sc.patterns.length, 'texts', sc.texts.length, 'floats', floats,
    'ext', sc.extents.map((v) => +v.toFixed(1)).join(','), 'origin', sc.origin.map((v) => +v.toFixed(1)).join(','), 'units', sc.units, 'textH', sc.textHeight, 'layouts', sc.layoutCount, 'skipped', JSON.stringify(sc.stats.skipped))
  if (process.env.TEXTS) console.log(sc.texts.slice(0, 12).map((t) => `${t.text.slice(0, 30)}@${t.x.toFixed(0)},${t.y.toFixed(0)} h${t.h.toFixed(1)} r${t.rot.toFixed(2)} a${t.ha}${t.va}`).join('\n'))
}
