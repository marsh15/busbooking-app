import type { TripCard } from '../types'

const dayFormat = new Intl.DateTimeFormat('en-IN', {
  timeZone: 'UTC',
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

/** A calendar date such as 2026-12-26. It has no time, so no zone may shift it. */
export function formatDate(date: string) {
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isNaN(parsed.getTime()) ? date : dayFormat.format(parsed)
}

export const formatDuration = (minutes: number) => `${Math.floor(minutes / 60)}h ${minutes % 60}m`

export const formatRupees = (amount: number) => `₹${amount.toLocaleString('en-IN')}`

/** How many midnights the journey crosses: a 21:15 bus arriving 02:15 is 1. */
export function daysToArrival(trip: Pick<TripCard, 'departureTime' | 'durationMinutes'>) {
  const [hours, minutes] = trip.departureTime.split(':').map(Number)
  return Math.floor((hours * 60 + minutes + trip.durationMinutes) / (24 * 60))
}
