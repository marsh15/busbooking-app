import { useQuery } from '@tanstack/react-query'
import { client } from '../lib/api'

const RETRY_DELAY_MS = 5_000
const MAX_RETRIES = 20

/**
 * The demo API sleeps when idle (Render free tier) and can take about a minute
 * to wake. The static site renders immediately; this gate retries /api/ready
 * for roughly two minutes, then offers a manual retry.
 */
export function ReadyGate({ children }: { children: React.ReactNode }) {
  const ready = useQuery({
    queryKey: ['ready'],
    queryFn: client.ready,
    retry: MAX_RETRIES,
    retryDelay: RETRY_DELAY_MS,
    staleTime: Infinity,
    gcTime: Infinity,
  })

  if (ready.data) return <>{children}</>

  return (
    <div className="ready-gate" role="status" aria-live="polite">
      <div className="ready-gate-card">
        <div className="ready-gate-spinner" aria-hidden="true" />
        <h1>VoyageBus is starting the demo</h1>
        <p>The demo server sleeps when idle and is waking up now. This usually takes under a minute.</p>
        {ready.isError && (
          <>
            <p className="ready-gate-hint">
              It is taking longer than usual. The free demo server may be busy or restarting.
            </p>
            <button type="button" className="primary" onClick={() => void ready.refetch()}>
              Try again
            </button>
          </>
        )}
      </div>
    </div>
  )
}
