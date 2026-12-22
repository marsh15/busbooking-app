import { MutationCache, QueryCache, QueryClient } from '@tanstack/react-query'
import { getApiStatus } from './errors'
import { setSessionUser } from './session'

/** Any 401 means the session ended, wherever it surfaced. */
export function createQueryClient() {
  const onError = (error: unknown) => {
    if (getApiStatus(error) === 401) setSessionUser(queryClient, null)
  }
  const queryClient: QueryClient = new QueryClient({
    queryCache: new QueryCache({ onError }),
    mutationCache: new MutationCache({ onError }),
    defaultOptions: {
      queries: {
        refetchOnWindowFocus: false,
        // A 4xx answer will not change by asking again.
        retry: (failures, error) => failures < 2 && (getApiStatus(error) ?? 500) >= 500,
      },
    },
  })
  return queryClient
}
