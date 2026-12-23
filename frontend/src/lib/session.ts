import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { client } from './api'
import { getApiStatus } from './errors'
import type { User } from '../types'

const sessionKey = ['me']

export function setSessionUser(queryClient: QueryClient, user: User | null) {
  queryClient.setQueryData(sessionKey, user)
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
    onSuccess: () => {
      setSessionUser(queryClient, null)
      // Drop everything the previous traveller could see.
      queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== sessionKey[0] })
    },
  })
}
