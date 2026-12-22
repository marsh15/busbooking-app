import { prisma } from '../data/prisma.js'
import { tripDetailDto, tripDetailInclude } from '../data/dto.js'
import { ApiError } from '../utils/http.js'

/** `busId` is only checked when the caller addressed the trip through a bus. */
export async function getTrip(where: { id: string; busId?: string }, viewerId?: string) {
  const trip = await prisma.trip.findFirst({ where, include: tripDetailInclude })
  if (!trip) throw new ApiError(404, 'TRIP_NOT_FOUND', 'This bus trip is no longer available.')
  return tripDetailDto(trip, viewerId)
}
