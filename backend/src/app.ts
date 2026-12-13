import cors from 'cors'
import cookieParser from 'cookie-parser'
import express from 'express'
import helmet from 'helmet'
import { prisma } from './data/prisma.js'
import { requestLogger } from './config/logger.js'
import { aiLimiter, apiLimiter, authLimiter, demoLimiter } from './middleware/rate-limit.js'
import { requireCsrf } from './middleware/auth.js'
import { aiRouter } from './routes/ai.js'
import { authRouter } from './routes/auth.js'
import { bookingsRouter } from './routes/bookings.js'
import { busesRouter } from './routes/buses.js'
import { checkoutRouter } from './routes/checkout.js'
import { holdsRouter } from './routes/holds.js'
import { routesRouter } from './routes/routes.js'
import { errorHandler } from './utils/http.js'

// The server binds its port before migrations and the seed finish, so the
// platform sees a live process; until boot completes every endpoint except
// liveness answers 503 STARTING. Off by default so tests use `app` directly.
let starting = false
export const setStarting = (value: boolean) => {
  starting = value
}
const startingResponse = {
  error: { code: 'STARTING', message: 'The demo server is still starting. Please retry shortly.' },
}

export const app = express()
if (process.env.NODE_ENV === 'production') app.set('trust proxy', 1)

app.use(helmet({ crossOriginResourcePolicy: false }))
const allowedOrigins = process.env.FRONTEND_ORIGIN?.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)
app.use(
  cors({
    origin: allowedOrigins?.length ? allowedOrigins : ['http://localhost:5173', 'http://127.0.0.1:5173'],
    credentials: true,
  }),
)
app.use(express.json({ limit: '100kb' }))
app.use(cookieParser())
app.use(requestLogger)
app.use('/api', apiLimiter)

app.use('/api', requireCsrf)

app.get('/api/health', (_request, response) => {
  response.status(200).json({
    data: {
      status: 'ok',
    },
  })
})

app.use('/api', (_request, response, next) => {
  if (starting) return response.status(503).set('Retry-After', '5').json(startingResponse)
  return next()
})

app.get('/api/ready', async (_request, response) => {
  try {
    await prisma.$queryRaw`SELECT 1`
    response.json({ data: { status: 'ready', database: 'connected' } })
  } catch {
    response
      .status(503)
      .json({ error: { code: 'DATABASE_UNAVAILABLE', message: 'The database is not ready.' } })
  }
})

// Strict limits guard credential and account-creation endpoints only; csrf and
// me run on every page load and stay under the general API limit. Limiters
// must be mounted before the router, which ends the request.
app.use('/api/auth/login', authLimiter)
app.use('/api/auth/register', authLimiter)
app.use('/api/auth/demo', demoLimiter)
app.use('/api/auth', authRouter)
app.use('/api/routes', routesRouter)
app.use('/api/buses', busesRouter)
app.use('/api/holds', holdsRouter)
app.use('/api/checkouts', checkoutRouter)
app.use('/api/bookings', bookingsRouter)
app.use('/api/ai', aiLimiter, aiRouter)

app.use('/api', (_request, response) => {
  response.status(404).json({ error: { code: 'NOT_FOUND', message: 'That API endpoint does not exist.' } })
})

app.use(errorHandler)
