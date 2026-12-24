import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { client } from './api'
import { getApiStatus } from './errors'
import type { User } from '../types'

const sessionKey = ['me']

export function setSessionUser(queryClient: QueryClient, user: User | null) {
  // A slow session check that started earlier must not overwrite this answer.
  void queryClient.cancelQueries({ queryKey: sessionKey })
  queryClient.setQueryData(sessionKey, user)
}

// What an anonymous visitor may see too. Trip details are left out because they
// mark the seats this traveller holds.
const publicQueries = new Set<unknown>(['me', 'ready', 'config', 'routes', 'route', 'trips'])

/** Signs out in this tab and drops everything the previous traveller could see. */
export function endSession(queryClient: QueryClient) {
  setSessionUser(queryClient, null)
  queryClient.removeQueries({ predicate: (query) => !publicQueries.has(query.queryKey[0]) })
}

/**
 * The query cache is the only record of who is signed in. `undefined` means
 * still checking, `null` means signed out.
 */
export function useSession() {
  const { data, isError } = useQuery({
    queryKey: sessionKey,
    queryFn: async () => {
      try {
        return (await client.me()).user
      } catch (error) {
        if (getApiStatus(error) === 401) return null
        throw error
      }
    },
    staleTime: Infinity,
  })
  // An unreachable API cannot confirm a session, so treat it as signed out.
  return isError && data === undefined ? null : data
}

export function useLogout() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: client.logout,
    onSuccess: () => endSession(queryClient),
  })
}
