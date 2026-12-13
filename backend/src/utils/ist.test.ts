import { describe, expect, it } from 'vitest'
import { istDate, istTime } from './ist.js'

describe('IST helpers', () => {
  it('resolve the Asia/Kolkata date and time regardless of host time zone', () => {
    // 20:00 UTC is 01:30 the next day in IST.
    const instant = new Date('2026-01-01T20:00:00.000Z')
    expect(istDate(instant)).toBe('2026-01-02')
    expect(istTime(instant)).toBe('01:30')
    // 18:29 UTC is still 23:59 the same day in IST.
    expect(istDate(new Date('2026-01-01T18:29:00.000Z'))).toBe('2026-01-01')
  })
})
