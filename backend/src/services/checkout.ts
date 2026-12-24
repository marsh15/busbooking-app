import { createHash, randomUUID } from 'node:crypto'
import { Prisma, type PaymentAttempt, type PaymentAttemptStatus } from '@prisma/client'
import { prisma } from '../data/prisma.js'
import { inTransaction, isRetryableConflict } from '../data/transaction.js'
import { hydrateGroup } from './bookings.js'
import { holdIsValid } from './holds.js'
import { hasDeparted } from '../utils/ist.js'
import { ApiError } from '../utils/http.js'
import { logger } from '../config/logger.js'
import { mockProvider, ProviderTimeoutError, type ProviderOutcome } from './payments.js'
import { parseRules } from './policies.js'

export interface PassengerInput {
  name: string
  age: number
}

const messages: Record<PaymentAttemptStatus, string> = {
  PENDING: 'The simulated payment is still processing. Check back in a moment.',
  SUCCEEDED: 'The simulated payment succeeded.',
  FAILED: 'The simulated payment was declined. No charge occurred — try again with a new payment.',
  RECONCILIATION_REQUIRED:
    'The simulated payment finished after your seat hold ended, so no ticket was issued and nothing was charged.',
}

/** The seats could not be booked after the provider reported success. */
class SeatsLostError extends Error {
  constructor(readonly reason: 'hold_expired_before_confirm' | 'seat_claim_lost') {
    super(reason)
  }
}

const fingerprintOf = (holdId: string, passengers: PassengerInput[]) =>
  createHash('sha256').update(JSON.stringify({ holdId, passengers })).digest('hex')

/** Reads the attempt's current state; the only place results are built. */
async function attemptResult(attemptId: string) {
  const attempt = await prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } })
  return {
    attempt: {
      id: attempt.id,
      status: attempt.status,
      amount: attempt.amount.toNumber(),
      ...(attempt.resultCode ? { resultCode: attempt.resultCode } : {}),
      message: messages[attempt.status],
    },
    ...(attempt.bookingGroupId ? { booking: await hydrateGroup(attempt.bookingGroupId) } : {}),
  }
}

/** Moves an attempt out of PENDING. A second caller changes nothing. */
async function closeAttempt(
  db: Prisma.TransactionClient,
  attemptId: string,
  data: { status: Exclude<PaymentAttemptStatus, 'PENDING'>; resultCode?: string; bookingGroupId?: string },
) {
  const closed = await db.paymentAttempt.updateMany({ where: { id: attemptId, status: 'PENDING' }, data })
  return closed.count === 1
}

/**
 * Books the hold's seats and records the successful attempt exactly once.
 * Safety comes from the conditional seat write plus the unique
 * BookingGroup.holdId constraint, not from SERIALIZABLE isolation.
 */
async function issueTickets(attempt: PaymentAttempt) {
  const passengers = attempt.requestPayload as unknown as PassengerInput[]
  return inTransaction(async (tx) => {
    // Another confirmation of the same hold may already have booked it.
    const replayExisting = async () => {
      const existing = await tx.bookingGroup.findUnique({ where: { holdId: attempt.holdId } })
      if (existing) await closeAttempt(tx, attempt.id, { status: 'SUCCEEDED', bookingGroupId: existing.id })
      return existing?.id
    }

    const hold = await tx.seatHold.findUniqueOrThrow({
      where: { id: attempt.holdId },
      include: {
        seats: { where: { status: 'HELD' }, orderBy: { seatNumber: 'asc' } },
        trip: { include: { policy: { include: { operator: true } } } },
      },
    })
    if (hold.status === 'CONSUMED') {
      const existingId = await replayExisting()
      if (existingId) return existingId
    }

    const now = new Date()
    if (!holdIsValid(hold, now) || hasDeparted(hold.trip, now.getTime()))
      throw new SeatsLostError('hold_expired_before_confirm')

    const claim = await tx.seat.updateMany({
      where: { holdId: hold.id, status: 'HELD', holdExpiresAt: { gt: now } },
      data: { status: 'BOOKED', holdExpiresAt: null },
    })
    if (claim.count !== passengers.length || hold.seats.length !== passengers.length) {
      const existingId = claim.count === 0 ? await replayExisting() : undefined
      if (existingId) return existingId
      throw new SeatsLostError('seat_claim_lost')
    }

    const group = await tx.bookingGroup.create({
      data: {
        pnr: `VB${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`,
        userId: attempt.userId,
        holdId: hold.id,
        // Immutable terms for this sale: later policy edits cannot change what
        // this booking was sold under.
        policySnapshot: {
          operatorName: hold.trip.policy.operator.name,
          version: hold.trip.policy.version,
          rules: parseRules(hold.trip.policy.rules).map(({ beforeDepartureHours, refundPercent }) => ({
            beforeDepartureHours,
            refundPercent,
          })),
        },
        bookings: {
          createMany: {
            data: passengers.map((passenger, index) => ({
              userId: attempt.userId,
              tripId: hold.tripId,
              seatId: hold.seats[index]!.id,
              seatNumber: hold.seats[index]!.seatNumber,
              passengerName: passenger.name,
              passengerAge: passenger.age,
              totalFare: hold.fareSnapshot,
            })),
          },
        },
      },
      select: { id: true },
    })
    await tx.seatHold.updateMany({ where: { id: hold.id }, data: { status: 'CONSUMED' } })
    // Never issue tickets against an attempt that has already been closed.
    if (!(await closeAttempt(tx, attempt.id, { status: 'SUCCEEDED', bookingGroupId: group.id })))
      throw new SeatsLostError('seat_claim_lost')
    return group.id
  })
}

/** Applies a provider outcome. The confirm request and the status poll share it. */
async function settle(attempt: PaymentAttempt, outcome: ProviderOutcome, requestId?: string) {
  const attemptId = attempt.id
  if (!outcome.ok) {
    await closeAttempt(prisma, attemptId, { status: 'FAILED', resultCode: outcome.resultCode })
    logger.info('payment_failed', { requestId, attemptId, resultCode: outcome.resultCode })
    return attemptResult(attemptId)
  }
  try {
    const groupId = await issueTickets(attempt)
    logger.info('booking_confirmed', { requestId, attemptId, groupId })
  } catch (error) {
    if (!(error instanceof SeatsLostError)) throw error
    // The seat writes rolled back with the throw, so record this separately.
    await closeAttempt(prisma, attemptId, { status: 'RECONCILIATION_REQUIRED', resultCode: error.reason })
    logger.info('confirmation_reconciled', { requestId, attemptId, reason: error.reason })
  }
  return attemptResult(attemptId)
}

/**
 * Checks everything that can be checked before the provider is asked for money,
 * then records the attempt. Returns the finished attempt instead when these
 * seats are already booked, so a fresh key never pays for them twice.
 */
async function openAttempt(
  userId: string,
  input: { holdId: string; passengers: PassengerInput[] },
  idempotencyKey: string,
  scenario: string | null,
  requestId?: string,
): Promise<PaymentAttempt> {
  const hold = await prisma.seatHold.findUnique({
    where: { id: input.holdId },
    include: { trip: true, seats: { where: { status: 'HELD' } }, bookingGroup: { select: { id: true } } },
  })
  if (!hold || hold.userId !== userId)
    throw new ApiError(404, 'HOLD_NOT_FOUND', 'This seat hold no longer exists.')
  if (hold.bookingGroup) {
    const paid = await prisma.paymentAttempt.findFirst({ where: { bookingGroupId: hold.bookingGroup.id } })
    if (paid) return paid
  }
  if (!holdIsValid(hold) || hasDeparted(hold.trip))
    throw new ApiError(
      409,
      'HOLD_EXPIRED',
      'Your seat hold ended before payment started. Nothing was charged — please pick your seats again.',
    )
  if (hold.seats.length !== input.passengers.length)
    throw new ApiError(
      409,
      'PASSENGER_COUNT_MISMATCH',
      'Passenger details must match the seats on your hold.',
    )

  try {
    const attempt = await prisma.paymentAttempt.create({
      data: {
        userId,
        holdId: hold.id,
        idempotencyKey,
        amount: hold.fareSnapshot.mul(hold.seats.length),
        requestFingerprint: fingerprintOf(input.holdId, input.passengers),
        requestPayload: input.passengers.map(({ name, age }) => ({ name, age })),
        provider: 'mock',
        providerScenario: scenario,
        providerRef: mockProvider.newRef(),
      },
    })
    logger.info('payment_attempt_created', {
      requestId,
      attemptId: attempt.id,
      holdId: hold.id,
      amount: attempt.amount.toNumber(),
    })
    return attempt
  } catch (error) {
    // A simultaneous request with the same key created it first. MySQL reports
    // a duplicate key; TiDB can report a write conflict instead.
    if (!isRetryableConflict(error)) throw error
    const existing = await prisma.paymentAttempt.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
    })
    if (!existing) throw error
    return existing
  }
}

/**
 * One server-orchestrated confirmation. Safe to retry with the same
 * Idempotency-Key and payload: it returns the existing attempt (and booking)
 * instead of charging or ticketing twice.
 */
export async function confirmCheckout(
  userId: string,
  input: { holdId: string; passengers: PassengerInput[] },
  idempotencyKey: string,
  scenario: string | null,
  requestId?: string,
) {
  const attempt =
    (await prisma.paymentAttempt.findUnique({
      where: { userId_idempotencyKey: { userId, idempotencyKey } },
    })) ?? (await openAttempt(userId, input, idempotencyKey, scenario, requestId))

  if (
    attempt.idempotencyKey === idempotencyKey &&
    attempt.requestFingerprint !== fingerprintOf(input.holdId, input.passengers)
  )
    throw new ApiError(
      409,
      'IDEMPOTENCY_KEY_REUSED',
      'This payment key was already used with different details. Start a fresh payment.',
    )
  if (attempt.status !== 'PENDING') return attemptResult(attempt.id)

  try {
    const outcome = await mockProvider.charge(attempt.providerRef, attempt.providerScenario)
    return await settle(attempt, outcome, requestId)
  } catch (error) {
    if (!(error instanceof ProviderTimeoutError)) throw error
    // Response lost in transit; the attempt stays PENDING and is resolvable by
    // retrying with the same key or polling the attempt endpoint.
    logger.info('payment_response_lost', { requestId, attemptId: attempt.id })
    return attemptResult(attempt.id)
  }
}

/**
 * Status lookup that also resolves a stale PENDING attempt: the provider
 * replays the same outcome for the same reference, even after a restart.
 */
export async function getAttempt(userId: string, attemptId: string, requestId?: string) {
  const attempt = await prisma.paymentAttempt.findUnique({ where: { id: attemptId } })
  if (!attempt || attempt.userId !== userId)
    throw new ApiError(404, 'ATTEMPT_NOT_FOUND', 'This payment attempt does not exist.')
  if (attempt.status !== 'PENDING') return attemptResult(attempt.id)
  return settle(
    attempt,
    await mockProvider.reconcile(attempt.providerRef, attempt.providerScenario),
    requestId,
  )
}
