import type { Prisma } from '@prisma/client'
import type { z } from 'zod'
import { prisma } from '../data/prisma.js'
import { routeDto, tripCardDto, tripCardInclude } from '../data/dto.js'
import type { tripSearchSchema } from '../validators.js'
import { istDate, istTime } from '../utils/ist.js'
import { cityNames } from './cities.js'

type SearchFilters = z.infer<typeof tripSearchSchema>

const departureWindows: Record<NonNullable<SearchFilters['departure']>, Prisma.StringFilter> = {
  morning: { lt: '12:00' },
  afternoon: { gte: '12:00', lt: '17:00' },
  evening: { gte: '17:00', lt: '20:00' },
  night: { gte: '20:00' },
}

const utcMidnight = (date: string) => new Date(`${date}T00:00:00.000Z`)

export async function listRoutes() {
  const routes = await prisma.route.findMany({ include: { source: true, destination: true } })
  return routes.map(routeDto)
}

/** "Bangalore" and "Bengaluru" are the same stop, typed or parsed. */
const storedCity = (name: string) => cityNames.get(name.trim().toLowerCase()) ?? name.trim()

export async function findRoute(source: string, destination: string) {
  const route = await prisma.route.findFirst({
    where: {
      source: { name: storedCity(source) },
      destination: { name: storedCity(destination) },
    },
    include: { source: true, destination: true },
  })
  return route ? routeDto(route) : null
}

export async function searchTrips(filters: SearchFilters) {
  const { page, pageSize } = filters
  // Departed trips can no longer be held, so never offer them: past dates are
  // excluded, and today's list drops departures at or before the IST clock.
  const now = new Date()
  const today = utcMidnight(istDate(now))
  const where: Prisma.TripWhereInput = {
    // Prisma ignores keys whose value is undefined, so unset filters drop out.
    routeId: filters.routeId,
    fare: { lte: filters.maxPrice },
    bus: { isAc: filters.isAc, type: filters.busType },
    departureTime: filters.departure && departureWindows[filters.departure],
    travelDate: { gte: today, equals: filters.travelDate && utcMidnight(filters.travelDate) },
    NOT: { travelDate: today, departureTime: { lte: istTime(now) } },
  }
  // Every order ends in the unique id; without it, trips that tie can repeat or
  // go missing between pages.
  const chronological: Prisma.TripOrderByWithRelationInput[] = [
    { travelDate: 'asc' },
    { departureTime: 'asc' },
    { id: 'asc' },
  ]
  const [records, total] = await Promise.all([
    prisma.trip.findMany({
      where,
      orderBy: filters.sort === 'price' ? [{ fare: 'asc' }, ...chronological] : chronological,
      skip: (page - 1) * pageSize,
      take: pageSize,
      include: tripCardInclude,
    }),
    prisma.trip.count({ where }),
  ])
  return { trips: records.map(tripCardDto), total, page, pageSize }
}
