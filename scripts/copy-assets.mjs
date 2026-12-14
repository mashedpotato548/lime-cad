// Copies the runtime assets of our dependencies (WASM binaries, PDF.js character
// maps and fonts, the text recognition engine and its language data) into
// public/ so Vite serves and bundles them with the app.
import fs from 'node:fs'
import path from 'node:path'

const jobs = [
  ['node_modules/pdfjs-dist/cmaps', 'public/pdfjs/cmaps', null],
  ['node_modules/pdfjs-dist/standard_fonts', 'public/pdfjs/standard_fonts', null],
  ['node_modules/pdfjs-dist/iccs', 'public/pdfjs/iccs', null],
  ['node_modules/pdfjs-dist/wasm', 'public/pdfjs/wasm', /\.wasm$/],
  ['node_modules/node-unrar-js/esm/js', 'public/wasm', /\.wasm$/],
  // Text recognition: worker script, the two LSTM-only engines (with and
  // without SIMD) and the compact English and French models.
  ['node_modules/tesseract.js/dist', 'public/ocr', /^worker\.min\.js$/],
  ['node_modules/tesseract.js-core', 'public/ocr', /^tesseract-core(-simd)?-lstm\.(js|wasm)$/],
  ['node_modules/@tesseract.js-data/eng/4.0.0_best_int', 'public/ocr', /\.traineddata\.gz$/],
  ['node_modules/@tesseract.js-data/fra/4.0.0_best_int', 'public/ocr', /\.traineddata\.gz$/],
]
let n = 0
for (const [src, dest, filter] of jobs) {
  fs.mkdirSync(dest, { recursive: true })
  for (const f of fs.readdirSync(src)) {
    if (filter && !filter.test(f)) continue
    if (/^LICENSE/.test(f)) continue
    const from = path.join(src, f)
    if (!fs.statSync(from).isFile()) continue
    fs.copyFileSync(from, path.join(dest, f))
    n++
  }
}
console.log(`copied ${n} runtime assets into public/`)
