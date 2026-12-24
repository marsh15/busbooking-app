import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, useSearchParams } from 'react-router-dom'
import { client } from '../lib/api'
import { getApiCode } from '../lib/errors'
import { formatDate, formatDuration, formatRupees } from '../lib/format'
import { useTitle } from '../lib/navigation'
import { ArrivalTime } from '../components/ArrivalTime'
import type { TripCard } from '../types'
import { Armchair, ArrowRight, BusFront, Clock3, Snowflake, Wifi } from 'lucide-react'

const fareCaps = [800, 1200, 1600]
const filterLabels: Record<string, (value: string) => string> = {
  busType: (value) => (value === 'SLEEPER' ? 'Sleeper' : 'Seater'),
  isAc: (value) => (value === 'true' ? 'AC' : 'Non-AC'),
  departure: (value) => value.charAt(0).toUpperCase() + value.slice(1),
  maxPrice: (value) => `Up to ${formatRupees(Number(value))}`,
}

export function SearchPage() {
  const [params, setParams] = useSearchParams()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const source = params.get('source') || ''
  const destination = params.get('destination') || ''
  const date = params.get('date') || ''
  const route = useQuery({
    queryKey: ['route', source, destination],
    queryFn: () => client.route(source, destination),
    enabled: Boolean(source && destination),
  })
  // The stored names, so "bangalore" in the URL still reads as Bengaluru.
  const from = route.data?.source.name ?? source
  const to = route.data?.destination.name ?? destination
  useTitle(from && to ? `${from} to ${to}` : 'Search')
  const activeFilters = Object.entries(filterLabels).flatMap(([key, label]) => {
    const value = params.get(key)
    return value ? [{ key, label: label(value) }] : []
  })
  // The search assistant can ask for any cap, not only the ones listed.
  const maxPrice = Number(params.get('maxPrice')) || 0
  const caps =
    maxPrice && !fareCaps.includes(maxPrice) ? [...fareCaps, maxPrice].sort((a, b) => a - b) : fareCaps
  const page = Math.max(1, Number(params.get('page')) || 1)
  const trips = useQuery({
    queryKey: ['trips', route.data?.id, date, params.toString()],
    queryFn: () =>
      client.tripsPage({
        routeId: route.data?.id,
        travelDate: date || undefined,
        maxPrice: params.get('maxPrice') || undefined,
        isAc: params.get('isAc') || undefined,
        busType: params.get('busType') || undefined,
        departure: params.get('departure') || undefined,
        sort: params.get('sort') || undefined,
        page,
        pageSize: 6,
      }),
    enabled: Boolean(route.data?.id),
  })
  const update = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    if (key !== 'page') next.delete('page')
    setParams(next)
  }
  const setPage = (nextPage: number) => update('page', String(nextPage))
  const clearFilters = () => setParams({ source, destination, ...(date ? { date } : {}) })

  if (!source || !destination)
    return (
      <main id="main-content" className="page-shell">
        <div className="empty-state">
          <h1>Where are you heading?</h1>
          <p>Choose an origin and a destination to see buses.</p>
          <Link className="primary inline" to="/">
            Start a search
          </Link>
        </div>
      </main>
    )

  const failure = route.error ?? trips.error
  const unknownRoute = getApiCode(failure) === 'ROUTE_NOT_FOUND'
  return (
    <main id="main-content" className="page-shell">
      <div className="crumb">
        <Link to="/">Home</Link> <span>›</span> Search
      </div>
      <div className="search-title">
        <div>
          <p className="eyebrow">Your journey</p>
          <h1>
            {from} <span>→</span> {to}
          </h1>
          <p>
            {date ? formatDate(date) : 'Any date'} · {trips.data?.pagination.total ?? '—'} buses found
          </p>
        </div>
        <Link
          className="outline-button"
          to={`/?${new URLSearchParams({ source: from, destination: to, ...(date ? { date } : {}) })}`}
        >
          Modify search
        </Link>
      </div>
      <div className="results-layout">
        {activeFilters.length > 0 && (
          <ul className="chips active-filters" aria-label="Active filters">
            {activeFilters.map(({ key, label }) => (
              <li key={key}>
                <button type="button" aria-label={`Remove filter: ${label}`} onClick={() => update(key, '')}>
                  {label} <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        <button
          type="button"
          className="outline-button filters-toggle"
          aria-expanded={filtersOpen}
          aria-controls="search-filters"
          onClick={() => setFiltersOpen((open) => !open)}
        >
          {filtersOpen ? 'Hide filters' : 'Filter and sort'}
          {activeFilters.length > 0 && ` (${activeFilters.length} active)`}
        </button>
        <aside id="search-filters" className="filters" data-open={filtersOpen || undefined}>
          <h2>Refine results</h2>
          <label>
            Sort by
            <select
              value={params.get('sort') === 'price' ? 'price' : ''}
              onChange={(event) => update('sort', event.target.value)}
            >
              <option value="">Earliest departure</option>
              <option value="price">Lowest fare</option>
            </select>
          </label>
          <label>
            Bus type
            <select
              value={params.get('busType') || ''}
              onChange={(event) => update('busType', event.target.value)}
            >
              <option value="">All buses</option>
              <option value="SLEEPER">Sleeper</option>
              <option value="SEATER">Seater</option>
            </select>
          </label>
          <label>
            Comfort
            <select value={params.get('isAc') || ''} onChange={(event) => update('isAc', event.target.value)}>
              <option value="">AC & non-AC</option>
              <option value="true">AC</option>
              <option value="false">Non-AC</option>
            </select>
          </label>
          <label>
            Departure
            <select
              value={params.get('departure') || ''}
              onChange={(event) => update('departure', event.target.value)}
            >
              <option value="">Any time</option>
              <option value="morning">Morning</option>
              <option value="afternoon">Afternoon</option>
              <option value="evening">Evening</option>
              <option value="night">Night</option>
            </select>
          </label>
          <label>
            Max fare
            <select value={maxPrice || ''} onChange={(event) => update('maxPrice', event.target.value)}>
              <option value="">Any price</option>
              {caps.map((cap) => (
                <option value={cap} key={cap}>
                  Up to {formatRupees(cap)}
                </option>
              ))}
            </select>
          </label>
          <button className="link-button" onClick={clearFilters}>
            Clear filters
          </button>
        </aside>
        <section aria-live="polite" className="trip-results">
          {(route.isLoading || trips.isLoading) && (
            <>
              <div className="skeleton card-skeleton" />
              <div className="skeleton card-skeleton" />
              <div className="skeleton card-skeleton" />
            </>
          )}
          {failure && (
            <div className="empty-state">
              <h2>{unknownRoute ? 'We don’t run this route yet.' : 'We couldn’t load these buses.'}</h2>
              {unknownRoute ? (
                <>
                  <p>Try one of the popular corridors or adjust your search.</p>
                  <Link className="primary inline" to="/">
                    Back to search
                  </Link>
                </>
              ) : (
                <button
                  type="button"
                  className="primary"
                  onClick={() => void (route.isError ? route.refetch() : trips.refetch())}
                >
                  Try again
                </button>
              )}
            </div>
          )}
          {trips.data?.data.length === 0 && (
            <div className="empty-state">
              <h2>
                {activeFilters.length > 0
                  ? 'No buses found for these filters.'
                  : 'No buses found on this date.'}
              </h2>
              <p>Try a different time, price, or travel date.</p>
              {activeFilters.length > 0 && (
                <button className="primary" onClick={clearFilters}>
                  Clear filters
                </button>
              )}{' '}
              {date && (
                <button className="outline-button" onClick={() => update('date', '')}>
                  See all dates
                </button>
              )}
            </div>
          )}
          {trips.data?.data.map((trip) => (
            <TripCardView key={trip.id} trip={trip} showDate={!date} />
          ))}
          {trips.data && trips.data.pagination.total > trips.data.pagination.pageSize && (
            <nav className="pagination" aria-label="Search result pages">
              <button className="outline-button" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Previous
              </button>
              <span>
                Page {page} of {Math.ceil(trips.data.pagination.total / trips.data.pagination.pageSize)}
              </span>
              <button
                className="outline-button"
                disabled={page * trips.data.pagination.pageSize >= trips.data.pagination.total}
                onClick={() => setPage(page + 1)}
              >
                Next
              </button>
            </nav>
          )}
        </section>
      </div>
    </main>
  )
}
function TripCardView({ trip, showDate }: { trip: TripCard; showDate: boolean }) {
  return (
    <article className="trip-card">
      <div className="operator">
        <span className="operator-icon">
          <BusFront />
        </span>
        <div>
          <h2>{trip.busName}</h2>
          <p>
            {trip.operator} · {trip.busType.toLowerCase()} · {trip.isAc ? 'AC' : 'Non-AC'}
          </p>
        </div>
      </div>
      <div className="timing">
        {showDate && <small>{formatDate(trip.travelDate)}</small>}
        <b>{trip.departureTime}</b>
        <span>
          <Clock3 /> {formatDuration(trip.durationMinutes)}
        </span>
        <b>
          <ArrivalTime trip={trip} />
        </b>
      </div>
      <div className="trip-meta">
        <span>
          <Armchair /> {trip.availableSeats} seats left
        </span>
        <span className="amenity-row">
          {trip.isAc && <Snowflake aria-label="Air conditioned" />}
          {trip.amenities.includes('Wi-Fi') && <Wifi aria-label="Wi-Fi" />}
          {trip.amenities.slice(0, 2).join(' · ')}
        </span>
      </div>
      <div className="price">
        <strong>{formatRupees(trip.fare)}</strong>
        <span>per seat</span>
      </div>
      <Link className="primary" to={`/bus/${trip.busId}?tripId=${trip.id}`}>
        View seats <ArrowRight />
      </Link>
    </article>
  )
}
