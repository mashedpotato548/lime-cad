// Generates the LimeCAD logo (SVG) and rasterises the PNG icons with headless Chromium.
import fs from 'node:fs'
import { createRequire } from 'node:module'
// Playwright is resolved from the global install (run with NODE_PATH=$(npm root -g)).
const { chromium } = createRequire(import.meta.url)('playwright')

// The mark: an "L" drawn the way a CAD program shows a selected polyline, with
// square grips on its vertices and a quarter arc swinging between the two legs.
// It stands on a rave-flyer dusk: cobalt sky, burning horizon, perspective grid.
function logo({ rounded, pad = 0 }) {
  const s = 1 - pad * 2
  const t = 512 * pad
  const H = 330 // horizon
  const grip = (x, y) => `<rect x="${x - 33}" y="${y - 33}" width="66" height="66" rx="13" fill="#fff3df" stroke="#0d0806" stroke-width="11"/>`
  // Floor grid: lines fanning out from the vanishing point, and rows closing up toward the horizon.
  let floor = ''
  for (let i = -7; i <= 7; i++) floor += `M256 ${H}L${256 + i * 110} 560`
  for (const y of [344, 366, 400, 452]) floor += `M-20 ${y}H532`
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#0b0844"/>
      <stop offset="0.3" stop-color="#2a2ccf"/>
      <stop offset="0.5" stop-color="#b8479b"/>
      <stop offset="0.6" stop-color="#ff6a2b"/>
      <stop offset="0.645" stop-color="#ffc21a"/>
    </linearGradient>
    <linearGradient id="floor" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ff8a1a"/>
      <stop offset="0.3" stop-color="#d4260c"/>
      <stop offset="1" stop-color="#5a0a05"/>
    </linearGradient>
    <linearGradient id="ink" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#e6ff6a"/>
      <stop offset="1" stop-color="#b4f000"/>
    </linearGradient>
    <clipPath id="frame"><rect width="512" height="512" ${rounded ? 'rx="114"' : ''}/></clipPath>
  </defs>
  <g clip-path="url(#frame)">
    <rect width="512" height="512" fill="url(#sky)"/>
    <rect y="${H}" width="512" height="${512 - H}" fill="url(#floor)"/>
    <path d="${floor}" fill="none" stroke="#ffde4a" stroke-width="5" opacity="0.9"/>
    <rect y="${H - 3}" width="512" height="7" fill="#fff3b0"/>
    <g transform="translate(${t} ${t}) scale(${s})">
      <path d="M150 176 A210 210 0 0 1 360 386" fill="none" stroke="#fff3df" stroke-width="13" stroke-linecap="round" stroke-dasharray="2 27"/>
      <path d="M162 130 V398 H406" fill="none" stroke="#0d0806" stroke-opacity="0.55" stroke-width="62" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M150 118 V386 H394" fill="none" stroke="#0d0806" stroke-width="64" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M150 118 V386 H394" fill="none" stroke="url(#ink)" stroke-width="40" stroke-linecap="round" stroke-linejoin="round"/>
      ${grip(150, 118)}${grip(150, 386)}${grip(394, 386)}
    </g>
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
