import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it, vi } from 'vitest'
import { client } from '../lib/api'
import { apiError, renderApp } from '../test/render'
import type { BookingGroup, CancellationQuote, Ticket } from '../types'
import { ConfirmationPage, MyBookingsPage } from './Bookings'

vi.mock('../lib/api', () => ({
  client: { booking: vi.fn(), bookings: vi.fn(), cancel: vi.fn(), cancellationQuote: vi.fn() },
}))

const ticket = (seatNumber: string) =>
  ({
    id: `ticket-${seatNumber}`,
    seatNumber,
    passengerName: `Rider ${seatNumber}`,
    totalFare: 500,
    status: 'ACTIVE',
    trip: { route: { source: { name: 'Kochi' }, destination: { name: 'Chennai' } } },
  }) as Ticket
const group = {
  id: 'group-1',
  pnr: 'VB1',
  status: 'ACTIVE',
  createdAt: '2030-01-01T00:00:00Z',
  tickets: [ticket('1A'), ticket('1B')],
} as BookingGroup
const quote = {
  eligible: true,
  refundAmount: 450,
  refundPercent: 90,
  windowLabel: '72h+ before departure',
  policy: { operatorName: 'Marigold', version: 1, rules: [] },
} as unknown as CancellationQuote

it('keeps a failed cancellation inside its own dialog and refreshes the list', async () => {
  vi.mocked(client.bookings).mockResolvedValue({
    data: [group],
    pagination: { total: 1, page: 1, pageSize: 20 },
  })
  vi.mocked(client.cancellationQuote).mockResolvedValue(quote)
  vi.mocked(client.cancel).mockRejectedValue(apiError(409, 'TICKET_NOT_ACTIVE', 'Already cancelled.'))
  renderApp(<MyBookingsPage />)

  await userEvent.click(await screen.findByRole('button', { name: 'Cancel ticket for seat 1A' }))
  const confirm = await screen.findByRole('button', { name: 'Confirm cancellation' })
  await waitFor(() => expect(confirm).toBeEnabled())
  await userEvent.click(confirm)
  expect(await screen.findByRole('alert')).toHaveTextContent('Already cancelled.')
  await waitFor(() => expect(client.bookings).toHaveBeenCalledTimes(2))

  await userEvent.click(screen.getByRole('button', { name: 'Keep ticket' }))
  await userEvent.click(screen.getByRole('button', { name: 'Cancel ticket for seat 1B' }))
  const second = screen.getByRole('dialog', { name: 'Cancel seat 1B?' })
  expect(within(second).queryByRole('alert')).not.toBeInTheDocument()
}, 20_000)

it('does not call a cancelled booking reserved', async () => {
  vi.mocked(client.booking).mockResolvedValue({
    ...group,
    status: 'CANCELLED',
    tickets: [{ ...ticket('1A'), status: 'CANCELLED', refundAmount: 1450 }],
  })
  renderApp(<ConfirmationPage />)
  expect(await screen.findByRole('heading', { name: 'These tickets are cancelled.' })).toBeInTheDocument()
  expect(screen.queryByText('Your seats are reserved.')).not.toBeInTheDocument()
  expect(screen.getByText(/Mock refund ₹1,450/)).toBeInTheDocument()
})
