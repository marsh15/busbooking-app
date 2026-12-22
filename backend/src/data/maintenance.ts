import { logger } from '../config/logger.js'
import { istDate } from '../utils/ist.js'

const CHECK_EVERY_MS = 30 * 60_000

/**
 * Rolls the seven-day demo schedule forward while the process stays up. The
 * boot seed alone is not enough: an instance that never sleeps would run out of
 * future trips after a week. A failed refresh is retried at the next check.
 */
export function startDailyRefresh(refresh: () => Promise<unknown>, checkEveryMs = CHECK_EVERY_MS) {
  let refreshedFor = istDate()
  let running = false
  const timer = setInterval(() => {
    const today = istDate()
    if (running || today === refreshedFor) return
    running = true
    refresh()
      .then(() => {
        refreshedFor = today
        logger.info('demo_data_refreshed', { date: today })
      })
      .catch((error: unknown) =>
        logger.error('demo_data_refresh_failed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      )
      .finally(() => {
        running = false
      })
  }, checkEveryMs)
  timer.unref()
  return () => clearInterval(timer)
}
