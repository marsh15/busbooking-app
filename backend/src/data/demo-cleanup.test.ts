import { afterAll, beforeAll, expect, it } from 'vitest'
import { cleanupExpiredDemoData } from './demo-cleanup.js'
import { prisma } from './prisma.js'
import { seedDemoData } from './seed.js'

beforeAll(() => seedDemoData('2030-01-10'), 30_000)
afterAll(() => prisma.$disconnect())

it('returns seats held or booked by expired demo accounts and deletes the accounts', async () => {
  const past = new Date(Date.now() - 1_000)
  const user = await prisma.user.create({
    data: {
      name: 'Expired Demo',
      email: `demo-cleanup-${Date.now()}@demo.voyagebus.in`,
      passwordHash: 'unused',
      isDemo: true,
      demoExpiresAt: past,
    },
  })
  const trip = await prisma.trip.findFirstOrThrow({
    where: { travelDate: new Date('2030-01-10T00:00:00.000Z') },
    include: { seats: { where: { status: 'AVAILABLE' }, take: 2, orderBy: { seatNumber: 'desc' } } },
  })
  const [held, booked] = trip.seats
  const base = { userId: user.id, tripId: trip.id, fareSnapshot: 500, expiresAt: past }
  const active = await prisma.seatHold.create({ data: base })
  const consumed = await prisma.seatHold.create({ data: { ...base, status: 'CONSUMED' } })
  await prisma.seat.update({ where: { id: held!.id }, data: { status: 'HELD', holdId: active.id } })
  await prisma.seat.update({ where: { id: booked!.id }, data: { status: 'BOOKED', holdId: consumed.id } })
  await prisma.bookingGroup.create({
    data: {
      pnr: `T${Date.now()}`,
      userId: user.id,
      holdId: consumed.id,
      bookings: {
        create: {
          userId: user.id,
          tripId: trip.id,
          seatId: booked!.id,
          seatNumber: booked!.seatNumber,
          passengerName: 'Gone Rider',
          passengerAge: 30,
          totalFare: 500,
        },
      },
    },
  })

  await cleanupExpiredDemoData(1_000)

  expect(await prisma.user.count({ where: { id: user.id } })).toBe(0)
  expect(
    await prisma.seat.count({
      where: { id: { in: [held!.id, booked!.id] }, status: 'AVAILABLE', holdId: null },
    }),
  ).toBe(2)
})
