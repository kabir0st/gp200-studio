import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { AudioEngineProvider } from '@/components/AudioEngineProvider'
import { Gp1x0Route } from '@/components/gp1x0/Gp1x0Route'
import { registerServiceWorker } from '@/core/registerServiceWorker'

// The GP-150 / GP-180 page is separate from the GP-200 editor: it has its own MIDI code and no audio engine, and its
// code is only fetched when someone opens it. Trailing slash or not, like App.tsx's atPath.
const GP1X0_PATH = `${import.meta.env.BASE_URL}gp150-gp180`
const strip = (path: string) => path.replace(/\/+$/, '')
const onGp1x0Page = strip(window.location.pathname) === strip(GP1X0_PATH)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {onGp1x0Page ? (
      <Gp1x0Route />
    ) : (
      <AudioEngineProvider>
        <App />
      </AudioEngineProvider>
    )}
  </StrictMode>,
)

registerServiceWorker()
