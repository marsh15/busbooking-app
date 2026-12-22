import axios, { isAxiosError } from 'axios'
import { getApiCode } from './errors'
import type {
  BookingGroup,
  CancellationQuote,
  CheckoutResult,
  Paginated,
  ParsedSearch,
  RouteInfo,
  SeatHold,
  TripCard,
  TripDetail,
  User,
} from '../types'

const api = axios.create({
  baseURL: import.meta.env.VITE_API_BASE_URL || '/api',
  withCredentials: true,
  // Longer than a cold start of the sleeping demo server, but never endless.
  timeout: 65_000,
})

let csrfToken: Promise<string> | undefined
const fetchCsrfToken = () =>
  api.get<{ data: { token: string } }>('/auth/csrf').then((response) => response.data.data.token)

// Every mutation gets a token here, so no endpoint can forget to ask for one.
api.interceptors.request.use(async (config) => {
  if (['get', 'head'].includes(config.method ?? 'get')) return config
  csrfToken ??= fetchCsrfToken()
  try {
    config.headers['x-csrf-token'] = await csrfToken
  } catch (error) {
    csrfToken = undefined
    throw error
  }
  return config
})

// The cookie can disappear while a tab stays open. Fetch a new pair, retry once.
api.interceptors.response.use(undefined, async (error: unknown) => {
  if (!isAxiosError(error) || !error.config || getApiCode(error) !== 'CSRF_INVALID') throw error
  const config = error.config as typeof error.config & { csrfRetried?: boolean }
  if (config.csrfRetried) throw error
  config.csrfRetried = true
  csrfToken = undefined
  return api.request(config)
})

const data = <T>(request: Promise<{ data: { data: T } }>) => request.then((response) => response.data.data)
const paginated = <T>(request: Promise<{ data: Paginated<T> }>) => request.then((response) => response.data)

type QueryParams = Record<string, string | number | undefined>

export const client = {
  ready: () => api.get('/ready').then(() => true),
  config: () => data<{ registrationEnabled: boolean }>(api.get('/auth/config')),
  me: () => data<{ user: User }>(api.get('/auth/me')),
  login: (values: { email: string; password: string }) =>
    data<{ user: User }>(api.post('/auth/login', values)),
  register: (values: { name: string; email: string; password: string }) =>
    data<{ user: User }>(api.post('/auth/register', values)),
  startDemo: () => data<{ user: User }>(api.post('/auth/demo', {})),
  logout: () => data<{ loggedOut: boolean }>(api.post('/auth/logout', {})),
  route: (source: string, destination: string) =>
    data<RouteInfo>(api.get('/routes/search', { params: { source, destination } })),
  routes: () => data<RouteInfo[]>(api.get('/routes/search')),
  tripsPage: (params: QueryParams) => paginated<TripCard[]>(api.get('/buses', { params })),
  trip: (busId: string, tripId: string) =>
    data<TripDetail>(api.get(`/buses/${busId}`, { params: { tripId } })),
  tripById: (tripId: string) => data<TripDetail>(api.get(`/buses/trip/${tripId}`)),
  parse: (query: string) => data<ParsedSearch>(api.post('/ai/parse-search', { query })),
  hold: (tripId: string, seatNumbers: string[]) =>
    data<SeatHold>(api.post('/holds', { tripId, seatNumbers })),
  getHold: (holdId: string) => data<SeatHold>(api.get(`/holds/${holdId}`)),
  releaseHold: (holdId: string) => api.delete(`/holds/${holdId}`).then(() => undefined),
  confirm: (holdId: string, passengers: Array<{ name: string; age: number }>, idempotencyKey: string) =>
    data<CheckoutResult>(
      api.post(
        '/checkouts/confirm',
        { holdId, passengers },
        { headers: { 'idempotency-key': idempotencyKey } },
      ),
    ),
  getAttempt: (attemptId: string) => data<CheckoutResult>(api.get(`/checkouts/attempts/${attemptId}`)),
  bookings: (page = 1, pageSize = 20) =>
    paginated<BookingGroup[]>(api.get('/bookings/me', { params: { page, pageSize } })),
  booking: (id: string) => data<BookingGroup>(api.get(`/bookings/group/${id}`)),
  cancellationQuote: (ticketId: string) =>
    data<CancellationQuote>(api.get(`/bookings/${ticketId}/cancellation-quote`)),
  cancel: (ticketId: string) => data<BookingGroup>(api.patch(`/bookings/${ticketId}/cancel`)),
}
