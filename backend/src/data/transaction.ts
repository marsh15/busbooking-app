import { Prisma } from '@prisma/client'
import { ApiError } from '../utils/http.js'
import { prisma } from './prisma.js'

const MAX_ATTEMPTS = 3

// Prisma only translates MySQL's deadlock error. Lock-wait timeouts and TiDB's
// own write-conflict errors reach us as raw driver errors.
const DRIVER_CONFLICT_CODES = new Set([
  '1205', // lock wait timeout
  '1213', // deadlock
  '8022', // TiDB: commit failed, transaction rolled back
  '8028', // TiDB: schema changed during the transaction
  '9007', // TiDB: write conflict
])

function driverCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const { cause, meta } = error as { cause?: unknown; meta?: { driverAdapterError?: unknown } }
  const own = (error as { originalCode?: unknown }).originalCode
  if (typeof own === 'string') return own
  return driverCode(meta?.driverAdapterError) ?? driverCode(cause)
}

/** True when the transaction lost a race and running it again can succeed. */
export function isRetryableConflict(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    // P2034: write conflict or deadlock. P2002: another transaction inserted
    // the same unique row first, so a rerun reads the winner instead.
    if (error.code === 'P2034' || error.code === 'P2002') return true
  }
  const code = driverCode(error)
  return code !== undefined && DRIVER_CONFLICT_CODES.has(code)
}

/**
 * Runs `work` in a READ COMMITTED transaction (supported by MySQL and TiDB) and
 * reruns it when it loses a race. `work` must only touch the database through
 * `tx`, because it can run more than once.
 */
export async function inTransaction<T>(work: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted,
      })
    } catch (error) {
      if (!isRetryableConflict(error)) throw error
      if (attempt >= MAX_ATTEMPTS)
        throw new ApiError(503, 'BUSY', 'This trip is very busy right now. Please try again.')
    }
  }
}
