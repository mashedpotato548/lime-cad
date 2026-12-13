// A minimal view stack wired to browser history, so the iOS edge-swipe "back"
// gesture and our own back buttons behave the same way.

export interface View {
  el: HTMLElement
  onShow?: () => void
  onHide?: () => void
  destroy?: () => void
}

const stack: View[] = []
let root: HTMLElement

export function initNav(rootEl: HTMLElement, home: View) {
  root = rootEl
  stack.push(home)
  root.appendChild(home.el)
  home.onShow?.()
  history.replaceState({ depth: 0 }, '')
  window.addEventListener('popstate', () => {
    // Close any open sheet first; views are popped by history.
    document.querySelectorAll('.sheet-backdrop').forEach((s) => s.remove())
    if (stack.length > 1) {
      const top = stack.pop()!
      top.onHide?.()
      top.destroy?.()
      top.el.remove()
      const prev = stack[stack.length - 1]
      prev.el.dataset.enter = 'back'
      prev.el.hidden = false
      prev.onShow?.()
    }
  })
}

export function pushView(view: View) {
  const prev = stack[stack.length - 1]
  prev.onHide?.()
  prev.el.hidden = true
  stack.push(view)
  view.el.dataset.enter = 'forward'
  root.appendChild(view.el)
  history.pushState({ depth: stack.length - 1 }, '')
  view.onShow?.()
}

export function goBack() {
  if (stack.length > 1) history.back()
}
