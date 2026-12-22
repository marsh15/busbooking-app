import type { Request } from 'express'
import { isIP } from 'node:net'
import rateLimit, { ipKeyGenerator } from 'express-rate-limit'

const validIp = (value: string | undefined) => {
  const ip = value?.split(',')[0]?.trim()
  return ip && isIP(ip) ? ip : undefined
}

// On Render, `req.ip` is one of its internal proxies. Cloudflare fronts every
// request and overwrites this header, so callers cannot forge it. For site
// traffic it is Vercel's outgoing address, which many visitors share.
export const connectingKey = (request: Request) =>
  ipKeyGenerator(validIp(request.get('cf-connecting-ip')) ?? request.ip ?? 'unknown')

// Vercel reports the real visitor here. A caller who skips Vercel can forge it,
// so this key is only safe alongside a limit on `connectingKey`.
export const visitorKey = (request: Request) => {
  const visitor = validIp(request.get('x-vercel-forwarded-for'))
  return visitor ? ipKeyGenerator(visitor) : connectingKey(request)
}

const BACKSTOP_FACTOR = 10

type LimitOptions = { windowMs: number; limit: number; message?: string; skip?: () => boolean }

// Two layers: a fair limit per visitor, then a looser one per connecting
// address that still holds when the visitor header is forged.
export const createLimiter = ({
  windowMs,
  limit,
  message = 'Too many requests. Please wait and try again.',
  skip = () => process.env.NODE_ENV === 'test',
}: LimitOptions) => {
  const shared = {
    windowMs,
    legacyHeaders: false,
    message: { error: { code: 'RATE_LIMITED', message } },
    skip,
  }
  return [
    rateLimit({ ...shared, limit, standardHeaders: 'draft-8', keyGenerator: visitorKey }),
    rateLimit({
      ...shared,
      limit: limit * BACKSTOP_FACTOR,
      standardHeaders: false,
      keyGenerator: connectingKey,
    }),
  ]
}

export const apiLimiter = createLimiter({ windowMs: 60_000, limit: 180 })
export const authLimiter = createLimiter({ windowMs: 15 * 60_000, limit: 20 })
export const aiLimiter = createLimiter({ windowMs: 60_000, limit: 20 })
export const demoLimiter = createLimiter({
  windowMs: 15 * 60_000,
  limit: 8,
  message: 'Too many demo sessions from this network. Please wait a few minutes.',
})
