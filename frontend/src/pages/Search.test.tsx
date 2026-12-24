import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import { client } from '../lib/api'
import { renderApp } from '../test/render'
import type { TripCard } from '../types'
import { SearchPage } from './Search'

vi.mock('../lib/api', () => ({ client: { route: vi.fn(), tripsPage: vi.fn() } }))

const route = { id: 'route-1', source: { name: 'Hyderabad' }, destination: { name: 'Bengaluru' } }
const trip: TripCard = {
  id: 'trip-1',
  busId: 'bus-1',
  busName: 'Night Rider',
  operator: 'Marigold',
  route,
  travelDate: '2030-01-10',
  departureTime: '21:15',
  arrivalTime: '03:10',
  durationMinutes: 355,
  fare: 960,
  isAc: false,
  busType: 'SLEEPER',
  amenities: [],
  availableSeats: 24,
}

beforeEach(() => {
  vi.mocked(client.route).mockResolvedValue(route)
  vi.mocked(client.tripsPage)
    .mockReset()
    .mockResolvedValue({ data: [trip], pagination: { total: 1, page: 1, pageSize: 6 } })
})

it('shows a fare cap from the search assistant that is not in the usual list', async () => {
  renderApp(<SearchPage />, '/search?source=Hyderabad&destination=Bengaluru&maxPrice=1000')
  const select = screen.getByLabelText('Max fare')
  expect(select).toHaveDisplayValue('Up to ₹1,000')
  await userEvent.selectOptions(select, 'Any price')
  await screen.findByText('Night Rider')
  expect(vi.mocked(client.tripsPage).mock.lastCall![0].maxPrice).toBeUndefined()
})

it('names the city it found and tells trips on different days apart', async () => {
  renderApp(<SearchPage />, '/search?source=hyd&destination=bangalore')
  expect(await screen.findByRole('heading', { name: 'Hyderabad → Bengaluru' })).toBeInTheDocument()
  const card = within(await screen.findByRole('article'))
  expect(card.getByText('Thu, 10 Jan, 2030')).toBeInTheDocument()
  expect(card.getByText('the next day')).toBeInTheDocument()
})

it('counts active filters on the button that opens them on a phone', async () => {
  renderApp(<SearchPage />, '/search?source=Hyderabad&destination=Bengaluru&isAc=true&busType=SLEEPER')
  const toggle = screen.getByRole('button', { name: 'Filter and sort (2 active)' })
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await userEvent.click(toggle)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
})

it('removes one filter from its chip', async () => {
  renderApp(<SearchPage />, '/search?source=Hyderabad&destination=Bengaluru&isAc=false&departure=night')
  await userEvent.click(screen.getByRole('button', { name: 'Remove filter: Non-AC' }))
  expect(screen.queryByRole('button', { name: 'Remove filter: Non-AC' })).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: 'Remove filter: Night' })).toBeInTheDocument()
})

it('offers other dates when the date is the reason nothing was found', async () => {
  vi.mocked(client.tripsPage).mockImplementation(async ({ travelDate }) => ({
    data: travelDate ? [] : [trip],
    pagination: { total: travelDate ? 0 : 1, page: 1, pageSize: 6 },
  }))
  renderApp(<SearchPage />, '/search?source=Hyderabad&destination=Bengaluru&date=2031-02-01')
  const seeAll = await screen.findByRole('button', { name: 'See all dates' })
  expect(
    within(seeAll.closest('div')!).queryByRole('button', { name: 'Clear filters' }),
  ).not.toBeInTheDocument()
  await userEvent.click(seeAll)
  expect(await screen.findByText('Night Rider')).toBeInTheDocument()
})
