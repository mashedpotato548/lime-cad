// The home screen's animated "flyer": a dusk sky over a perspective drafting
// grid, with a watchful eye whose iris is a protractor. Pure DOM, SVG and CSS;
// the only script is the pupil following the finger.
import { h } from '../ui/dom'

const SVG_NS = 'http://www.w3.org/2000/svg'

function eyeSvg(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('viewBox', '0 0 240 150')
  svg.setAttribute('class', 'hero-eye')
  svg.setAttribute('aria-hidden', 'true')
  // Protractor ticks around the iris: a long one every 30 degrees.
  let ticks = ''
  for (let i = 0; i < 36; i++) {
    const a = (i * 10 * Math.PI) / 180
    const r0 = i % 3 === 0 ? 27 : 32
    const x0 = (120 + r0 * Math.cos(a)).toFixed(2)
    const y0 = (75 + r0 * Math.sin(a)).toFixed(2)
    const x1 = (120 + 39 * Math.cos(a)).toFixed(2)
    const y1 = (75 + 39 * Math.sin(a)).toFixed(2)
    ticks += `M${x0} ${y0}L${x1} ${y1}`
  }
  svg.innerHTML = `
    <defs>
      <radialGradient id="eye-white" cx="50%" cy="42%" r="62%">
        <stop offset="0" stop-color="#fffdf2"/>
        <stop offset="0.7" stop-color="#ffeec9"/>
        <stop offset="1" stop-color="#e9a56a"/>
      </radialGradient>
      <radialGradient id="eye-iris" cx="50%" cy="50%" r="50%">
        <stop offset="0" stop-color="#f6ffb8"/>
        <stop offset="0.45" stop-color="#c8ff1a"/>
        <stop offset="0.82" stop-color="#58b800"/>
        <stop offset="1" stop-color="#143300"/>
      </radialGradient>
      <clipPath id="eye-clip"><path d="M10 75 Q120 -22 230 75 Q120 172 10 75Z"/></clipPath>
    </defs>
    <g class="eye-blink">
      <path d="M10 75 Q120 -22 230 75 Q120 172 10 75Z" transform="translate(0 8)" fill="#0d0806" stroke="#0d0806" stroke-width="7" stroke-linejoin="round" opacity="0.4"/>
      <path d="M10 75 Q120 -22 230 75 Q120 172 10 75Z" fill="url(#eye-white)"/>
      <g clip-path="url(#eye-clip)">
        <g class="eye-veins" fill="none" stroke="#e8320f" stroke-width="1.6" stroke-linecap="round" opacity="0.75">
          <path d="M14 75c14-3 20 4 34 1M22 68c10 0 14-6 24-6M24 84c10 2 16 8 26 6"/>
          <path d="M226 75c-14-3-20 4-34 1M218 68c-10 0-14-6-24-6M216 84c-10 2-16 8-26 6"/>
        </g>
        <g class="eye-ball">
          <circle cx="120" cy="75" r="44" fill="#0d0806"/>
          <circle cx="120" cy="75" r="40" fill="url(#eye-iris)"/>
          <path class="eye-ticks" d="${ticks}" stroke="#0f2400" stroke-width="1.7" stroke-linecap="round" opacity="0.8"/>
          <circle cx="120" cy="75" r="17" fill="#0d0806"/>
          <path d="M120 52V98M97 75H143" stroke="#c8ff1a" stroke-width="1.4" opacity="0.9"/>
          <circle cx="120" cy="75" r="5" fill="none" stroke="#c8ff1a" stroke-width="1.4"/>
          <ellipse cx="106" cy="60" rx="9" ry="6" fill="#ffffff" opacity="0.9" transform="rotate(-28 106 60)"/>
          <circle cx="133" cy="88" r="3" fill="#ffffff" opacity="0.55"/>
        </g>
      </g>
      <path d="M10 75 Q120 -22 230 75 Q120 172 10 75Z" fill="none" stroke="#0d0806" stroke-width="7" stroke-linejoin="round"/>
      <path d="M22 62 Q120 -14 218 62" fill="none" stroke="#0d0806" stroke-width="3" stroke-linecap="round" opacity="0.55"/>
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
    <text class="sticker-core" x="60" y="59" text-anchor="middle" font-size="10.5">100%</text>
    <text class="sticker-core small" x="60" y="70" text-anchor="middle" font-size="7.5">FREE</text>`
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
  const eye = eyeSvg()
  const wordmark = h('h1', { class: 'wordmark', 'aria-label': 'LimeCAD' }, [...'LIMECAD'].map((c, i) => h('span', { 'aria-hidden': 'true', style: { animationDelay: `${120 + i * 55}ms` } }, c)))
  const hero = h(
    'header',
    { class: 'hero' },
    h('div', { class: 'hero-sky' }),
    h('div', { class: 'hero-stars' }),
    h('div', { class: 'hero-rays' }),
    h('div', { class: 'hero-floor' }, h('div', { class: 'hero-grid' })),
    h('i', { class: 'orb o1' }),
    h('i', { class: 'orb o2' }),
    h('i', { class: 'orb o3' }),
    h('i', { class: 'orb o4' }),
    h('i', { class: 'orb o5' }),
    eye,
    h('div', { class: 'hero-top' }, h('span', { class: 'hero-kicker' }, 'Archives ✦ Plans ✦ Pocket size'), about),
    wordmark,
    h('p', { class: 'hero-tag' }, 'Open it · Measure it · Mark it up'),
    sticker(),
  )

  // The pupil looks toward the finger, then drifts back.
  const ball = eye.querySelector<SVGGElement>('.eye-ball')!
  let back = 0
  const look = (e: PointerEvent) => {
    const r = eye.getBoundingClientRect()
    const dx = e.clientX - (r.left + r.width / 2)
    const dy = e.clientY - (r.top + r.height / 2)
    const d = Math.hypot(dx, dy) || 1
    const k = Math.min(1, d / 160)
    ball.style.transform = `translate(${((dx / d) * 30 * k).toFixed(1)}px, ${((dy / d) * 13 * k).toFixed(1)}px)`
    ball.classList.add('tracking')
    clearTimeout(back)
    back = window.setTimeout(() => {
      ball.style.transform = ''
      ball.classList.remove('tracking')
    }, 1400)
  }
  hero.addEventListener('pointerdown', look)
  hero.addEventListener('pointermove', look)
  return hero
}

/** Endless ticker of the formats the app opens. */
export function createMarquee(): HTMLElement {
  const words = ['ZIP', 'RAR', 'PDF', 'DWG', 'DXF', 'Measure', 'Draw', 'Annotate']
  const run = () => h('span', { class: 'marquee-run', 'aria-hidden': 'true' }, words.map((w) => [h('b', null, w), h('i', null, '✺')]))
  return h('div', { class: 'marquee', role: 'presentation' }, h('div', { class: 'marquee-track' }, run(), run(), run()))
}
