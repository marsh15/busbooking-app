import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Route, Routes } from 'react-router-dom'
import { expect, it, vi } from 'vitest'
import { client } from '../lib/api'
import { useSelection } from '../store'
import { renderApp } from '../test/render'
import type { Seat, TripDetail } from '../types'
import { BusDetailsPage } from './BusDetails'

vi.mock('../lib/api', () => ({ client: { trip: vi.fn() } }))

const seat = (number: string, status: Seat['status']): Seat => ({
  id: number,
  number,
  status,
  deck: 1,
  row: 1,
  column: 1,
})

it('drops a picked seat that someone else took, so checkout can continue', async () => {
  vi.mocked(client.trip).mockResolvedValue({
    id: 'trip-1',
    operator: 'Marigold',
    busName: 'Amber Star',
    busType: 'SLEEPER',
    amenities: [],
    fare: 500,
    travelDate: '2030-01-10',
    departureTime: '21:15',
    arrivalTime: '02:15',
    durationMinutes: 300,
    route: { source: { name: 'Kochi' }, destination: { name: 'Chennai' } },
    policy: { rules: [] },
    seats: [seat('1A', 'HELD'), seat('1B', 'AVAILABLE')],
  } as unknown as TripDetail)
  useSelection.setState({ tripId: 'trip-1', seats: ['1A', '1B'] })
  renderApp(
    <Routes>
      <Route path="/bus/:busId" element={<BusDetailsPage />} />
      <Route path="/checkout/:tripId" element={<h1>Checkout</h1>} />
    </Routes>,
    '/bus/bus-1?tripId=trip-1',
  )
  expect(await screen.findByText('1 selected')).toBeInTheDocument()
  expect(screen.getByRole('status')).toHaveTextContent('Seat 1A was just taken by another traveller.')
  await userEvent.click(screen.getByRole('button', { name: /Continue to traveller details/ }))
  expect(await screen.findByRole('heading', { name: 'Checkout' })).toBeInTheDocument()
  expect(useSelection.getState().seats).toEqual(['1B'])
})
