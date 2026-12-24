import { useQuery } from '@tanstack/react-query'
import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError, renderApp } from '../test/render'
import { client } from './api'
import { setSessionUser, useLogout, useSession } from './session'

vi.mock('./api', () => ({ client: { me: vi.fn(), logout: vi.fn(), bookings: vi.fn() } }))

function Probe({ loadBookings = false }: { loadBookings?: boolean }) {
  const user = useSession()
  const logout = useLogout()
  useQuery({ queryKey: ['bookings'], queryFn: () => client.bookings(), enabled: loadBookings && !!user })
  return (
    <button onClick={() => logout.mutate()}>
      {user === undefined ? 'checking' : (user?.name ?? 'signed out')}
    </button>
  )
}

describe('session', () => {
  beforeEach(() => {
    vi.mocked(client.me)
      .mockReset()
      .mockResolvedValue({ user: { id: 'u1', name: 'Asha', email: 'a@x.in' } })
  })

  it('signs the traveller out when any request reports the session has ended', async () => {
    let endSession = () => {}
    vi.mocked(client.bookings).mockImplementation(
      () => new Promise((_, reject) => (endSession = () => reject(apiError(401, 'UNAUTHENTICATED')))),
    )
    const queryClient = renderApp(<Probe loadBookings />)
    expect(await screen.findByText('Asha')).toBeInTheDocument()
    queryClient.setQueryData(['booking', 'group-1'], { pnr: 'VB1' })
    queryClient.setQueryData(['routes'], [])
    endSession()
    expect(await screen.findByText('signed out')).toBeInTheDocument()
    // The next person to sign in here must not see the last one's tickets.
    expect(queryClient.getQueryData(['booking', 'group-1'])).toBeUndefined()
    expect(queryClient.getQueryData(['routes'])).toEqual([])
  })

  it('keeps a completed sign-in when an older session check answers late', async () => {
    let answerLate = () => {}
    vi.mocked(client.me).mockImplementation(
      () => new Promise((_, reject) => (answerLate = () => reject(apiError(401, 'UNAUTHENTICATED')))),
    )
    const queryClient = renderApp(<Probe />)
    await screen.findByText('checking')
    act(() => setSessionUser(queryClient, { id: 'u1', name: 'Asha', email: 'a@x.in' }))
    expect(await screen.findByText('Asha')).toBeInTheDocument()
    // Long enough for the late answer to reach the cache and the screen.
    await act(async () => {
      answerLate()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
    expect(screen.getByText('Asha')).toBeInTheDocument()
  })

  it('forgets the previous traveller’s data on logout', async () => {
    vi.mocked(client.logout).mockResolvedValue({ loggedOut: true })
    const queryClient = renderApp(<Probe />)
    queryClient.setQueryData(['booking', 'group-1'], { pnr: 'VB1' })
    await userEvent.click(await screen.findByText('Asha'))
    expect(await screen.findByText('signed out')).toBeInTheDocument()
    expect(queryClient.getQueryData(['booking', 'group-1'])).toBeUndefined()
  })
})
