const KOLKATA_OFFSET_MINUTES = 330

/** Calendar date in Asia/Kolkata, independent of the host's time zone. */
export function istDate(date = new Date()): string {
  return new Date(date.getTime() + KOLKATA_OFFSET_MINUTES * 60_000).toISOString().slice(0, 10)
}

/** Wall-clock time in Asia/Kolkata as HH:MM, matching Trip.departureTime. */
export function istTime(date = new Date()): string {
  return new Date(date.getTime() + KOLKATA_OFFSET_MINUTES * 60_000).toISOString().slice(11, 16)
}

export function addDays(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

/** Absolute departure instant for a trip: UTC-midnight travelDate + IST departure time. */
export function departureInstant(trip: { travelDate: Date | string; departureTime: string }): number {
  const travelDate =
    typeof trip.travelDate === 'string' ? trip.travelDate : trip.travelDate.toISOString().slice(0, 10)
  return new Date(`${travelDate}T${trip.departureTime}:00+05:30`).getTime()
}

export function hasDeparted(
  trip: { travelDate: Date | string; departureTime: string },
  now = Date.now(),
): boolean {
  return departureInstant(trip) <= now
}
