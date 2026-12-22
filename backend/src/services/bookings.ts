import type { Prisma } from '@prisma/client'
import { bookingGroupDto, bookingGroupInclude } from '../data/dto.js'
import { prisma } from '../data/prisma.js'
import { inTransaction } from '../data/transaction.js'
import { departureInstant } from '../utils/ist.js'
import { ApiError } from '../utils/http.js'
import { logger } from '../config/logger.js'
import { parseRules, parseSnapshot, quoteRefund } from './policies.js'

export async function hydrateGroup(groupId: string) {
  return bookingGroupDto(
    await prisma.bookingGroup.findUniqueOrThrow({ where: { id: groupId }, include: bookingGroupInclude }),
  )
}

export async function getBookings(userId: string, page: number, pageSize: number) {
  const [groups, total] = await Promise.all([
    prisma.bookingGroup.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: bookingGroupInclude,
    }),
    prisma.bookingGroup.count({ where: { userId } }),
  ])
  return { bookings: groups.map(bookingGroupDto), total }
}

export async function getBooking(userId: string, groupId: string) {
  const group = await prisma.bookingGroup.findUnique({
    where: { id: groupId },
    include: bookingGroupInclude,
  })
  if (!group || group.userId !== userId)
    throw new ApiError(403, 'FORBIDDEN', 'You cannot access this booking.')
  return bookingGroupDto(group)
}

const ticketInclude = {
  group: { select: { policySnapshot: true } },
  trip: { include: { policy: { include: { operator: true } } } },
} satisfies Prisma.BookingInclude

async function findOwnedTicket(db: Prisma.TransactionClient, userId: string, ticketId: string) {
  const ticket = await db.booking.findUnique({ where: { id: ticketId }, include: ticketInclude })
  if (!ticket || ticket.userId !== userId)
    throw new ApiError(403, 'FORBIDDEN', 'You cannot cancel this ticket.')
  return ticket
}

/** The one refund calculation behind both the quote and the cancellation. */
function quoteTicket(ticket: Prisma.BookingGetPayload<{ include: typeof ticketInclude }>) {
  // Terms the ticket was sold under; rows from before snapshots use the trip's policy.
  const policy = parseSnapshot(ticket.group.policySnapshot) ?? {
    operatorName: ticket.trip.policy.operator.name,
    version: ticket.trip.policy.version,
    rules: parseRules(ticket.trip.policy.rules),
  }
  const hoursUntilDeparture = (departureInstant(ticket.trip) - Date.now()) / 3_600_000
  return { policy, quote: quoteRefund(policy.rules, ticket.totalFare, hoursUntilDeparture) }
}

export async function getCancellationQuote(userId: string, ticketId: string) {
  const ticket = await findOwnedTicket(prisma, userId, ticketId)
  const { policy, quote } = quoteTicket(ticket)
  const reason =
    ticket.status !== 'ACTIVE'
      ? 'This ticket has already been cancelled.'
      : quote.eligible
        ? undefined
        : quote.windowLabel
  return {
    ticketId: ticket.id,
    eligible: reason === undefined,
    ...(reason ? { reason } : {}),
    refundAmount: quote.refundAmount.toNumber(),
    refundPercent: quote.refundPercent,
    windowLabel: quote.windowLabel,
    policy,
    quotedAt: new Date().toISOString(),
  }
}

export async function cancelTicket(userId: string, ticketId: string, requestId?: string) {
  const { groupId, refundPercent } = await inTransaction(async (tx) => {
    const ticket = await findOwnedTicket(tx, userId, ticketId)
    const alreadyCancelled = () =>
      new ApiError(409, 'TICKET_NOT_ACTIVE', 'This ticket has already been cancelled.')
    if (ticket.status !== 'ACTIVE') throw alreadyCancelled()

    // Recalculated at commit time: a quote can cross a window while the
    // traveller decides.
    const { quote } = quoteTicket(ticket)
    if (!quote.eligible) throw new ApiError(409, 'CANCELLATION_CLOSED', quote.windowLabel)

    // Only one of two simultaneous cancellations lands this write. Sibling
    // tickets never contend, because the group status is derived on read.
    const cancelled = await tx.booking.updateMany({
      where: { id: ticket.id, status: 'ACTIVE' },
      data: { status: 'CANCELLED', cancelledAt: new Date(), refundAmount: quote.refundAmount },
    })
    if (cancelled.count !== 1) throw alreadyCancelled()
    await tx.seat.updateMany({
      where: { id: ticket.seatId, status: 'BOOKED' },
      data: { status: 'AVAILABLE', holdId: null, holdExpiresAt: null },
    })
    return { groupId: ticket.groupId, refundPercent: quote.refundPercent }
  })
  logger.info('ticket_cancelled', { requestId, ticketId, groupId, refundPercent })
  return hydrateGroup(groupId)
}
