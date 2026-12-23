import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startDailyRefresh } from './maintenance.js'

beforeEach(() => void vi.useFakeTimers({ now: new Date('2026-01-01T10:00:00Z') }))
afterEach(() => void vi.useRealTimers())

it('refreshes once per IST day and retries a failed refresh', async () => {
  const refresh = vi.fn().mockRejectedValueOnce(new Error('database asleep')).mockResolvedValue(undefined)
  const stop = startDailyRefresh(refresh, 60_000)
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(refresh).not.toHaveBeenCalled()

  vi.setSystemTime(new Date('2026-01-01T18:30:00Z')) // midnight in India
  await vi.advanceTimersByTimeAsync(60_000)
  expect(refresh).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(refresh).toHaveBeenCalledTimes(2)
  stop()
})
