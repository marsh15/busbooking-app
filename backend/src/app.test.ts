import { setTimeout as sleep } from 'node:timers/promises'
import request from 'supertest'
import argon2 from 'argon2'

// supertest v7 no longer exports TestAgent; derive it from the factory.
type Agent = ReturnType<typeof request.agent>
import { afterAll, beforeAll, beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { app, setStarting } from './app.js'
import { istDate, istTime } from './utils/ist.js'
import { prisma } from './data/prisma.js'
import { seedDemoData } from './data/seed.js'
import { parseSearchFallback } from './services/ai-parser.js'
import { retiredDemoAccounts } from './config/retired-demo.js'

const seedDate = '2030-01-10'
const idKey = (name: string) => `test-key-${name}-${Math.random().toString(36).slice(2, 8)}`

beforeAll(async () => seedDemoData(seedDate), 30_000)
afterAll(async () => prisma.$disconnect())
const seedDates = Array.from(
  { length: 7 },
  (_, day) => new Date(`2030-01-${String(10 + day).padStart(2, '0')}T00:00:00.000Z`),
)
beforeEach(async () => {
  await prisma.paymentAttempt.deleteMany({ where: { hold: { trip: { travelDate: { in: seedDates } } } } })
  await prisma.booking.deleteMany({ where: { trip: { travelDate: { in: seedDates } } } })
  await prisma.bookingGroup.deleteMany({
    where: { bookings: { every: { trip: { travelDate: { in: seedDates } } } } },
  })
  await prisma.seatHold.deleteMany({ where: { trip: { travelDate: { in: seedDates } } } })
  await prisma.user.deleteMany({
    // Only accounts these tests create: this may be someone's development database.
    where: { email: { endsWith: '@example.com' }, isDemo: false },
  })
  await prisma.seat.updateMany({
    where: { trip: { travelDate: { in: seedDates } } },
    data: { status: 'AVAILABLE', holdId: null, holdExpiresAt: null },
  })
})

describe.sequential('VoyageBus API with MySQL persistence', () => {
  it.each(retiredDemoAccounts)(
    'retires shared demo $id without deleting its account',
    async ({ id, email }) => {
      // Two retired accounts share an email. Set the other one aside, and put
      // everything back afterwards: this may be someone's development database.
      const existed = await prisma.user.findUnique({ where: { id } })
      const holder = await prisma.user.findFirst({ where: { email, NOT: { id } } })
      if (holder)
        await prisma.user.update({
          where: { id: holder.id },
          data: { email: `set-aside-${holder.id}@voyagebus.invalid` },
        })
      onTestFinished(async () => {
        if (!existed) await prisma.user.deleteMany({ where: { id } })
        if (holder) await prisma.user.update({ where: { id: holder.id }, data: { email } })
      })
      await prisma.user.upsert({
        where: { id },
        create: {
          id,
          name: 'Retired Demo',
          email,
          passwordHash: await argon2.hash('test-only-password'),
        },
        update: { passwordHash: await argon2.hash('test-only-password') },
      })
      const agent = request.agent(app)
      const csrf = (await agent.get('/api/auth/csrf')).body.data.token
      await agent
        .post('/api/auth/login')
        .set('x-csrf-token', csrf)
        .send({ email, password: 'test-only-password' })
        .expect(401)
      await seedDemoData(seedDate)
      const retired = await prisma.user.findUniqueOrThrow({ where: { id } })
      expect(await argon2.verify(retired.passwordHash, 'test-only-password')).toBe(false)
    },
  )

  async function signedInAgent(email: string) {
    const agent = request.agent(app)
    const csrf = (await agent.get('/api/auth/csrf')).body.data.token
    await agent
      .post('/api/auth/register')
      .set('x-csrf-token', csrf)
      .send({ name: email.split('@')[0], email, password: 'test-only-password' })
      .expect(201)
    return { agent, csrf }
  }

  async function firstTrip() {
    return prisma.trip.findFirstOrThrow({
      where: { travelDate: new Date(`${seedDate}T00:00:00.000Z`) },
      orderBy: { id: 'asc' },
    })
  }

  async function createHold(agent: Agent, csrf: string, tripId: string, seatNumbers: string[]) {
    const response = await agent.post('/api/holds').set('x-csrf-token', csrf).send({ tripId, seatNumbers })
    expect(response.status).toBe(201)
    return response.body.data as { id: string; expiresAt: string; farePerSeat: number }
  }

  function confirm(
    agent: Agent,
    csrf: string,
    holdId: string,
    passengers: Array<{ name: string; age: number }>,
    key: string,
    scenario?: string,
  ) {
    const call = agent
      .post('/api/checkouts/confirm')
      .set('x-csrf-token', csrf)
      .set('idempotency-key', key)
      .send({ holdId, passengers })
    return scenario ? call.set('x-payment-scenario', scenario) : call
  }

  it('returns an OK health response without querying readiness state', async () => {
    const response = await request(app).get('/api/health')
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ data: { status: 'ok' } })
    const ready = await request(app).get('/api/ready').expect(200)
    expect(ready.body.data).toEqual({ status: 'ready', database: 'connected' })
  })

  it('returns stable JSON errors for unknown endpoints and malformed request bodies', async () => {
    const missing = await request(app).get('/api/not-a-route').expect(404)
    expect(missing.body.error).toEqual({ code: 'NOT_FOUND', message: 'That API endpoint does not exist.' })
    const malformed = await request(app)
      .post('/api/auth/login')
      .set('content-type', 'application/json')
      .send('{"email":')
      .expect(400)
    expect(malformed.body.error.code).toBe('MALFORMED_JSON')
    const oversized = await request(app)
      .post('/api/auth/login')
      .send({ email: 'x'.repeat(150_000) })
      .expect(413)
    expect(oversized.body.error.code).toBe('PAYLOAD_TOO_LARGE')
    const undecodable = await request(app).get('/api/buses/trip/%E0%A4%A').expect(400)
    expect(undecodable.body.error.code).toBe('BAD_REQUEST')
  })

  it('finds a route by the everyday name of a city', async () => {
    const route = await request(app)
      .get('/api/routes/search')
      .query({ source: ' hyd ', destination: 'Bangalore' })
      .expect(200)
    expect(route.body.data).toMatchObject({
      source: { name: 'Hyderabad' },
      destination: { name: 'Bengaluru' },
    })
  })

  it('seeds trips whose arrival time matches their duration, and corrects older ones', async () => {
    await prisma.trip.updateMany({ where: { travelDate: seedDates[0]! }, data: { arrivalTime: '12:34' } })
    await seedDemoData(seedDate)
    const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
    const trips = await prisma.trip.findMany({ where: { travelDate: { in: seedDates } } })
    expect(trips).toHaveLength(84)
    for (const trip of trips)
      expect((minutes(trip.departureTime) + trip.durationMinutes) % (24 * 60)).toBe(minutes(trip.arrivalTime))
  })

  it('persists registration and rejects a duplicate email', async () => {
    const first = await signedInAgent('persistent@example.com')
    await first.agent.get('/api/auth/me').expect(200)
    const another = request.agent(app)
    const csrf = (await another.get('/api/auth/csrf')).body.data.token
    const duplicate = await another
      .post('/api/auth/register')
      .set('x-csrf-token', csrf)
      .send({ name: 'Duplicate', email: 'persistent@example.com', password: 'test-only-password' })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body.error.code).toBe('EMAIL_IN_USE')
    const loginAgent = request.agent(app)
    const loginCsrf = (await loginAgent.get('/api/auth/csrf')).body.data.token
    await loginAgent
      .post('/api/auth/login')
      .set('x-csrf-token', loginCsrf)
      .send({ email: 'persistent@example.com', password: 'test-only-password' })
      .expect(200)
    await loginAgent.get('/api/auth/me').expect(200)
  })

  it('creates an isolated demo session bound to a 24-hour account', async () => {
    const agent = request.agent(app)
    const csrf = (await agent.get('/api/auth/csrf')).body.data.token
    const first = await agent.post('/api/auth/demo').set('x-csrf-token', csrf).send().expect(201)
    expect(first.body.data.user.email).toMatch(/^demo-[0-9a-f]+@demo\.voyagebus\.in$/)
    await agent.get('/api/auth/me').expect(200)
    const user = await prisma.user.findUniqueOrThrow({ where: { id: first.body.data.user.id } })
    expect(user.isDemo).toBe(true)
    expect(user.demoExpiresAt!.getTime()).toBeGreaterThan(Date.now())

    const secondAgent = request.agent(app)
    const secondCsrf = (await secondAgent.get('/api/auth/csrf')).body.data.token
    const second = await secondAgent.post('/api/auth/demo').set('x-csrf-token', secondCsrf).send().expect(201)
    expect(second.body.data.user.id).not.toBe(first.body.data.user.id)

    // A demo account has no password, so its email can never be used to log in.
    const login = await secondAgent
      .post('/api/auth/login')
      .set('x-csrf-token', secondCsrf)
      .send({ email: user.email, password: 'test-only-password' })
      .expect(401)
    expect(login.body.error.code).toBe('INVALID_CREDENTIALS')

    // The session token itself expires with the account, so an expired demo
    // session cannot outlive its account and reach bookings.
    const setCookieHeader = first.headers['set-cookie']
    const cookieValues = Array.isArray(setCookieHeader) ? setCookieHeader : [setCookieHeader]
    const setCookie = cookieValues.find((value) => value?.startsWith('voyagebus_session='))
    const sessionCookie = setCookie?.split(';')[0]?.split('=')[1]
    const jwt = await import('jsonwebtoken')
    const decoded = jwt.decode(sessionCookie!) as { exp: number }
    expect(decoded.exp * 1000).toBeLessThanOrEqual(user.demoExpiresAt!.getTime() + 5_000)
  })

  it('rolls the seed forward past a trip with an unbooked hold', async () => {
    const owner = await signedInAgent('seed-hold@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['1A'])
    try {
      await seedDemoData('2030-01-11')
      expect(await prisma.trip.count({ where: { travelDate: trip.travelDate } })).toBe(1)
      expect(await prisma.seat.count({ where: { tripId: trip.id, holdId: hold.id } })).toBe(1)
    } finally {
      await seedDemoData(seedDate)
    }
  })

  it('reruns the seed without duplicates or resetting seat state', async () => {
    const owner = await signedInAgent('seed-preserve@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['1A'])
    await confirm(owner.agent, owner.csrf, hold.id, [{ name: 'Seed Rider', age: 29 }], idKey('seed')).expect(
      200,
    )
    await seedDemoData(seedDate)
    const dates = [new Date(`${seedDate}T00:00:00.000Z`), new Date('2030-01-11T00:00:00.000Z')]
    expect(await prisma.trip.count({ where: { travelDate: { in: dates } } })).toBe(24)
    expect(await prisma.booking.count({ where: { tripId: trip.id, seatNumber: '1A' } })).toBe(1)
    expect(
      (
        await prisma.seat.findUniqueOrThrow({
          where: { tripId_seatNumber: { tripId: trip.id, seatNumber: '1A' } },
        })
      ).status,
    ).toBe('BOOKED')
  })

  it('returns route, trip, decimal, and seat data using the existing contract', async () => {
    const route = await request(app)
      .get('/api/routes/search')
      .query({ source: 'Hyderabad', destination: 'Vijayawada' })
      .expect(200)
    const trips = await request(app)
      .get('/api/buses')
      .query({ routeId: route.body.data.id, travelDate: seedDate, sort: 'price' })
      .expect(200)
    expect(trips.body.data).toHaveLength(2)
    expect(trips.body.data[0]).toMatchObject({ travelDate: seedDate, availableSeats: 24 })
    expect(typeof trips.body.data[0].fare).toBe('number')
    expect(trips.body.pagination).toEqual({ total: 2, page: 1, pageSize: 10 })
    const detail = await request(app)
      .get(`/api/buses/${trips.body.data[0].busId}`)
      .query({ tripId: trips.body.data[0].id })
      .expect(200)
    expect(detail.body.data.seats[0]).toMatchObject({ number: '1A', status: 'AVAILABLE' })
  })

  it('hides departed trips from search results', async () => {
    const route = await prisma.route.findFirstOrThrow({ orderBy: { id: 'asc' } })
    const base = {
      routeId: route.id,
      busId: (await prisma.bus.findFirstOrThrow()).id,
      arrivalTime: '13:30',
      durationMinutes: 360,
      fare: 500,
      policyId: (await prisma.cancellationPolicy.findFirstOrThrow()).id,
    }
    const today = new Date(`${istDate()}T00:00:00.000Z`)
    const departed = await Promise.all([
      prisma.trip.create({
        data: { ...base, travelDate: new Date('2020-01-01T00:00:00.000Z'), departureTime: '07:30' },
      }),
      // 00:00 IST today has always departed by the time the search runs.
      prisma.trip.create({ data: { ...base, travelDate: today, departureTime: '00:00' } }),
    ])
    try {
      const all = await request(app).get('/api/buses').query({ routeId: route.id, pageSize: 50 }).expect(200)
      const ids = all.body.data.map((trip: { id: string }) => trip.id)
      for (const trip of departed) expect(ids).not.toContain(trip.id)
      expect(all.body.data.some((trip: { travelDate: string }) => trip.travelDate === seedDate)).toBe(true)
      const past = await request(app)
        .get('/api/buses')
        .query({ routeId: route.id, travelDate: '2020-01-01' })
        .expect(200)
      expect(past.body.data).toEqual([])
    } finally {
      await prisma.trip.deleteMany({ where: { id: { in: departed.map((trip) => trip.id) } } })
    }
  })

  it('answers 503 STARTING until boot completes, keeping liveness up', async () => {
    setStarting(true)
    try {
      await request(app).get('/api/health').expect(200)
      const ready = await request(app).get('/api/ready').expect(503)
      expect(ready.body.error.code).toBe('STARTING')
      await request(app).get('/api/routes/search').expect(503)
    } finally {
      setStarting(false)
    }
    await request(app).get('/api/ready').expect(200)
  })

  it('rejects malformed search and pagination input', async () => {
    for (const travelDate of ['not-a-date', '2026-13-45', '2026-02-31'])
      await request(app).get('/api/buses').query({ travelDate }).expect(422)
    await request(app).get('/api/buses').query({ maxPrice: 'free' }).expect(422)
    const owner = await signedInAgent('pagination@example.com')
    await owner.agent.get('/api/bookings/me').query({ page: -1 }).expect(422)
  })

  it('waits out a short database stall instead of failing search and My bookings', async () => {
    const { agent } = await signedInAgent('stall@example.com')
    // Occupy all ten pooled connections for longer than Prisma's default 2s
    // limit on starting a transaction, and let them start before the requests.
    const stall = Promise.all(Array.from({ length: 10 }, () => prisma.$queryRaw`SELECT SLEEP(4)`))
    await sleep(1_000)
    const [trips, bookings] = await Promise.all([
      request(app).get('/api/buses?page=1&pageSize=6'),
      agent.get('/api/bookings/me'),
      stall,
    ])
    expect([trips.status, bookings.status]).toEqual([200, 200])
  })

  it('lists trips in departure order, with each trip on exactly one page', async () => {
    const pages = await Promise.all(
      [1, 2, 3].map((page) =>
        request(app).get('/api/buses').query({ travelDate: seedDate, sort: 'departure', page, pageSize: 4 }),
      ),
    )
    const trips = pages.flatMap((page) => page.body.data as Array<{ id: string; departureTime: string }>)
    expect(new Set(trips.map((trip) => trip.id)).size).toBe(12)
    const times = trips.map((trip) => trip.departureTime)
    expect(times).toEqual([...times].sort())
  })

  it('keeps one CSRF token per browser, so a second tab does not break the first', async () => {
    const browser = request.agent(app)
    const firstTab = (await browser.get('/api/auth/csrf')).body.data.token
    const secondTab = (await browser.get('/api/auth/csrf')).body.data.token
    expect(secondTab).toBe(firstTab)
    const forged = await request(app).get('/api/auth/csrf').set('Cookie', 'voyagebus_csrf=guessable')
    expect(forged.body.data.token).toMatch(/^[0-9a-f]{48}$/)
  })

  it('tells the UI whether registration is open', async () => {
    const config = await request(app).get('/api/auth/config').expect(200)
    expect(config.body.data).toEqual({ registrationEnabled: true })
  })

  it('requires an idempotency key to confirm', async () => {
    const owner = await signedInAgent('no-key@example.com')
    const response = await owner.agent
      .post('/api/checkouts/confirm')
      .set('x-csrf-token', owner.csrf)
      .send({ holdId: 'any', passengers: [{ name: 'No Key', age: 30 }] })
      .expect(400)
    expect(response.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED')
  })

  it('rejects the removed direct booking path in favour of holds + checkout', async () => {
    const owner = await signedInAgent('gone@example.com')
    const trip = await firstTrip()
    const response = await owner.agent
      .post('/api/bookings')
      .set('x-csrf-token', owner.csrf)
      .send({ tripId: trip.id, passengers: [{ seatNumber: '1A', name: 'A Traveller', age: 28 }] })
      .expect(410)
    expect(response.body.error.code).toBe('BOOKINGS_VIA_CHECKOUT')
  })

  it('resolves a hold race with exactly one winner and no partial ownership', async () => {
    const first = await signedInAgent('hold-race-a@example.com')
    const second = await signedInAgent('hold-race-b@example.com')
    // A third traveller probes the partial rollback: unlike the race losers,
    // they hold nothing on this trip, so their multi-seat request must fail
    // against the winner's seat and claim nothing.
    const outsider = await signedInAgent('hold-race-c@example.com')
    const trip = await firstTrip()
    const payload = { tripId: trip.id, seatNumbers: ['1C', '1D'] }
    const [one, two] = await Promise.all([
      first.agent.post('/api/holds').set('x-csrf-token', first.csrf).send(payload),
      second.agent.post('/api/holds').set('x-csrf-token', second.csrf).send(payload),
    ])
    expect([one.status, two.status].sort()).toEqual([201, 409])
    const held = await prisma.seat.findMany({
      where: { tripId: trip.id, seatNumber: { in: ['1C', '1D'] } },
      orderBy: { seatNumber: 'asc' },
    })
    expect(held.every((seat) => seat.status === 'HELD')).toBe(true)
    expect(new Set(held.map((seat) => seat.holdId)).size).toBe(1)

    const partial = await outsider.agent
      .post('/api/holds')
      .set('x-csrf-token', outsider.csrf)
      .send({ tripId: trip.id, seatNumbers: ['2C', '1C'] })
      .expect(409)
    expect(partial.body.error.code).toBe('SEAT_UNAVAILABLE')
    expect(
      (
        await prisma.seat.findUniqueOrThrow({
          where: { tripId_seatNumber: { tripId: trip.id, seatNumber: '2C' } },
        })
      ).status,
    ).toBe('AVAILABLE')
  })

  it('holds seats exclusively, replaces a previous hold, and exposes them as unavailable to others', async () => {
    const owner = await signedInAgent('hold-owner@example.com')
    const stranger = await signedInAgent('hold-stranger@example.com')
    const trip = await firstTrip()
    const hold = await owner.agent
      .post('/api/holds')
      .set('x-csrf-token', owner.csrf)
      .send({ tripId: trip.id, seatNumbers: ['5A', '5B'] })
      .expect(201)
    expect(hold.body.data.seatNumbers).toEqual(['5A', '5B'])
    const ownView = await owner.agent.get(`/api/buses/trip/${trip.id}`).expect(200)
    expect(ownView.body.data.seats.find((seat: { number: string }) => seat.number === '5A')).toMatchObject({
      status: 'HELD',
      heldByYou: true,
    })
    const strangerView = await stranger.agent.get(`/api/buses/trip/${trip.id}`).expect(200)
    expect(
      strangerView.body.data.seats.find((seat: { number: string }) => seat.number === '5A'),
    ).toMatchObject({ status: 'HELD' })

    const replaced = await owner.agent
      .post('/api/holds')
      .set('x-csrf-token', owner.csrf)
      .send({ tripId: trip.id, seatNumbers: ['6A'] })
      .expect(201)
    expect(
      (
        await prisma.seat.findUniqueOrThrow({
          where: { tripId_seatNumber: { tripId: trip.id, seatNumber: '5A' } },
        })
      ).status,
    ).toBe('AVAILABLE')
    await stranger.agent
      .post('/api/holds')
      .set('x-csrf-token', stranger.csrf)
      .send({ tripId: trip.id, seatNumbers: ['6A'] })
      .expect(409)
    // Repeating a release is harmless, so a retried request never errors.
    for (let repeat = 0; repeat < 2; repeat += 1)
      await owner.agent
        .delete(`/api/holds/${replaced.body.data.id}`)
        .set('x-csrf-token', owner.csrf)
        .send()
        .expect(204)
    expect(
      (
        await prisma.seat.findUniqueOrThrow({
          where: { tripId_seatNumber: { tripId: trip.id, seatNumber: '6A' } },
        })
      ).status,
    ).toBe('AVAILABLE')
  })

  it('leaves one active hold when a traveller sends two requests at once', async () => {
    const traveller = await signedInAgent('double-hold@example.com')
    const trip = await firstTrip()
    const responses = await Promise.all(
      [['1A', '1B'], ['2A', '2B'], ['3A']].map((seatNumbers) =>
        traveller.agent
          .post('/api/holds')
          .set('x-csrf-token', traveller.csrf)
          .send({ tripId: trip.id, seatNumbers }),
      ),
    )
    expect(responses.map(({ status }) => status)).toEqual([201, 201, 201])
    expect(await prisma.seatHold.count({ where: { tripId: trip.id, status: 'ACTIVE' } })).toBe(1)
    const active = await prisma.seatHold.findFirstOrThrow({
      where: { tripId: trip.id, status: 'ACTIVE' },
      include: { seats: true },
    })
    expect(await prisma.seat.count({ where: { tripId: trip.id, status: 'HELD' } })).toBe(active.seats.length)
  })

  it('treats an expired hold as logically available to another traveller without a cleanup job', async () => {
    const owner = await signedInAgent('hold-expired@example.com')
    const stranger = await signedInAgent('hold-takeover@example.com')
    const trip = await firstTrip()
    const hold = await owner.agent
      .post('/api/holds')
      .set('x-csrf-token', owner.csrf)
      .send({ tripId: trip.id, seatNumbers: ['4B'] })
      .expect(201)
    const past = new Date(Date.now() - 1_000)
    await prisma.seatHold.update({ where: { id: hold.body.data.id }, data: { expiresAt: past } })
    await prisma.seat.updateMany({ where: { holdId: hold.body.data.id }, data: { holdExpiresAt: past } })

    const stale = await owner.agent.get(`/api/holds/${hold.body.data.id}`).expect(200)
    expect(stale.body.data.state).toBe('EXPIRED')
    const anonymousView = await request(app).get(`/api/buses/trip/${trip.id}`).expect(200)
    expect(
      anonymousView.body.data.seats.find((seat: { number: string }) => seat.number === '4B').status,
    ).toBe('AVAILABLE')

    const takeover = await stranger.agent
      .post('/api/holds')
      .set('x-csrf-token', stranger.csrf)
      .send({ tripId: trip.id, seatNumbers: ['4B'] })
      .expect(201)
    const takenHold = await prisma.seatHold.findUniqueOrThrow({
      where: { id: takeover.body.data.id },
      include: { user: true },
    })
    expect(takenHold.user.email).toBe('hold-takeover@example.com')
  })

  it('rejects holds for departed trips', async () => {
    const owner = await signedInAgent('departed@example.com')
    const trip = await prisma.trip.create({
      data: {
        routeId: (await prisma.route.findFirstOrThrow()).id,
        busId: (await prisma.bus.findFirstOrThrow()).id,
        travelDate: new Date('2020-01-01T00:00:00.000Z'),
        departureTime: '07:30',
        arrivalTime: '13:30',
        durationMinutes: 360,
        fare: 500,
        policyId: (await prisma.cancellationPolicy.findFirstOrThrow()).id,
      },
    })
    const response = await owner.agent
      .post('/api/holds')
      .set('x-csrf-token', owner.csrf)
      .send({ tripId: trip.id, seatNumbers: ['1A'] })
      .expect(409)
    expect(response.body.error.code).toBe('TRIP_DEPARTED')
    await prisma.trip.delete({ where: { id: trip.id } })
  })

  it('confirms a checkout to tickets and replays the same key to the same PNR', async () => {
    const owner = await signedInAgent('confirm@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['2A', '2B'])
    const key = idKey('replay')
    const passengers = [
      { name: 'First Rider', age: 35 },
      { name: 'Second Rider', age: 36 },
    ]
    const created = await confirm(owner.agent, owner.csrf, hold.id, passengers, key).expect(200)
    expect(created.body.data.attempt.status).toBe('SUCCEEDED')
    expect(created.body.data.booking.tickets).toHaveLength(2)
    expect(created.body.data.booking.status).toBe('ACTIVE')

    const replay = await confirm(owner.agent, owner.csrf, hold.id, passengers, key).expect(200)
    expect(replay.body.data.booking.id).toBe(created.body.data.booking.id)
    expect(replay.body.data.booking.pnr).toBe(created.body.data.booking.pnr)
    expect(await prisma.bookingGroup.count({ where: { holdId: hold.id } })).toBe(1)
    expect(await prisma.booking.count({ where: { groupId: created.body.data.booking.id } })).toBe(2)

    const reused = await confirm(
      owner.agent,
      owner.csrf,
      hold.id,
      [{ name: 'Someone Else', age: 20 }],
      key,
    ).expect(409)
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED')
  })

  it('allows exactly one booking when the same key is confirmed concurrently', async () => {
    const owner = await signedInAgent('concurrent-confirm@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['3A'])
    const key = idKey('concurrent')
    const [one, two] = await Promise.all([
      confirm(owner.agent, owner.csrf, hold.id, [{ name: 'Race Rider', age: 31 }], key),
      confirm(owner.agent, owner.csrf, hold.id, [{ name: 'Race Rider', age: 31 }], key),
    ])
    const statuses = [one.body.data.attempt.status, two.body.data.attempt.status]
    expect(statuses).toEqual(['SUCCEEDED', 'SUCCEEDED'])
    const ids = [one.body.data.booking.id, two.body.data.booking.id]
    expect(new Set(ids).size).toBe(1)
    expect(await prisma.bookingGroup.count({ where: { holdId: hold.id } })).toBe(1)
    expect(
      (
        await prisma.seat.findUniqueOrThrow({
          where: { tripId_seatNumber: { tripId: trip.id, seatNumber: '3A' } },
        })
      ).status,
    ).toBe('BOOKED')
  })

  it('keeps the hold available for a new-key retry after a declined payment', async () => {
    const owner = await signedInAgent('payment-fail@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['4C'])
    const declined = await confirm(
      owner.agent,
      owner.csrf,
      hold.id,
      [{ name: 'Declined Rider', age: 41 }],
      idKey('fail'),
      'failure',
    ).expect(202)
    expect(declined.body.data.attempt.status).toBe('FAILED')
    expect(declined.body.data.attempt.message).toContain('No charge occurred')

    const holdAfter = await owner.agent.get(`/api/holds/${hold.id}`).expect(200)
    expect(holdAfter.body.data.state).toBe('ACTIVE')
    const retry = await confirm(
      owner.agent,
      owner.csrf,
      hold.id,
      [{ name: 'Declined Rider', age: 41 }],
      idKey('retry'),
    ).expect(200)
    expect(retry.body.data.attempt.status).toBe('SUCCEEDED')
    expect(retry.body.data.booking.tickets[0].seatNumber).toBe('4C')
  })

  it('recovers a lost payment response to the same PNR, including across a client restart', async () => {
    const owner = await signedInAgent('payment-lost@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['5C'])
    const key = idKey('lost')
    const passengers = [{ name: 'Lost Rider', age: 45 }]
    const pending = await confirm(owner.agent, owner.csrf, hold.id, passengers, key, 'lost').expect(202)
    expect(pending.body.data.attempt.status).toBe('PENDING')
    expect(await prisma.bookingGroup.count({ where: { holdId: hold.id } })).toBe(0)

    // Simulate a process restart between the charge and the recovery.
    await prisma.$disconnect()
    await prisma.$connect()

    const recovered = await owner.agent
      .get(`/api/checkouts/attempts/${pending.body.data.attempt.id}`)
      .expect(200)
    expect(recovered.body.data.attempt.status).toBe('SUCCEEDED')
    const retryWithSameKey = await confirm(owner.agent, owner.csrf, hold.id, passengers, key).expect(200)
    expect(retryWithSameKey.body.data.booking.pnr).toBe(recovered.body.data.booking.pnr)
    expect(await prisma.bookingGroup.count({ where: { holdId: hold.id } })).toBe(1)
  })

  async function expireHold(holdId: string) {
    const past = new Date(Date.now() - 1_000)
    await prisma.seatHold.update({ where: { id: holdId }, data: { expiresAt: past } })
    await prisma.seat.updateMany({ where: { holdId }, data: { holdExpiresAt: past } })
  }

  it('issues no ticket and flags reconciliation when simulated success arrives after expiry', async () => {
    const owner = await signedInAgent('late-success@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['6B'])
    const passengers = [{ name: 'Late Rider', age: 50 }]
    const key = idKey('late')
    const pending = await confirm(owner.agent, owner.csrf, hold.id, passengers, key, 'lost').expect(202)
    await expireHold(hold.id)

    // The poll, a second poll and a same-key retry all report one settled state.
    const attemptUrl = `/api/checkouts/attempts/${pending.body.data.attempt.id}`
    for (const response of [
      await owner.agent.get(attemptUrl).expect(200),
      await owner.agent.get(attemptUrl).expect(200),
      await confirm(owner.agent, owner.csrf, hold.id, passengers, key).expect(202),
    ]) {
      expect(response.body.data.attempt.status).toBe('RECONCILIATION_REQUIRED')
      expect(response.body.data.booking).toBeUndefined()
    }
    expect(await prisma.bookingGroup.count({ where: { holdId: hold.id } })).toBe(0)
    expect(await prisma.seat.count({ where: { tripId: trip.id, status: 'BOOKED' } })).toBe(0)
  })

  it('never starts a payment for an expired hold or a wrong passenger count', async () => {
    const owner = await signedInAgent('no-charge@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['6B', '6C'])
    const one = [{ name: 'Only Rider', age: 50 }]
    const mismatch = await confirm(owner.agent, owner.csrf, hold.id, one, idKey('count')).expect(409)
    expect(mismatch.body.error.code).toBe('PASSENGER_COUNT_MISMATCH')

    await expireHold(hold.id)
    const two = [...one, { name: 'Other Rider', age: 51 }]
    const expired = await confirm(owner.agent, owner.csrf, hold.id, two, idKey('expired')).expect(409)
    expect(expired.body.error.code).toBe('HOLD_EXPIRED')
    expect(await prisma.paymentAttempt.count({ where: { holdId: hold.id } })).toBe(0)
  })

  it('does not pay twice when booked seats are confirmed again with a fresh key', async () => {
    const owner = await signedInAgent('fresh-key@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['1D'])
    const rider = { name: 'Fresh Rider', age: 28 }
    const first = await confirm(owner.agent, owner.csrf, hold.id, [rider], idKey('one')).expect(200)
    const edited = [{ ...rider, name: 'Edited Rider' }]
    const second = await confirm(owner.agent, owner.csrf, hold.id, edited, idKey('two')).expect(200)
    expect(second.body.data.booking.pnr).toBe(first.body.data.booking.pnr)
    expect(await prisma.paymentAttempt.count({ where: { holdId: hold.id } })).toBe(1)
  })

  it('settles a declined payment through the status poll instead of leaving it pending', async () => {
    const owner = await signedInAgent('poll-declined@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['4D'])
    const rider = [{ name: 'Polled Rider', age: 41 }]
    const pending = await confirm(owner.agent, owner.csrf, hold.id, rider, idKey('poll'), 'lost').expect(202)
    const { id } = pending.body.data.attempt
    await prisma.paymentAttempt.update({ where: { id }, data: { providerScenario: 'failure' } })
    const polled = await owner.agent.get(`/api/checkouts/attempts/${id}`).expect(200)
    expect(polled.body.data.attempt.status).toBe('FAILED')
  })

  it('persists a group and supports partial then final cancellation', async () => {
    const owner = await signedInAgent('cancel@example.com')
    const stranger = await signedInAgent('stranger@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['1A', '1B'])
    const created = await confirm(
      owner.agent,
      owner.csrf,
      hold.id,
      [
        { name: 'First Rider', age: 35 },
        { name: 'Second Rider', age: 36 },
      ],
      idKey('cancel'),
    ).expect(200)
    const [firstTicket, secondTicket] = created.body.data.booking.tickets
    await stranger.agent
      .patch(`/api/bookings/${firstTicket.id}/cancel`)
      .set('x-csrf-token', stranger.csrf)
      .send()
      .expect(403)
    // The server quote drives the UI and the commit recalculates the same.
    const quote = await owner.agent.get(`/api/bookings/${firstTicket.id}/cancellation-quote`).expect(200)
    expect(quote.body.data.eligible).toBe(true)
    expect(quote.body.data.refundPercent).toBeGreaterThanOrEqual(25)
    expect(quote.body.data.policy.rules.length).toBeGreaterThan(1)
    const partial = await owner.agent
      .patch(`/api/bookings/${firstTicket.id}/cancel`)
      .set('x-csrf-token', owner.csrf)
      .send()
      .expect(200)
    expect(partial.body.data.status).toBe('PARTIALLY_CANCELLED')
    expect(partial.body.data.tickets[0].refundAmount).toBe(quote.body.data.refundAmount)
    const final = await owner.agent
      .patch(`/api/bookings/${secondTicket.id}/cancel`)
      .set('x-csrf-token', owner.csrf)
      .send()
      .expect(200)
    expect(final.body.data.status).toBe('CANCELLED')
    await owner.agent
      .patch(`/api/bookings/${secondTicket.id}/cancel`)
      .set('x-csrf-token', owner.csrf)
      .send()
      .expect(409)
  })

  it('handles concurrent duplicate cancellation without releasing a seat twice', async () => {
    const owner = await signedInAgent('concurrent-cancel@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['3B'])
    const created = await confirm(
      owner.agent,
      owner.csrf,
      hold.id,
      [{ name: 'Concurrent Rider', age: 38 }],
      idKey('ccancel'),
    ).expect(200)
    const ticketId = created.body.data.booking.tickets[0].id
    const [one, two] = await Promise.all([
      owner.agent.patch(`/api/bookings/${ticketId}/cancel`).set('x-csrf-token', owner.csrf).send(),
      owner.agent.patch(`/api/bookings/${ticketId}/cancel`).set('x-csrf-token', owner.csrf).send(),
    ])
    expect([one.status, two.status].sort()).toEqual([200, 409])
    expect(
      (
        await prisma.seat.findUniqueOrThrow({
          where: { tripId_seatNumber: { tripId: trip.id, seatNumber: '3B' } },
        })
      ).status,
    ).toBe('AVAILABLE')
  })

  it('keeps a booking on its checkout-time policy even after the operator re-versions', async () => {
    const owner = await signedInAgent('snapshot@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['5D'])
    const created = await confirm(
      owner.agent,
      owner.csrf,
      hold.id,
      [{ name: 'Snapshot Rider', age: 44 }],
      idKey('snapshot'),
    ).expect(200)
    const ticketId = created.body.data.booking.tickets[0].id
    const snapshot = created.body.data.booking.policySnapshot
    expect(snapshot.rules.length).toBeGreaterThan(1)

    // The operator ships a harsher version after the sale.
    await prisma.cancellationPolicy.create({
      data: {
        operatorId: (
          await prisma.cancellationPolicy.findFirstOrThrow({ where: { version: snapshot.version } })
        ).operatorId,
        version: 99,
        isActive: true,
        rules: [{ beforeDepartureHours: 999, refundPercent: 5 }],
      },
    })

    try {
      const quote = await owner.agent.get(`/api/bookings/${ticketId}/cancellation-quote`).expect(200)
      expect(quote.body.data.policy.version).toBe(snapshot.version)
      expect(quote.body.data.policy.rules).toEqual(snapshot.rules)
    } finally {
      await prisma.cancellationPolicy.deleteMany({ where: { version: 99 } })
    }
  })

  it('cancels two different tickets concurrently and lands on the right final group status', async () => {
    const owner = await signedInAgent('two-cancels@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['2C', '2D'])
    const created = await confirm(
      owner.agent,
      owner.csrf,
      hold.id,
      [
        { name: 'Twin One', age: 30 },
        { name: 'Twin Two', age: 31 },
      ],
      idKey('twins'),
    ).expect(200)
    const [firstTicket, secondTicket] = created.body.data.booking.tickets
    const [one, two] = await Promise.all([
      owner.agent.patch(`/api/bookings/${firstTicket.id}/cancel`).set('x-csrf-token', owner.csrf).send(),
      owner.agent.patch(`/api/bookings/${secondTicket.id}/cancel`).set('x-csrf-token', owner.csrf).send(),
    ])
    expect([one.status, two.status].sort()).toEqual([200, 200])
    const group = await prisma.bookingGroup.findUniqueOrThrow({
      where: { id: created.body.data.booking.id },
    })
    const booking = await owner.agent.get(`/api/bookings/group/${group.id}`).expect(200)
    expect(booking.body.data.status).toBe('CANCELLED')
    const seats = await prisma.seat.findMany({
      where: { tripId: trip.id, seatNumber: { in: ['2C', '2D'] } },
    })
    expect(seats.every((seat) => seat.status === 'AVAILABLE')).toBe(true)
    expect(
      (await prisma.booking.findMany({ where: { groupId: group.id } })).every(
        (ticket) => ticket.status === 'CANCELLED' && ticket.refundAmount!.greaterThan(0),
      ),
    ).toBe(true)
  })

  it('closes cancellation near departure with an honest reason', async () => {
    const owner = await signedInAgent('closing@example.com')
    // Every policy closes at least three hours out, so this trip is inside the window.
    const soon = new Date(Date.now() + 30 * 60_000)
    const trip = await prisma.trip.create({
      data: {
        routeId: (await prisma.route.findFirstOrThrow()).id,
        busId: (await prisma.bus.findFirstOrThrow()).id,
        policyId: (await prisma.cancellationPolicy.findFirstOrThrow()).id,
        travelDate: new Date(`${istDate(soon)}T00:00:00.000Z`),
        departureTime: istTime(soon),
        arrivalTime: '23:55',
        durationMinutes: 5,
        fare: 400,
        seats: { create: { seatNumber: '1A', deck: 1, row: 1, column: 1 } },
      },
    })
    try {
      const hold = await createHold(owner.agent, owner.csrf, trip.id, ['1A'])
      const created = await confirm(
        owner.agent,
        owner.csrf,
        hold.id,
        [{ name: 'Closing Rider', age: 33 }],
        idKey('closing'),
      ).expect(200)
      const ticketId = created.body.data.booking.tickets[0].id
      const quote = await owner.agent.get(`/api/bookings/${ticketId}/cancellation-quote`).expect(200)
      expect(quote.body.data.eligible).toBe(false)
      expect(quote.body.data.reason).toContain('closed')
      const refused = await owner.agent
        .patch(`/api/bookings/${ticketId}/cancel`)
        .set('x-csrf-token', owner.csrf)
        .send()
        .expect(409)
      expect(refused.body.error.code).toBe('CANCELLATION_CLOSED')
      expect(await prisma.seat.count({ where: { tripId: trip.id, status: 'BOOKED' } })).toBe(1)
    } finally {
      const ofTrip = { where: { tripId: trip.id } }
      await prisma.paymentAttempt.deleteMany({ where: { hold: { tripId: trip.id } } })
      await prisma.booking.deleteMany(ofTrip)
      await prisma.bookingGroup.deleteMany({ where: { hold: { tripId: trip.id } } })
      await prisma.seat.deleteMany(ofTrip)
      await prisma.seatHold.deleteMany(ofTrip)
      await prisma.trip.delete({ where: { id: trip.id } })
    }
  })

  it('retrieves the same booking and PNR after reconnecting the database client', async () => {
    const owner = await signedInAgent('restart@example.com')
    const trip = await firstTrip()
    const hold = await createHold(owner.agent, owner.csrf, trip.id, ['4A'])
    const created = await confirm(
      owner.agent,
      owner.csrf,
      hold.id,
      [{ name: 'Restart Rider', age: 40 }],
      idKey('restart'),
    ).expect(200)
    await prisma.$disconnect()
    await prisma.$connect()
    const freshAgent = request.agent(app)
    const csrf = (await freshAgent.get('/api/auth/csrf')).body.data.token
    await freshAgent
      .post('/api/auth/login')
      .set('x-csrf-token', csrf)
      .send({ email: 'restart@example.com', password: 'test-only-password' })
      .expect(200)
    const bookings = await freshAgent.get('/api/bookings/me').expect(200)
    expect(bookings.body.data[0].pnr).toBe(created.body.data.booking.pnr)
  })
})

describe('fallback trip parser', () => {
  it('extracts supported city aliases, preferences, date, and budget', () => {
    const result = parseSearchFallback('AC sleeper from Hyd to Bangalore tomorrow night under ₹1200')
    expect(result).toMatchObject({
      source: 'Hyderabad',
      destination: 'Bengaluru',
      busType: 'SLEEPER',
      isAc: true,
      timePreference: 'night',
      maxPrice: 1200,
      provider: 'fallback',
    })
    expect(result.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })
})
