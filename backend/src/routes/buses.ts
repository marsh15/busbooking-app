import { Router } from 'express'
import { getTrip } from '../services/buses.js'
import { searchTrips } from '../services/search.js'
import { optionalAuth, type AuthRequest } from '../middleware/auth.js'
import { asyncRoute } from '../utils/http.js'
import { tripSearchSchema } from '../validators.js'

export const busesRouter = Router()

busesRouter.get(
  '/trip/:tripId',
  optionalAuth,
  asyncRoute(async (request: AuthRequest, response) => {
    response.json({ data: await getTrip({ id: String(request.params.tripId) }, request.userId) })
  }),
)

busesRouter.get(
  '/',
  asyncRoute(async (request, response) => {
    const { trips, total, page, pageSize } = await searchTrips(tripSearchSchema.parse(request.query))
    response.json({ data: trips, pagination: { total, page, pageSize } })
  }),
)

busesRouter.get(
  '/:id',
  optionalAuth,
  asyncRoute(async (request: AuthRequest, response) => {
    const trip = { id: String(request.query.tripId), busId: String(request.params.id) }
    response.json({ data: await getTrip(trip, request.userId) })
  }),
)
