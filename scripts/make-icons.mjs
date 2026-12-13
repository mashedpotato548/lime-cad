// Generates the LimeCAD logo (SVG) and rasterises the PNG icons with headless Chromium.
import fs from 'node:fs'
import { createRequire } from 'node:module'
// Playwright is resolved from the global install (run with NODE_PATH=$(npm root -g)).
const { chromium } = createRequire(import.meta.url)('playwright')

// The mark: an "L" drawn the way a CAD program shows a selected polyline, with
// square grips on its vertices, and a quarter arc swinging between the two legs.
function logo({ rounded, pad = 0 }) {
  const s = 1 - pad * 2
  const t = 512 * pad
  const grip = (x, y) => `<rect x="${x - 31}" y="${y - 31}" width="62" height="62" rx="12" fill="#f6ffe3" stroke="#12200f" stroke-width="10"/>`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#22362a"/>
      <stop offset="1" stop-color="#0d1711"/>
    </linearGradient>
    <linearGradient id="ink" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#d2f55a"/>
      <stop offset="1" stop-color="#8fd61f"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" ${rounded ? 'rx="114"' : ''} fill="url(#bg)"/>
  <g transform="translate(${t} ${t}) scale(${s})">
    <path d="M150 176 A210 210 0 0 1 360 386" fill="none" stroke="#a8e23a" stroke-opacity="0.5" stroke-width="12" stroke-linecap="round" stroke-dasharray="2 26"/>
    <path d="M150 118 V386 H394" fill="none" stroke="url(#ink)" stroke-width="40" stroke-linecap="round" stroke-linejoin="round"/>
    ${grip(150, 118)}${grip(150, 386)}${grip(394, 386)}
  </g>
</svg>`
}

fs.writeFileSync('public/icons/logo.svg', logo({ rounded: true }))
const square = logo({ rounded: false })
const maskable = logo({ rounded: false, pad: 0.1 })

const browser = await chromium.launch()
async function png(svg, size, out) {
  const page = await browser.newPage({ viewport: { width: size, height: size }, deviceScaleFactor: 1 })
  await page.setContent(`<style>html,body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`)
  await page.screenshot({ path: out, clip: { x: 0, y: 0, width: size, height: size } })
  await page.close()
}
await png(square, 180, 'public/icons/apple-touch-icon.png')
await png(square, 192, 'public/icons/icon-192.png')
await png(square, 512, 'public/icons/icon-512.png')
await png(maskable, 512, 'public/icons/icon-maskable-512.png')
await browser.close()
console.log('icons written')
