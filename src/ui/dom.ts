// Tiny DOM helpers shared by every view. No framework: the app is a handful of
// full-screen views and bottom sheets, built imperatively.

type Child = Node | string | number | null | undefined | false | Child[]
type Props = Record<string, unknown> | null

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, props?: Props, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag)
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue
      if (k === 'class') el.className = String(v)
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v)
      else if (k === 'dataset' && typeof v === 'object') Object.assign(el.dataset, v)
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v as EventListener)
      else if (k in el && k !== 'list') (el as any)[k] = v
      else el.setAttribute(k, String(v))
    }
  }
  append(el, children)
  return el
}

function append(el: Node, children: Child[]) {
  for (const c of children) {
    if (c == null || c === false) continue
    if (Array.isArray(c)) append(el, c)
    else el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)))
  }
}

export function clear(el: Element) {
  while (el.firstChild) el.removeChild(el.firstChild)
}

// ---------------------------------------------------------------- icons

const ICONS: Record<string, string> = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  copy: '<rect x="8.5" y="8.5" width="11.5" height="11.5" rx="2"/><path d="M5.5 15.5H5a1.5 1.5 0 0 1-1.5-1.5V5A1.5 1.5 0 0 1 5 3.5h9A1.5 1.5 0 0 1 15.5 5v.5"/>',
  scantext: '<path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2"/><path d="M8 9.5h8M8 12.5h8M8 15.5h5"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  share: '<path d="M12 15V3.5M7.5 7.5L12 3l4.5 4.5"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  file: '<path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 3v5h5"/>',
  archive: '<path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M10 3v2M10 7v2M10 11v2M10 15v3"/>',
  pdf: '<path d="M7 3h7l5 5v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M14 3v5h5M8.5 13h7M8.5 16.5h5"/>',
  cad: '<path d="M4 20L12 4l8 16"/><path d="M7 14h10"/><circle cx="12" cy="4" r="1.3" fill="currentColor" stroke="none"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4 4 3 3-2.5 4 3.5"/>',
  layers: '<path d="M12 3l9 5-9 5-9-5z"/><path d="M3 12.5l9 5 9-5M3 17l9 5 9-5" opacity=".7"/>',
  fit: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  undo: '<path d="M8 5L4 9l4 4"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>',
  redo: '<path d="M16 5l4 4-4 4"/><path d="M20 9H10a6 6 0 0 0 0 12h3"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M4 4l16 16M9.9 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3 3.7M6.3 7.6A17 17 0 0 0 2.5 12S6 18.5 12 18.5c1.2 0 2.300-.25 3.3-.66"/>',
  hand: '<path d="M8 12V5.500a1.500 1.500 0 0 1 3 0V11M11 10V4.500a1.500 1.500 0 0 1 3 0V11M14 11V6a1.500 1.500 0 0 1 3 0v8.500c0 3.600-2.400 6-6 6-2.300 0-3.700-.9-5-2.800L3.500 13.500a1.400 1.400 0 0 1 2.300-1.600L8 14.500"/>',
  ruler: '<path d="M3.500 16.500l13-13 4 4-13 13z"/><path d="M7.500 12.500l1.800 1.800M10.500 9.500l1.800 1.800M13.500 6.500l1.800 1.800"/>',
  pencil: '<path d="M4 20l1-4.500L16.500 4a2.100 2.100 0 0 1 3 3L8 18.500z"/><path d="M14.500 6l3 3"/>',
  note: '<path d="M5 4h14a1 1 0 0 1 1 1v10l-5 5H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1z"/><path d="M15 20v-5h5M8 9h8M8 12.500h5"/>',
  cursor: '<path d="M6 3.500l11.500 8-5 1.200 3 6-2.300 1.100-3-6L6 17.500z"/>',
  line: '<path d="M5 19L19 5"/><circle cx="5" cy="19" r="1.700"/><circle cx="19" cy="5" r="1.700"/>',
  polyline: '<path d="M4 18l5-9 5 6 6-10"/>',
  rect: '<rect x="4" y="6" width="16" height="12"/>',
  circle: '<circle cx="12" cy="12" r="8"/>',
  arc: '<path d="M4 18A14 14 0 0 1 20 8"/>',
  text: '<path d="M5 6V4.500h14V6M12 4.500v15M9 19.500h6"/>',
  dim: '<path d="M4 5v14M20 5v14M4 12h16M7.500 9L4 12l3.500 3M16.500 9L20 12l-3.500 3"/>',
  leader: '<path d="M4 19l8-10h8"/><path d="M4 19l1.200-4.200L8 17z" fill="currentColor"/>',
  cloud: '<path d="M7 18a4 4 0 0 1-.6-7.960A5.500 5.500 0 0 1 17 8.600 4.700 4.700 0 0 1 17 18z"/>',
  pen: '<path d="M4 17c3-6 5 3 8-3s4 2 8-4"/>',
  area: '<path d="M5 5h10l4 6-3 8H7z"/><path d="M8.500 15l7-7M8.500 10.500l3-3M12 16l4-4" opacity=".55"/>',
  angle: '<path d="M5 19h14M5 19L16 6"/><path d="M12 19a7 7 0 0 0-2.300-5.200"/>',
  distance: '<path d="M4 8v8M20 8v8M4 12h16"/>',
  download: '<path d="M12 4v11M7.500 11L12 15.500 16.500 11M5 20h14"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6M12 7.500v.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.500v2.500M12 19v2.500M2.500 12H5M19 12h2.500M5.300 5.300L7 7M17 17l1.700 1.700M5.300 18.700L7 17M17 7l1.700-1.700"/>',
  snap: '<rect x="8" y="8" width="8" height="8"/><path d="M12 2.500V6M12 18v3.500M2.500 12H6M18 12h3.500"/>',
  ortho: '<path d="M6 4v14h14"/><path d="M6 12h4v6" opacity=".6"/>',
  chevron: '<path d="M9 5l7 7-7 7"/>',
  home: '<path d="M4 11l8-7 8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z"/>',
  lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  highlight: '<path d="M4 20.5h8"/><path d="M15 3.5l5.5 5.5-8 8H7v-5.5z"/><path d="M10.5 8l5.5 5.5" opacity=".6"/>',
  underline: '<path d="M7 4v7a5 5 0 0 0 10 0V4"/><path d="M5 20.5h14"/>',
  textedit: '<path d="M3.500 6V4.500h11V6M9 4.500v12M6.500 16.500h5"/><path d="M14 20.500l.9-3.400 5-5a1.400 1.400 0 0 1 2 2l-5 5z"/>',
  merge: '<path d="M5 3.500h6v7H5zM13 3.500h6v7h-6z"/><path d="M8 10.500v2.500a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2v-2.500M12 15v5.500M9.500 18l2.500 2.500 2.500-2.500"/>',
  pages: '<rect x="4" y="3" width="11" height="14" rx="1.500"/><path d="M8 21h10.500a1.500 1.500 0 0 0 1.500-1.500V8"/>',
  save: '<path d="M5 3.500h11l3.500 3.500v12.500a1 1 0 0 1-1 1H5.500a1 1 0 0 1-1-1V4.500a1 1 0 0 1 .5-1z"/><path d="M8 3.500V9h7V3.500M8 20.500v-6h8v6"/>',
  up: '<path d="M12 19.500V5M6 11l6-6 6 6"/>',
  down: '<path d="M12 4.500V19M6 13l6 6 6-6"/>',
  eraser: '<path d="M4 16l9-10 7 6-7 8H8z"/><path d="M9.500 10l7 6M4 20h16"/>',
}

export function icon(name: string, size = 24): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.innerHTML = ICONS[name] ?? ICONS.file
  return svg
}

export function iconButton(name: string, label: string, onClick: (e: MouseEvent) => void, extraClass = ''): HTMLButtonElement {
  return h('button', { class: `icon-btn ${extraClass}`, type: 'button', 'aria-label': label, title: label, onclick: onClick }, icon(name))
}

// ---------------------------------------------------------------- feedback

let toastTimer = 0
export function toast(message: string, ms = 2600) {
  let el = document.querySelector<HTMLElement>('.toast')
  if (!el) {
    el = h('div', { class: 'toast', role: 'status' })
    document.body.appendChild(el)
  }
  el.textContent = message
  el.classList.add('show')
  clearTimeout(toastTimer)
  toastTimer = window.setTimeout(() => el!.classList.remove('show'), ms)
}

/** Full-screen blocking spinner. Returns an object to update the label or dismiss. */
export function busy(label: string) {
  const text = h('div', { class: 'busy-label' }, label)
  const el = h('div', { class: 'busy' }, h('div', { class: 'busy-card' }, h('div', { class: 'spinner' }, h('i')), text))
  document.body.appendChild(el)
  return {
    set(l: string) {
      text.textContent = l
    },
    done() {
      el.remove()
    },
  }
}

// ---------------------------------------------------------------- sheets

export interface SheetHandle {
  el: HTMLElement
  close: () => void
}

/** Bottom sheet. Tapping the backdrop closes it. */
export function sheet(title: string, body: Child, opts: { onClose?: () => void; tall?: boolean } = {}): SheetHandle {
  const panel = h('div', { class: `sheet-panel${opts.tall ? ' tall' : ''}`, role: 'dialog', 'aria-label': title })
  const backdrop = h('div', { class: 'sheet-backdrop' }, panel)
  const close = () => {
    backdrop.classList.remove('open')
    setTimeout(() => backdrop.remove(), 180)
    opts.onClose?.()
  }
  panel.appendChild(h('div', { class: 'sheet-grab', 'aria-hidden': 'true' }))
  panel.appendChild(
    h('div', { class: 'sheet-head' }, h('div', { class: 'sheet-title' }, title), iconButton('close', 'Close', close)),
  )
  panel.appendChild(h('div', { class: 'sheet-body' }, body))
  // A sheet opened from a touch on the drawing receives the "click" of that
  // same tap a moment later; without this guard it would close at once.
  const openedAt = performance.now()
  backdrop.addEventListener('click', (e) => {
    if (e.target === backdrop && performance.now() - openedAt > 450) close()
  })
  document.body.appendChild(backdrop)
  requestAnimationFrame(() => backdrop.classList.add('open'))
  return { el: panel, close }
}

export interface ActionItem {
  label: string
  icon?: string
  hint?: string
  danger?: boolean
  action: () => void
}

export function actionSheet(title: string, items: ActionItem[]): SheetHandle {
  const list = h('div', { class: 'action-list' })
  const s = sheet(title, list)
  for (const it of items) {
    list.appendChild(
      h(
        'button',
        {
          class: `action-row${it.danger ? ' danger' : ''}`,
          type: 'button',
          onclick: () => {
            s.close()
            it.action()
          },
        },
        it.icon ? icon(it.icon, 22) : null,
        h('span', { class: 'action-text' }, h('span', null, it.label), it.hint ? h('small', null, it.hint) : null),
      ),
    )
  }
  return s
}

export function confirmDialog(title: string, message: string, okLabel: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    let answered = false
    const s = sheet(
      title,
      h(
        'div',
        { class: 'dialog' },
        h('p', null, message),
        h(
          'div',
          { class: 'dialog-actions' },
          h('button', { class: 'btn ghost', type: 'button', onclick: () => s.close() }, 'Cancel'),
          h(
            'button',
            {
              class: `btn ${danger ? 'danger' : 'primary'}`,
              type: 'button',
              onclick: () => {
                answered = true
                s.close()
                resolve(true)
              },
            },
            okLabel,
          ),
        ),
      ),
      { onClose: () => !answered && resolve(false) },
    )
  })
}

export function promptDialog(
  title: string,
  opts: { label?: string; value?: string; placeholder?: string; okLabel?: string; type?: string; multiline?: boolean } = {},
): Promise<string | null> {
  return new Promise((resolve) => {
    let answered = false
    const input = opts.multiline
      ? h('textarea', { class: 'field', id: 'prompt-field', rows: 3, placeholder: opts.placeholder ?? '' })
      : h('input', {
          class: 'field',
          id: 'prompt-field',
          type: opts.type ?? 'text',
          placeholder: opts.placeholder ?? '',
          autocomplete: 'off',
          autocapitalize: 'sentences',
        })
    input.value = opts.value ?? ''
    const submit = () => {
      answered = true
      const v = input.value
      s.close()
      resolve(v)
    }
    const form = h(
      'form',
      {
        class: 'dialog',
        onsubmit: (e: Event) => {
          e.preventDefault()
          submit()
        },
      },
      opts.label ? h('label', { for: 'prompt-field' }, opts.label) : null,
      input,
      h(
        'div',
        { class: 'dialog-actions' },
        h('button', { class: 'btn ghost', type: 'button', onclick: () => s.close() }, 'Cancel'),
        h('button', { class: 'btn primary', type: 'submit' }, opts.okLabel ?? 'OK'),
      ),
    )
    const s = sheet(title, form, { onClose: () => !answered && resolve(null) })
    setTimeout(() => input.focus(), 60)
  })
}

// ---------------------------------------------------------------- formatting

export function formatBytes(n: number): string {
  if (!isFinite(n) || n < 0) return ''
  if (n < 1024) return `${n} B`
  const units = ['KB', 'MB', 'GB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)} ${units[i]}`
}

export function formatDate(d: Date | number | undefined | null): string {
  if (d == null) return ''
  const date = typeof d === 'number' ? new Date(d) : d
  if (isNaN(date.getTime())) return ''
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}
