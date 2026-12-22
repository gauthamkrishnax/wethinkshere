import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

if ('serviceWorker' in navigator) {
  // The worker only shows notifications; it never caches private media.
  navigator.serviceWorker.register('/sw.js').catch(error => console.error('Could not register the service worker.', error))
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
