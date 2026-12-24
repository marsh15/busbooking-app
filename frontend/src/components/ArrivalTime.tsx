import { daysToArrival } from '../lib/format'
import type { TripCard } from '../types'

/** Arrival time, marked when the bus gets in on a later day. */
export function ArrivalTime({
  trip,
}: {
  trip: Pick<TripCard, 'departureTime' | 'arrivalTime' | 'durationMinutes'>
}) {
  const days = daysToArrival(trip)
  return (
    <>
      {trip.arrivalTime}
      {days > 0 && (
        <sup className="next-day">
          <span aria-hidden="true">+{days}</span>
          <span className="sr-only"> {days === 1 ? 'the next day' : `${days} days later`}</span>
        </sup>
      )}
    </>
  )
}
