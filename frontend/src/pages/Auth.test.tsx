import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes, useLocation } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { client } from '../lib/api'
import { apiError, renderApp } from '../test/render'
import { AuthPage } from './Auth'

vi.mock('../lib/api', () => ({
  client: { me: vi.fn(), config: vi.fn(), login: vi.fn(), register: vi.fn(), startDemo: vi.fn() },
}))

const from = '/checkout/trip-1?offer=summer#passengers'

function LocationProbe() {
  const location = useLocation()
  return (
    <output>
      {location.pathname + location.search + location.hash} {JSON.stringify(location.state)}
    </output>
  )
}

const renderAuth = (mode: 'login' | 'register') =>
  renderApp(
    <Routes>
      <Route path={`/${mode}`} element={<AuthPage mode={mode} />} />
      <Route path="*" element={<LocationProbe />} />
    </Routes>,
    { pathname: `/${mode}`, state: { from } },
  )

describe('AuthPage', () => {
  beforeEach(() => {
    vi.mocked(client.me).mockReset().mockRejectedValue(apiError(401, 'UNAUTHENTICATED'))
    vi.mocked(client.config).mockReset().mockResolvedValue({ registrationEnabled: true })
  })

  it('keeps the post-auth destination when switching to registration', async () => {
    renderAuth('login')
    await userEvent.click(await screen.findByRole('link', { name: 'Create one' }))
    expect(screen.getByRole('status')).toHaveTextContent(`/register {"from":"${from}"}`)
  })

  it('returns to the interrupted page once a demo session starts', async () => {
    vi.mocked(client.startDemo).mockResolvedValue({ user: { id: 'u1', name: 'Demo', email: 'd@x.in' } })
    renderAuth('login')
    await userEvent.click(screen.getByRole('button', { name: /Start a private demo session/ }))
    expect(await screen.findByRole('status')).toHaveTextContent(from)
  })

  it('offers the demo instead of a form that must fail when registration is closed', async () => {
    vi.mocked(client.config).mockResolvedValue({ registrationEnabled: false })
    renderAuth('register')
    expect(await screen.findByText(/New accounts are closed/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument()
  })
})
