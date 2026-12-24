import { expect, it } from 'vitest'
import { daysToArrival, formatDate } from './format'

it('formats a calendar date without shifting it to the browser’s time zone', () => {
  expect(formatDate('2026-12-26')).toBe('Sat, 26 Dec, 2026')
  expect(formatDate('not-a-date')).toBe('not-a-date')
})

it('counts the midnights a journey crosses', () => {
  expect(daysToArrival({ departureTime: '07:30', durationMinutes: 300 })).toBe(0)
  expect(daysToArrival({ departureTime: '21:15', durationMinutes: 164 })).toBe(0)
  expect(daysToArrival({ departureTime: '21:15', durationMinutes: 165 })).toBe(1)
})
