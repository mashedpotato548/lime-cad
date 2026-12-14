// The home screen's animated "flyer": a dusk sky over a perspective drafting
// grid, with a lemon slice turning like a setting sun and fruit bobbing around
// it. Pure DOM, SVG and CSS; the only script is the squirt of juice on a tap.
import { h } from '../ui/dom'

const SVG_NS = 'http://www.w3.org/2000/svg'

interface CitrusColors {
  rind: string
  rim: string
  pith: string
  pulp: string
  cell: string
}
const LEMON: CitrusColors = { rind: '#ffc400', rim: '#ffe75a', pith: '#fffbe0', pulp: 'url(#lemon-pulp)', cell: '#fff9c2' }
const LIME: CitrusColors = { rind: '#4fa800', rim: '#c8ff1a', pith: '#f6ffd6', pulp: 'url(#lime-pulp)', cell: '#f2ffb0' }

const pt = (r: number, deg: number) => {
  const a = (deg * Math.PI) / 180
  return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`
}

/** A citrus slice seen from above, centred on 0,0. `half` cuts it into a wedge. */
function citrusSlice(R: number, segments: number, c: CitrusColors, half = false): string {
  const span = half ? 180 : 360
  const step = span / segments
  const pulpR = R * 0.74
  const coreR = R * 0.1
  const gap = half ? 3.4 : 2.6
  let pulp = ''
  let cells = ''
  for (let i = 0; i < segments; i++) {
    const a0 = i * step + gap
    const a1 = (i + 1) * step - gap
    pulp += `<path d="M${pt(coreR, (a0 + a1) / 2)}L${pt(pulpR, a0)}A${pulpR} ${pulpR} 0 0 1 ${pt(pulpR, a1)}Z"/>`
    // Juice cells: short strokes fanning out inside each segment.
    for (const [k, r0, r1] of [
      [0.3, 0.5, 0.82],
      [0.52, 0.36, 0.66],
      [0.72, 0.56, 0.86],
    ]) {
      const a = a0 + (a1 - a0) * k
      cells += `M${pt(pulpR * r0, a)}L${pt(pulpR * r1, a)}`
    }
  }
  const outline = half ? `M${-R} 0A${R} ${R} 0 0 0 ${R} 0Z` : `M${-R} 0A${R} ${R} 0 1 0 ${R} 0A${R} ${R} 0 1 0 ${-R} 0Z`
  const inner = (r: number) => (half ? `M${-r} 0A${r} ${r} 0 0 0 ${r} 0Z` : `M${-r} 0A${r} ${r} 0 1 0 ${r} 0A${r} ${r} 0 1 0 ${-r} 0Z`)
  // A half slice lies in the lower half-plane, flat side up.
  return `
    <path d="${outline}" fill="${c.rind}"/>
    <path d="${inner(R * 0.9)}" fill="${c.rim}"/>
    <path d="${inner(R * 0.83)}" fill="${c.pith}"/>
    <g fill="${c.pulp}" stroke="${c.rind}" stroke-width="${(R * 0.02).toFixed(2)}" stroke-linejoin="round">${pulp}</g>
    <path d="${cells}" stroke="${c.cell}" stroke-width="${(R * 0.035).toFixed(2)}" stroke-linecap="round" opacity="0.85" fill="none"/>
    <path d="${outline}" fill="none" stroke="#0d0806" stroke-width="${Math.max(2.6, R * 0.09).toFixed(2)}" stroke-linejoin="round"/>`
}

/** A whole lemon with a leaf, centred on 0,0, about 66 wide. */
function wholeLemon(): string {
  const body = 'M-32 1Q-28-3-25-7C-17-21 14-23 24-9Q28-5 32-2Q34.500 0 32 3Q28 5 24 9C14 22-16 21-25 7Q-28 4-32 1Z'
  return `
    <path d="${body}" transform="translate(1.500 5)" fill="#0d0806" opacity="0.4"/>
    <path d="M26-6q5-17 24-14q-3 18-24 14Z" fill="#c8ff1a" stroke="#0d0806" stroke-width="3" stroke-linejoin="round"/>
    <path d="M29-8q8-6 17-9" fill="none" stroke="#0d0806" stroke-width="1.600" stroke-linecap="round" opacity="0.7"/>
    <path d="${body}" fill="url(#lemon-skin)" stroke="#0d0806" stroke-width="3.500" stroke-linejoin="round"/>
    <ellipse cx="-9" cy="-8" rx="9" ry="4.500" fill="#ffffff" opacity="0.8" transform="rotate(-18 -9 -8)"/>
    <g fill="#d99a00" opacity="0.7"><circle cx="6" cy="4" r="1"/><circle cx="-4" cy="9" r="1"/><circle cx="14" cy="-3" r="1"/><circle cx="-14" cy="3" r="1"/><circle cx="3" cy="13" r="1"/><circle cx="15" cy="9" r="1"/></g>`
}

/** The lemons in front of the sunset: a big slice turning like a sun, fruit bobbing around it. */
function lemonsSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 400 150')
  svg.setAttribute('class', 'hero-lemons')
  svg.setAttribute('aria-hidden', 'true')
  const drop = '<path d="M0-7C4.500-1 5.500 3 0 7C-5.500 3-4.500-1 0-7Z" fill="#ffe01a" stroke="#0d0806" stroke-width="2" stroke-linejoin="round"/><circle cx="-1.400" cy="1.500" r="1.300" fill="#fff" opacity="0.85"/>'
  // Juice flies off in six directions when the slice is tapped (and now and then by itself).
  let drops = ''
  for (let i = 0; i < 6; i++) {
    const a = ((-150 + i * 24 + (i % 2) * 8) * Math.PI) / 180
    const far = 78 + (i % 3) * 14
    drops += `<g class="juice" style="--dx:${(far * Math.cos(a)).toFixed(0)}px;--dy:${(far * Math.sin(a)).toFixed(0)}px;--rot:${((a * 180) / Math.PI + 90).toFixed(0)}deg;animation-delay:${i * 45}ms">${drop}</g>`
  }
  svg.innerHTML = `
    <defs>
      <radialGradient id="lemon-pulp" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="46">
        <stop offset="0.1" stop-color="#fffbd0"/>
        <stop offset="0.55" stop-color="#ffe84a"/>
        <stop offset="1" stop-color="#ffc800"/>
      </radialGradient>
      <radialGradient id="lime-pulp" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="20">
        <stop offset="0.1" stop-color="#f8ffd0"/>
        <stop offset="0.6" stop-color="#d4ff4a"/>
        <stop offset="1" stop-color="#9ee000"/>
      </radialGradient>
      <radialGradient id="lemon-skin" cx="34%" cy="28%" r="78%">
        <stop offset="0" stop-color="#fff9a8"/>
        <stop offset="0.45" stop-color="#ffe01a"/>
        <stop offset="1" stop-color="#f09a00"/>
      </radialGradient>
    </defs>
    <g transform="translate(62 98)"><g class="lemon-fruit f1"><g class="lemon-bob"><g transform="rotate(-24)">${wholeLemon()}</g></g></g></g>
    <g transform="translate(340 72)"><g class="lemon-fruit f2"><g class="lemon-bob"><g transform="rotate(156) scale(0.74)">${wholeLemon()}</g></g></g></g>
    <g transform="translate(108 34)"><g class="lemon-fruit f3"><g class="lemon-tumble">${citrusSlice(17, 4, LIME, true)}</g></g></g>
    <g transform="translate(300 122)"><g class="lemon-fruit f4"><g class="lemon-tumble">${citrusSlice(14, 4, LEMON, true)}</g></g></g>
    <g transform="translate(200 82)">
      <g class="juices">${drops}</g>
      <g class="lemon-wheel">
        <circle cx="0" cy="7" r="57" fill="#0d0806" opacity="0.4"/>
        <g class="lemon-kick"><g class="lemon-turn">${citrusSlice(57, 10, LEMON)}<circle r="4.500" fill="#fffbe0"/></g></g>
        <path d="M-44-22A50 50 0 0 1-16-47" fill="none" stroke="#fff" stroke-width="5" stroke-linecap="round" opacity="0.75"/>
        <circle cx="-48" cy="-11" r="2.600" fill="#fff" opacity="0.75"/>
      </g>
    </g>`
  return svg
}

/** Round sticker with text running around it. */
function sticker(): HTMLElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 120 120')
  svg.setAttribute('aria-hidden', 'true')
  let burst = ''
  const n = 16
  for (let i = 0; i < n * 2; i++) {
    const a = (i * Math.PI) / n
    const r = i % 2 ? 51 : 58
    burst += `${i ? 'L' : 'M'}${(60 + r * Math.cos(a)).toFixed(1)} ${(60 + r * Math.sin(a)).toFixed(1)}`
  }
  svg.innerHTML = `
    <circle cx="63" cy="64" r="55" fill="#0d0806" opacity="0.5"/>
    <path class="sticker-burst" d="${burst}Z" fill="#c8ff1a" stroke="#0d0806" stroke-width="3" stroke-linejoin="round"/>
    <defs><path id="sticker-ring" d="M60 60m-34 0a34 34 0 1 1 68 0a34 34 0 1 1-68 0"/></defs>
    <text class="sticker-ring" font-size="8.6"><textPath href="#sticker-ring">PRIVATE ✦ OFFLINE ✦ NO ACCOUNT ✦ </textPath></text>
    <circle cx="60" cy="60" r="23" fill="#0d0806"/>
    <text class="sticker-core" x="60" y="59" text-anchor="middle" font-size="9.5">LOCAL</text>
    <text class="sticker-core small" x="60" y="70" text-anchor="middle" font-size="7">ONLY</text>`
  // Space the ring text so it closes the circle exactly, whatever font is active.
  const ring = svg.querySelector<SVGTextElement>('.sticker-ring')!
  const fitRing = () => {
    ring.style.letterSpacing = '0px'
    const len = ring.getComputedTextLength()
    const chars = ring.textContent!.length
    if (len > 0) ring.style.letterSpacing = `${((2 * Math.PI * 34 - len) / chars).toFixed(3)}px`
  }
  requestAnimationFrame(fitRing)
  document.fonts?.ready.then(fitRing).catch(() => {})
  return h('div', { class: 'sticker' }, svg)
}

export function createHero(about: HTMLElement): HTMLElement {
  const lemons = lemonsSvg()
  const wordmark = h('h1', { class: 'wordmark', 'aria-label': 'LimeCAD' }, [...'LIMECAD'].map((c, i) => h('span', { 'aria-hidden': 'true', style: { animationDelay: `${120 + i * 55}ms` } }, c)))
  const hero = h(
    'header',
    { class: 'hero' },
    h('div', { class: 'hero-sky' }),
    h('div', { class: 'hero-stars' }),
    h('div', { class: 'hero-rays' }),
    h('div', { class: 'hero-floor' }, h('div', { class: 'hero-grid' })),
    h('i', { class: 'orb o3' }),
    h('i', { class: 'orb o5' }),
    lemons,
    h('div', { class: 'hero-top' }, h('span', { class: 'hero-kicker' }, 'Archives ✦ Plans ✦ Pocket size'), about),
    wordmark,
    h('p', { class: 'hero-tag' }, 'Open it · Measure it · Mark it up'),
    sticker(),
  )

  // A tap gives the slice a spin and squeezes some juice out of it.
  const kick = lemons.querySelector<SVGGElement>('.lemon-kick')!
  let turns = 0
  let calm = 0
  hero.addEventListener('pointerdown', (e) => {
    if ((e.target as Element).closest('button')) return
    turns += 1
    kick.style.transform = `rotate(${turns * 144}deg)`
    lemons.classList.remove('squeeze')
    // Restart the juice animation.
    void lemons.getBoundingClientRect()
    lemons.classList.add('squeeze')
    clearTimeout(calm)
    calm = window.setTimeout(() => lemons.classList.remove('squeeze'), 900)
  })
  return hero
}

/** Endless ticker of the formats the app opens. */
export function createMarquee(): HTMLElement {
  const words = ['ZIP', 'RAR', 'PDF', 'DWG', 'DXF', 'Measure', 'Draw', 'Annotate', 'Edit PDF', 'Merge', 'Copy text']
  const run = () => h('span', { class: 'marquee-run', 'aria-hidden': 'true' }, words.map((w) => [h('b', null, w), h('i', null, '✺')]))
  return h('div', { class: 'marquee', role: 'presentation' }, h('div', { class: 'marquee-track' }, run(), run(), run()))
}
