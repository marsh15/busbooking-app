import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { client } from '../lib/api'
import { getApiCode } from '../lib/errors'
import { closingWindow, policyWindows } from '../lib/policy'
import { SeatMap } from '../components/SeatMap'
import { useSelectedSeats, useSelection } from '../store'

export function BusDetailsPage() {
  const { busId = '' } = useParams()
  const [params] = useSearchParams()
  const tripId = params.get('tripId') || ''
  const navigate = useNavigate()
  const picked = useSelectedSeats(tripId)
  const select = useSelection((state) => state.select)
  const trip = useQuery({
    queryKey: ['trip', busId, tripId],
    queryFn: () => client.trip(busId, tripId),
    // Keep the map honest while the traveller decides; pauses in a hidden tab.
    refetchInterval: 15_000,
  })
  if (trip.isLoading)
    return (
      <main id="main-content" className="page-shell">
        <div className="skeleton detail-skeleton" />
      </main>
    )
  if (!trip.data)
    return (
      <main id="main-content" className="page-shell">
        <div className="empty-state">
          <h1>
            {getApiCode(trip.error) === 'TRIP_NOT_FOUND'
              ? 'This trip has moved on.'
              : 'We couldn’t load this trip.'}
          </h1>
          <Link className="primary inline" to="/">
            Find another bus
          </Link>
        </div>
      </main>
    )
  const item = trip.data
  // A picked seat can be taken by someone else. Its button is then disabled, so
  // drop it here or the traveller could never unselect it.
  const selected = picked.filter((number) => {
    const seat = item.seats.find((candidate) => candidate.number === number)
    return seat?.status === 'AVAILABLE' || seat?.heldByYou
  })
  return (
    <main id="main-content" className="page-shell">
      <div className="crumb">
        <Link to="/">Home</Link> <span>›</span>{' '}
        <Link
          to={`/search?source=${item.route.source.name}&destination=${item.route.destination.name}&date=${item.travelDate}`}
        >
          Results
        </Link>{' '}
        <span>›</span> Choose seats
      </div>
      <section className="bus-header">
        <div>
          <p className="eyebrow">{item.operator}</p>
          <h1>{item.busName}</h1>
          <p>
            {item.busType.toLowerCase()} · {item.isAc ? 'Air conditioned' : 'Non-AC'} · {item.travelDate}
          </p>
        </div>
        <div className="journey-line">
          <b>
            {item.departureTime}
            <small>{item.route.source.name}</small>
          </b>
          <span>
            — {Math.floor(item.durationMinutes / 60)}h {item.durationMinutes % 60}m —
          </span>
          <b>
            {item.arrivalTime}
            <small>{item.route.destination.name}</small>
          </b>
        </div>
      </section>
      <div className="detail-layout">
        <SeatMap seats={item.seats} selected={selected} onChange={(seats) => select(tripId, seats)} />
        <aside className="trip-summary">
          <p className="eyebrow">YOUR SELECTION</p>
          <h2>{selected.length ? selected.join(', ') : 'No seats yet'}</h2>
          <p>₹{(item.fare * selected.length).toLocaleString('en-IN')} total</p>
          <button
            className="primary wide"
            disabled={!selected.length}
            onClick={() => {
              select(tripId, selected)
              navigate(`/checkout/${item.id}`)
            }}
          >
            Continue to traveller details →
          </button>
          <hr />
          <h3>On board</h3>
          <ul>
            {item.amenities.map((amenity) => (
              <li key={amenity}>✓ {amenity}</li>
            ))}
          </ul>
          <h3>Cancellation policy</h3>
          <ul className="policy-windows">
            {policyWindows(item.policy).map((line) => (
              <li key={line}>{line}</li>
            ))}
            <li className="muted">{closingWindow(item.policy)}</li>
          </ul>
        </aside>
      </div>
    </main>
  )
}
