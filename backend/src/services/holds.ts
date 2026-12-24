import { Prisma } from '@prisma/client'
import { prisma } from '../data/prisma.js'
import { inTransaction } from '../data/transaction.js'
import { hasDeparted } from '../utils/ist.js'
import { ApiError } from '../utils/http.js'
import { logger } from '../config/logger.js'

export const HOLD_MINUTES = 10

const holdInclude = {
  seats: { orderBy: { seatNumber: 'asc' } },
  trip: {
    include: {
      route: { include: { source: true, destination: true } },
      bus: { include: { operator: true } },
    },
  },
} satisfies Prisma.SeatHoldInclude

type HoldRecord = Prisma.SeatHoldGetPayload<{ include: typeof holdInclude }>

const holdNotFound = () => new ApiError(404, 'HOLD_NOT_FOUND', 'This seat hold no longer exists.')

/** Server-side truth for hold validity; callers separately verify ownership. */
export function holdIsValid(hold: { status: string; expiresAt: Date }, now = new Date()) {
  return hold.status === 'ACTIVE' && hold.expiresAt.getTime() > now.getTime()
}

function holdDto(hold: HoldRecord, now = new Date()) {
  return {
    id: hold.id,
    tripId: hold.tripId,
    // EXPIRED is derived from the clock, so no job has to write it.
    state: hold.status === 'ACTIVE' && !holdIsValid(hold, now) ? ('EXPIRED' as const) : hold.status,
    expiresAt: hold.expiresAt.toISOString(),
    // Lets the browser count down without trusting its own clock.
    expiresInMs: Math.max(hold.expiresAt.getTime() - now.getTime(), 0),
    farePerSeat: hold.fareSnapshot.toNumber(),
    seatNumbers: hold.seats.map((seat) => seat.seatNumber),
    trip: {
      id: hold.trip.id,
      busName: hold.trip.bus.name,
      operator: hold.trip.bus.operator.name,
      travelDate: hold.trip.travelDate.toISOString().slice(0, 10),
      departureTime: hold.trip.departureTime,
      arrivalTime: hold.trip.arrivalTime,
      route: `${hold.trip.route.source.name} → ${hold.trip.route.destination.name}`,
    },
  }
}

async function findOwnedHold(userId: string, holdId: string) {
  const hold = await prisma.seatHold.findUnique({ where: { id: holdId }, include: holdInclude })
  if (!hold || hold.userId !== userId) throw holdNotFound()
  return hold
}

/**
 * Frees every seat still pointing at the given holds. Conditional on HELD so a
 * booked seat is never released. Correctness never depends on this being
 * called, because an expired hold already frees its seats.
 */
async function releaseSeats(tx: Prisma.TransactionClient, holdIds: string[]) {
  await tx.seat.updateMany({
    where: { holdId: { in: holdIds }, status: 'HELD' },
    data: { status: 'AVAILABLE', holdId: null, holdExpiresAt: null },
  })
  await tx.seatHold.updateMany({
    where: { id: { in: holdIds }, status: 'ACTIVE' },
    data: { status: 'RELEASED' },
  })
}

export async function createHold(userId: string, tripId: string, seatNumbers: string[], requestId?: string) {
  const holdId = await inTransaction(async (tx) => {
    const trip = await tx.trip.findUnique({ where: { id: tripId } })
    if (!trip) throw new ApiError(404, 'TRIP_NOT_FOUND', 'This trip is no longer available.')
    if (hasDeparted(trip))
      throw new ApiError(409, 'TRIP_DEPARTED', 'This trip has already departed. Please pick a later date.')

    // One hold at a time per traveller. Writing to the same row makes two
    // simultaneous requests collide; otherwise neither would see the other's
    // hold and both would stay active. It is a write, not SELECT ... FOR UPDATE,
    // because TiDB Cloud Starter rejects that statement.
    const owner = await tx.user.updateMany({
      where: { id: userId },
      data: { holdVersion: { increment: 1 } },
    })
    if (!owner.count) throw new ApiError(401, 'UNAUTHENTICATED', 'Please sign in to continue.')

    // A fresh hold on the same trip replaces the traveller's previous one.
    const previous = await tx.seatHold.findMany({
      where: { userId, tripId, status: 'ACTIVE' },
      select: { id: true },
    })
    if (previous.length)
      await releaseSeats(
        tx,
        previous.map((hold) => hold.id),
      )

    const now = new Date()
    const expiresAt = new Date(now.getTime() + HOLD_MINUTES * 60_000)
    const { id } = await tx.seatHold.create({
      data: { userId, tripId, fareSnapshot: trip.fare, expiresAt },
      select: { id: true },
    })

    // One conditional write claims every seat that is AVAILABLE or whose hold
    // has lapsed. Any shortfall rolls the whole transaction back, so a failed
    // multi-seat hold leaves no partial ownership.
    const claim = await tx.seat.updateMany({
      where: {
        tripId,
        seatNumber: { in: seatNumbers },
        OR: [{ status: 'AVAILABLE' }, { status: 'HELD', holdExpiresAt: { lte: now } }],
      },
      data: { status: 'HELD', holdId: id, holdExpiresAt: expiresAt },
    })
    if (claim.count !== seatNumbers.length) {
      logger.info('hold_conflict', { requestId, tripId, wanted: seatNumbers.length, claimed: claim.count })
      throw new ApiError(
        409,
        'SEAT_UNAVAILABLE',
        'One or more selected seats were just taken. Please choose again.',
      )
    }
    return id
  })
  return holdDto(await findOwnedHold(userId, holdId))
}

export async function getHold(userId: string, holdId: string, requestId?: string) {
  const dto = holdDto(await findOwnedHold(userId, holdId))
  if (dto.state === 'EXPIRED') logger.info('hold_expired_seen', { requestId, holdId, tripId: dto.tripId })
  return dto
}

/** Safe to repeat: releasing a hold that is already released succeeds. */
export async function releaseHold(userId: string, holdId: string, requestId?: string) {
  const hold = await findOwnedHold(userId, holdId)
  if (hold.status === 'CONSUMED')
    throw new ApiError(409, 'HOLD_NOT_ACTIVE', 'These seats are already booked. Cancel the tickets instead.')
  await inTransaction((tx) => releaseSeats(tx, [holdId]))
  logger.info('hold_released', { requestId, holdId, tripId: hold.tripId })
}
