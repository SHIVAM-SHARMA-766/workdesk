import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import { App } from './App'
import { ApiError } from './lib/api'
import './index.css'

const qc = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (n, err) => !(err instanceof ApiError && err.status < 500) && n < 2,
      refetchOnWindowFocus: false,
    },
  },
})

// A 401 anywhere means the session ended, and ip_blocked that this network may
// not work here (any more): re-check auth state so the right screen shows.
qc.getMutationCache().subscribe((ev) => {
  const err = ev.mutation?.state.error
  if (ev.type === 'updated' && err instanceof ApiError && err.code === 'ip_blocked') qc.invalidateQueries({ queryKey: ['me'] })
})
qc.getQueryCache().subscribe((ev) => {
  const err = ev.query.state.error
  if (err instanceof ApiError && (err.status === 401 || err.code === 'ip_blocked') && ev.query.queryKey[0] !== 'me') {
    qc.invalidateQueries({ queryKey: ['me'] })
  }
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
)
