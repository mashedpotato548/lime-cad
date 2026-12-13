import './fonts.css'
import './styles.css'
import { initNav } from './nav'
import { requestPersistence } from './store'
import { createHomeView } from './views/home'

const app = document.getElementById('app')!
initNav(app, createHomeView())
requestPersistence()

// Block the page-level pinch zoom so only the viewers react to two fingers.
document.addEventListener('gesturestart', (e) => e.preventDefault())
document.addEventListener('dblclick', (e) => e.preventDefault())

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true })).catch(() => {})
}
