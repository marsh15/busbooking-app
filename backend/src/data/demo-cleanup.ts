import { prisma } from './prisma.js'
import { inTransaction } from './transaction.js'
import { logger } from '../config/logger.js'

const CLEANUP_BATCH = 25
const THROTTLE_MS = 10 * 60_000
let lastRun = 0

/**
 * Removes demo-only data for accounts past their 24-hour expiry, in bounded
 * batches. Seats they still hold or booked go back to inventory first.
 */
export async function cleanupExpiredDemoData(batch = CLEANUP_BATCH) {
  const expired = await prisma.user.findMany({
    where: { isDemo: true, demoExpiresAt: { lte: new Date() } },
    select: { id: true },
    take: batch,
    orderBy: { demoExpiresAt: 'asc' },
  })
  for (const { id: userId } of expired) {
    await inTransaction(async (tx) => {
      const tickets = await tx.booking.findMany({
        where: { userId, status: 'ACTIVE' },
        select: { seatId: true },
      })
      const holds = await tx.seatHold.findMany({ where: { userId }, select: { id: true } })
      const free = { status: 'AVAILABLE', holdId: null, holdExpiresAt: null } as const
      await tx.seat.updateMany({
        where: { id: { in: tickets.map((ticket) => ticket.seatId) }, status: 'BOOKED' },
        data: free,
      })
      await tx.seat.updateMany({
        where: { holdId: { in: holds.map((hold) => hold.id) }, status: 'HELD' },
        data: free,
      })
      await tx.booking.deleteMany({ where: { userId } })
      await tx.bookingGroup.deleteMany({ where: { userId } })
      await tx.paymentAttempt.deleteMany({ where: { userId } })
      await tx.seatHold.deleteMany({ where: { userId } })
      await tx.user.deleteMany({ where: { id: userId } })
    })
  }
  if (expired.length) logger.info('demo_cleanup', { removedAccounts: expired.length })
  return expired.length
}

/** Fire-and-forget and throttled, so neither boot nor a request waits for it. */
export function scheduleDemoCleanup() {
  if (Date.now() - lastRun < THROTTLE_MS) return
  lastRun = Date.now()
  void cleanupExpiredDemoData().catch((error) =>
    logger.error('demo_cleanup_failed', {
      error: error instanceof Error ? error.message : String(error),
    }),
  )
}
