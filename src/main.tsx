import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import { App } from './App'
import './styles/global.css'
import './styles/home.css'
import './styles/capture.css'
import './styles/edit.css'

registerSW({ immediate: true })

// Stop iOS page-level pinch zoom; the editor handles its own pinch gestures.
document.addEventListener('gesturestart', (e) => e.preventDefault())
document.addEventListener('dblclick', (e) => e.preventDefault(), { passive: false })

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
