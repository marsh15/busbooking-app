import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import { BrowserRouter } from 'react-router-dom'
import './index.css'
import './overrides.css'
import App from './App.tsx'
import { ErrorBoundary } from './components/ErrorBoundary.tsx'
import { ReadyGate } from './components/ReadyGate.tsx'
import { createQueryClient } from './lib/query-client.ts'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={createQueryClient()}>
        <ReadyGate>
          <BrowserRouter>
            <App />
          </BrowserRouter>
        </ReadyGate>
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
)
