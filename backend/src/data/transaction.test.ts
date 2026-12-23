import { Prisma } from '@prisma/client'
import { describe, expect, it } from 'vitest'
import { isRetryableConflict } from './transaction.js'

const known = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('failed', { code, clientVersion: 'test', meta })

describe('isRetryableConflict', () => {
  it('retries lost races, including the ones Prisma does not translate', () => {
    expect(isRetryableConflict(known('P2034'))).toBe(true)
    expect(isRetryableConflict(known('P2002'))).toBe(true)
    expect(isRetryableConflict({ cause: { originalCode: '9007' } })).toBe(true)
    expect(
      isRetryableConflict(known('P2010', { driverAdapterError: { cause: { originalCode: '1205' } } })),
    ).toBe(true)
  })

  it('does not retry other failures', () => {
    expect(isRetryableConflict(known('P2003'))).toBe(false)
    expect(isRetryableConflict({ cause: { originalCode: '1146' } })).toBe(false)
    expect(isRetryableConflict(new Error('boom'))).toBe(false)
    expect(isRetryableConflict(null)).toBe(false)
  })
})
