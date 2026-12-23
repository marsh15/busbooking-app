import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { client } from '../lib/api'
import { useSelection } from '../store'
import { apiError, renderApp } from '../test/render'
import type { BookingGroup, CheckoutResult, SeatHold } from '../types'
import { CheckoutPage } from './Checkout'

vi.mock('../lib/api', () => ({
  client: {
    tripById: vi.fn().mockResolvedValue({ busId: 'bus-1', id: 'trip-1', policy: null }),
    hold: vi.fn(),
    getHold: vi.fn(),
    releaseHold: vi.fn(),
    confirm: vi.fn(),
    getAttempt: vi.fn(),
  },
}))

const activeHold: SeatHold = {
  id: 'hold-1',
  tripId: 'trip-1',
  state: 'ACTIVE',
  expiresAt: new Date(Date.now() + 9 * 60_000).toISOString(),
  expiresInMs: 9 * 60_000,
  farePerSeat: 1020,
  seatNumbers: ['1A', '1B'],
  trip: {
    id: 'trip-1',
    busName: 'Amber Star',
    operator: 'Marigold Trail Travels',
    travelDate: '2030-01-10',
    departureTime: '07:30',
    arrivalTime: '13:30',
    route: 'Hyderabad → Vijayawada',
  },
}
const attempt = (status: CheckoutResult['attempt']['status'], booking?: BookingGroup): CheckoutResult => ({
  attempt: { id: 'attempt-1', status, amount: 2040, message: `Payment ${status}` },
  booking,
})
const booking = { id: 'group-1', pnr: 'VB1', status: 'ACTIVE', createdAt: '', tickets: [] } as BookingGroup

const renderCheckout = (path = '/checkout/trip-1') =>
  renderApp(
    <Routes>
      <Route path="/checkout/:tripId" element={<CheckoutPage />} />
      <Route path="/booking-confirmation/:id" element={<h1>Confirmed</h1>} />
    </Routes>,
    path,
  )

async function payFor(names = ['Asha Rao', 'Vikram Rao']) {
  const user = userEvent.setup()
  const inputs = await screen.findAllByLabelText('Full name')
  for (const [index, name] of names.entries()) {
    await user.clear(inputs[index])
    await user.type(inputs[index], name)
  }
  await user.click(screen.getByRole('button', { name: /Confirm simulated payment/ }))
  return user
}

describe('CheckoutPage', () => {
  beforeEach(() => {
    useSelection.setState({ tripId: 'trip-1', seats: ['1A', '1B'] })
    for (const mock of [client.hold, client.getHold, client.confirm, client.getAttempt])
      vi.mocked(mock).mockReset()
    vi.mocked(client.hold).mockResolvedValue(activeHold)
    vi.mocked(client.getHold).mockResolvedValue(activeHold)
    sessionStorage.clear()
  })

  it('holds the selected seats once, then takes the traveller to the confirmation', async () => {
    vi.mocked(client.confirm).mockResolvedValue(attempt('SUCCEEDED', booking))
    renderCheckout()
    expect(await screen.findByRole('timer')).toHaveTextContent('09:00')
    expect(client.hold).toHaveBeenCalledExactlyOnceWith('trip-1', ['1A', '1B'])
    await payFor()
    expect(await screen.findByRole('heading', { name: 'Confirmed' })).toBeInTheDocument()
    expect(useSelection.getState().seats).toEqual([])
  }, 20_000)

  it('follows a pending payment to its result', async () => {
    vi.mocked(client.confirm).mockResolvedValue(attempt('PENDING'))
    vi.mocked(client.getAttempt).mockResolvedValue(attempt('SUCCEEDED', booking))
    renderCheckout()
    await payFor()
    expect(await screen.findByRole('heading', { name: 'Confirmed' })).toBeInTheDocument()
  }, 20_000)

  it('uses a new payment key after a decline', async () => {
    vi.mocked(client.confirm).mockResolvedValue(attempt('FAILED'))
    renderCheckout()
    const user = await payFor()
    expect(await screen.findByText('The simulated payment was declined.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Confirm simulated payment/ }))
    await waitFor(() => expect(client.confirm).toHaveBeenCalledTimes(2))
    const keys = vi.mocked(client.confirm).mock.calls.map(([, , key]) => key)
    expect(keys[0]).not.toBe(keys[1])
  }, 20_000)

  it('recovers when details change after an interrupted payment', async () => {
    vi.mocked(client.confirm)
      .mockRejectedValueOnce(apiError(409, 'IDEMPOTENCY_KEY_REUSED'))
      .mockResolvedValue(attempt('SUCCEEDED', booking))
    renderCheckout()
    const user = await payFor()
    expect(await screen.findByText('Confirmation did not go through.')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /Confirm simulated payment/ }))
    expect(await screen.findByRole('heading', { name: 'Confirmed' })).toBeInTheDocument()
  }, 20_000)

  it('explains a payment that finished after the hold ended', async () => {
    vi.mocked(client.confirm).mockResolvedValue(attempt('RECONCILIATION_REQUIRED'))
    renderCheckout()
    await payFor()
    expect(
      await screen.findByRole('heading', { name: 'Your hold on these seats has ended' }),
    ).toBeInTheDocument()
  }, 20_000)

  it('explains the hold has ended when the server reports it expired', async () => {
    vi.mocked(client.getHold).mockResolvedValue({ ...activeHold, state: 'EXPIRED', expiresInMs: 0 })
    renderCheckout('/checkout/trip-1?hold=hold-1')
    expect(
      await screen.findByRole('heading', { name: 'Your hold on these seats has ended' }),
    ).toBeInTheDocument()
    expect(client.hold).not.toHaveBeenCalled()
  })

  it('shows a way forward instead of a blank page when the hold cannot be opened', async () => {
    vi.mocked(client.getHold).mockRejectedValue(apiError(404, 'HOLD_NOT_FOUND', 'No such hold.'))
    renderCheckout('/checkout/trip-1?hold=someone-elses')
    expect(await screen.findByRole('heading', { name: 'We couldn’t open this checkout' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Choose seats again' })).toBeInTheDocument()
  })

  it('only blames another traveller when the seats really were taken', async () => {
    vi.mocked(client.hold).mockRejectedValue(apiError(503, 'BUSY', 'Please try again.'))
    renderCheckout()
    expect(await screen.findByRole('heading', { name: 'We couldn’t reserve your seats' })).toBeInTheDocument()
  })

  it('does not carry seats into checkout for another trip', () => {
    renderCheckout('/checkout/trip-2')
    expect(screen.getByRole('heading', { name: 'Choose seats first' })).toBeInTheDocument()
    expect(client.hold).not.toHaveBeenCalled()
  })
})
