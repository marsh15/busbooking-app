import { useQuery } from '@tanstack/react-query'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { apiError, renderApp } from '../test/render'
import { client } from './api'
import { useLogout, useSession } from './session'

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
    renderApp(<Probe loadBookings />)
    expect(await screen.findByText('Asha')).toBeInTheDocument()
    endSession()
    expect(await screen.findByText('signed out')).toBeInTheDocument()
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
