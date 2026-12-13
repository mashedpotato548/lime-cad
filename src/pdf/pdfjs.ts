// One configured copy of PDF.js shared by the viewer, the editor tools and the writer.
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl

export { pdfjsLib }
export type PdfJsDoc = Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>

/** Parameters for getDocument. PDF.js takes ownership of `data`, so pass a copy you no longer need. */
export function docParams(data: Uint8Array) {
  const assets = new URL('./pdfjs/', document.baseURI).href
  return {
    data,
    cMapUrl: `${assets}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
  }
}
