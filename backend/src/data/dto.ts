import type { Prisma } from '@prisma/client'
import { parseRules } from '../services/policies.js'

const routeInclude = { include: { source: true, destination: true } } as const
const busInclude = { include: { operator: true } } as const

/** Search results only need seat availability, not who holds each seat. */
export const tripCardInclude = {
  route: routeInclude,
  bus: busInclude,
  seats: { select: { status: true, holdExpiresAt: true } },
} satisfies Prisma.TripInclude

export const tripDetailInclude = {
  route: routeInclude,
  bus: busInclude,
  policy: { include: { operator: true } },
  seats: {
    orderBy: [{ row: 'asc' }, { column: 'asc' }],
    include: { hold: { select: { userId: true } } },
  },
} satisfies Prisma.TripInclude

export const bookingGroupInclude = {
  bookings: {
    orderBy: { seatNumber: 'asc' },
    include: { trip: { include: { route: routeInclude, bus: busInclude } } },
  },
} satisfies Prisma.BookingGroupInclude

type TripCardRecord = Prisma.TripGetPayload<{ include: typeof tripCardInclude }>
type TripDetailRecord = Prisma.TripGetPayload<{ include: typeof tripDetailInclude }>
type BookingGroupRecord = Prisma.BookingGroupGetPayload<{ include: typeof bookingGroupInclude }>
type SeatState = { status: 'AVAILABLE' | 'HELD' | 'BOOKED'; holdExpiresAt: Date | null }

const isoDate = (date: Date) => date.toISOString().slice(0, 10)

export function routeDto(route: TripCardRecord['route']) {
  return {
    id: route.id,
    source: { id: route.source.id, name: route.source.name },
    destination: { id: route.destination.id, name: route.destination.name },
  }
}

/**
 * A held seat whose expiry has passed is logically available without any
 * cleanup job; the authoritative claim still happens through conditional
 * writes in the hold service.
 */
export function effectiveSeatStatus(seat: SeatState, now = Date.now()): SeatState['status'] {
  const holdLapsed = seat.status === 'HELD' && (!seat.holdExpiresAt || seat.holdExpiresAt.getTime() <= now)
  return holdLapsed ? 'AVAILABLE' : seat.status
}

function seatDto(seat: TripDetailRecord['seats'][number], viewerId?: string) {
  const status = effectiveSeatStatus(seat)
  const heldByYou = status === 'HELD' && !!viewerId && seat.hold?.userId === viewerId
  return {
    id: seat.id,
    number: seat.seatNumber,
    deck: seat.deck,
    row: seat.row,
    column: seat.column,
    status,
    ...(heldByYou ? { heldByYou: true } : {}),
  }
}

export function tripCardDto(trip: TripCardRecord) {
  return {
    id: trip.id,
    busId: trip.bus.id,
    busName: trip.bus.name,
    operator: trip.bus.operator.name,
    route: routeDto(trip.route),
    travelDate: isoDate(trip.travelDate),
    departureTime: trip.departureTime,
    arrivalTime: trip.arrivalTime,
    durationMinutes: trip.durationMinutes,
    fare: trip.fare.toNumber(),
    isAc: trip.bus.isAc,
    busType: trip.bus.type,
    amenities: Array.isArray(trip.bus.amenities) ? trip.bus.amenities : [],
    availableSeats: trip.seats.filter((seat) => effectiveSeatStatus(seat) === 'AVAILABLE').length,
  }
}

export function tripDetailDto(trip: TripDetailRecord, viewerId?: string) {
  return {
    ...tripCardDto(trip),
    seats: trip.seats.map((seat) => seatDto(seat, viewerId)),
    policy: {
      operatorName: trip.policy.operator.name,
      version: trip.policy.version,
      rules: parseRules(trip.policy.rules),
    },
  }
}

/**
 * Derived from the tickets on every read, never stored: a stored copy has to be
 * kept in step by every cancellation, including concurrent ones.
 */
export function groupStatus(tickets: Array<{ status: 'ACTIVE' | 'CANCELLED' }>) {
  const active = tickets.filter((ticket) => ticket.status === 'ACTIVE').length
  if (active === 0) return 'CANCELLED'
  return active < tickets.length ? 'PARTIALLY_CANCELLED' : 'ACTIVE'
}

export function bookingGroupDto(group: BookingGroupRecord) {
  return {
    id: group.id,
    pnr: group.pnr,
    userId: group.userId,
    status: groupStatus(group.bookings),
    createdAt: group.createdAt.toISOString(),
    ...(group.policySnapshot ? { policySnapshot: group.policySnapshot } : {}),
    tickets: group.bookings.map((ticket) => ({
      id: ticket.id,
      groupId: ticket.groupId,
      userId: ticket.userId,
      tripId: ticket.tripId,
      seatNumber: ticket.seatNumber,
      passengerName: ticket.passengerName,
      passengerAge: ticket.passengerAge,
      totalFare: ticket.totalFare.toNumber(),
      status: ticket.status,
      ...(ticket.cancelledAt ? { cancelledAt: ticket.cancelledAt.toISOString() } : {}),
      ...(ticket.refundAmount ? { refundAmount: ticket.refundAmount.toNumber() } : {}),
      trip: {
        id: ticket.trip.id,
        route: routeDto(ticket.trip.route),
        busName: ticket.trip.bus.name,
        operator: ticket.trip.bus.operator.name,
        travelDate: isoDate(ticket.trip.travelDate),
        departureTime: ticket.trip.departureTime,
        arrivalTime: ticket.trip.arrivalTime,
        durationMinutes: ticket.trip.durationMinutes,
        fare: ticket.trip.fare.toNumber(),
      },
    })),
  }
}
