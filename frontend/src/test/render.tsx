import { QueryClientProvider } from '@tanstack/react-query'
import { render } from '@testing-library/react'
import { AxiosError, type AxiosResponse } from 'axios'
import type { ReactNode } from 'react'
import { MemoryRouter, type InitialEntry } from 'react-router-dom'
import { createQueryClient } from '../lib/query-client'

/** Renders with the app's real query client, so session and retry rules apply. */
export function renderApp(ui: ReactNode, entry: InitialEntry = '/') {
  const queryClient = createQueryClient()
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[entry]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
  return queryClient
}

export const apiError = (status: number, code: string, message = code) =>
  new AxiosError(message, undefined, undefined, undefined, {
    status,
    data: { error: { code, message } },
  } as AxiosResponse)
