import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useForm, useFieldArray, type Resolver } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { client } from '../lib/api'
import { z } from '../lib/zod'
import { getApiCode, getApiMessage } from '../lib/errors'
import { formatDate, formatRupees } from '../lib/format'
import { useTitle } from '../lib/navigation'
import { closingWindow, policyWindows } from '../lib/policy'
import { useSelectedSeats, useSelection } from '../store'
import type { SeatHold, TripDetail } from '../types'

const valuesSchema = z.object({
  passengers: z.array(
    z.object({
      name: z
        .string()
        .trim()
        .min(2, 'Enter the traveller’s full name.')
        .max(60, 'Use at most 60 characters.'),
      age: z.coerce
        .number()
        .int('Enter a whole number.')
        .min(1, 'Age must be at least 1.')
        .max(120, 'Age must be 120 or less.'),
    }),
  ),
})
type CheckoutValues = z.infer<typeof valuesSchema>

// One key per payment try, kept across a refresh so an interrupted payment
// resumes instead of paying again.
const storageKey = (holdId: string) => `voyage-checkout-key-${holdId}`
const paymentKey = (holdId: string) => {
  const existing = sessionStorage.getItem(storageKey(holdId))
  if (existing) return existing
  const key = `ui-${crypto.randomUUID()}`
  sessionStorage.setItem(storageKey(holdId), key)
  return key
}
const forgetPaymentKey = (holdId: string) => sessionStorage.removeItem(storageKey(holdId))

/** Milliseconds left until `deadline` (a local timestamp), ticking each second. */
function useCountdown(deadline: number) {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return Math.max(deadline - now, 0)
}

const formatClock = (ms: number) => {
  const totalSeconds = Math.ceil(ms / 1000)
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0')
  const seconds = String(totalSeconds % 60).padStart(2, '0')
  return `${minutes}:${seconds}`
}

/** Every checkout screen that is a message rather than the form. */
function Notice({ title, children, busy }: { title: string; children: ReactNode; busy?: boolean }) {
  return (
    <main id="main-content" className="page-shell">
      <div className="empty-state" role={busy ? 'status' : undefined}>
        <h1>{title}</h1>
        {children}
      </div>
    </main>
  )
}

function SeatMapLink({ trip, children }: { trip: TripDetail | undefined; children: ReactNode }) {
  return trip ? (
    <Link className="primary" to={`/bus/${trip.busId}?tripId=${trip.id}`}>
      {children}
    </Link>
  ) : (
    <Link className="primary" to="/">
      Find buses
    </Link>
  )
}

/**
 * The URL decides the step. Without `?hold=` the selected seats still have to be
 * held; with it, the server-owned hold is restored, including after a refresh.
 */
export function CheckoutPage() {
  useTitle('Checkout')
  const { tripId = '' } = useParams()
  const [searchParams] = useSearchParams()
  const holdId = searchParams.get('hold')
  const trip = useQuery({ queryKey: ['checkout-trip', tripId], queryFn: () => client.tripById(tripId) }).data

  return holdId ? (
    <HeldCheckout key={holdId} holdId={holdId} trip={trip} />
  ) : (
    <AcquireHold tripId={tripId} trip={trip} />
  )
}

function AcquireHold({ tripId, trip }: { tripId: string; trip: TripDetail | undefined }) {
  const [, setSearchParams] = useSearchParams()
  const queryClient = useQueryClient()
  const seats = useSelectedSeats(tripId)
  const { mutate, error } = useMutation({
    mutationFn: () => client.hold(tripId, seats),
    onSuccess: (hold) => {
      queryClient.setQueryData(['hold', hold.id], hold)
      setSearchParams({ hold: hold.id }, { replace: true })
    },
  })

  // Ask once: a second hold would replace the first while the page is still
  // moving to it. The microtask waits for StrictMode's second effect pass, which
  // would otherwise detach this component from the request's result.
  const requested = useRef(false)
  useEffect(() => {
    if (requested.current || seats.length === 0) return
    requested.current = true
    void Promise.resolve().then(() => mutate())
  }, [seats.length, mutate])

  if (seats.length === 0)
    return (
      <Notice title="Choose seats first">
        <p>Pick the seats you want from the bus page before checkout.</p>
        <SeatMapLink trip={trip}>Back to the seat map</SeatMapLink>
      </Notice>
    )
  if (error)
    return (
      <Notice
        title={
          getApiCode(error) === 'SEAT_UNAVAILABLE'
            ? 'Those seats just went'
            : 'We couldn’t reserve your seats'
        }
      >
        <p>{getApiMessage(error) ?? 'Check your connection and try again. Nothing was charged.'}</p>
        <SeatMapLink trip={trip}>Back to the seat map</SeatMapLink>
      </Notice>
    )
  return (
    <Notice title="Reserving your seats…" busy>
      <p>Hold on a moment while we hold these seats for you.</p>
    </Notice>
  )
}

function HeldCheckout({ holdId, trip }: { holdId: string; trip: TripDetail | undefined }) {
  // No polling: only this traveller can change the hold, and the countdown
  // already knows when it lapses.
  const holdQuery = useQuery({ queryKey: ['hold', holdId], queryFn: () => client.getHold(holdId) })
  const hold = holdQuery.data

  if (!hold)
    return holdQuery.isError ? (
      <Notice title="We couldn’t open this checkout">
        <p>{getApiMessage(holdQuery.error) ?? 'Check your connection and try again.'}</p>
        {getApiCode(holdQuery.error) === 'HOLD_NOT_FOUND' ? (
          <SeatMapLink trip={trip}>Choose seats again</SeatMapLink>
        ) : (
          <button type="button" className="primary" onClick={() => void holdQuery.refetch()}>
            Try again
          </button>
        )}
      </Notice>
    ) : (
      <Notice title="Restoring your seats…" busy>
        <p>One moment while we find your reservation.</p>
      </Notice>
    )

  if (hold.state === 'CONSUMED')
    return (
      <Notice title="These seats are booked">
        <p>Find the tickets in your bookings.</p>
        <Link className="primary" to="/my-bookings">
          View my bookings
        </Link>
      </Notice>
    )
  if (hold.state !== 'ACTIVE') return <HoldEnded trip={trip} />

  // Measured from when the answer arrived, so a wrong device clock cannot make
  // a fresh hold look expired.
  return <TravellerForm hold={hold} trip={trip} deadline={holdQuery.dataUpdatedAt + hold.expiresInMs} />
}

function HoldEnded({ trip }: { trip: TripDetail | undefined }) {
  return (
    <Notice title="Your hold on these seats has ended">
      <p>
        Seats are held for ten minutes while traveller details are entered. The seats were released and
        nothing was charged.
      </p>
      <SeatMapLink trip={trip}>Choose seats again</SeatMapLink>
    </Notice>
  )
}

function TravellerForm({
  hold,
  trip,
  deadline,
}: {
  hold: SeatHold
  trip: TripDetail | undefined
  deadline: number
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const clearSelection = useSelection((state) => state.clear)
  const remainingMs = useCountdown(deadline)
  const seats = hold.seatNumbers
  const form = useForm<CheckoutValues>({
    resolver: zodResolver(valuesSchema) as unknown as Resolver<CheckoutValues>,
    defaultValues: { passengers: seats.map(() => ({ name: '', age: 25 })) },
  })
  const { fields } = useFieldArray({ control: form.control, name: 'passengers' })

  const confirmPayment = useMutation({
    mutationFn: (values: CheckoutValues) => client.confirm(hold.id, values.passengers, paymentKey(hold.id)),
    onError: (error) => {
      // This key belongs to an earlier try with other details; the next press
      // starts a fresh one. The server never sells the same hold twice.
      if (getApiCode(error) === 'IDEMPOTENCY_KEY_REUSED') forgetPaymentKey(hold.id)
      void queryClient.invalidateQueries({ queryKey: ['hold', hold.id] })
    },
  })
  const releaseHold = useMutation({
    mutationFn: () => client.releaseHold(hold.id),
    onSuccess: () => {
      clearSelection()
      navigate(trip ? `/bus/${trip.busId}?tripId=${trip.id}` : '/')
    },
  })

  // The poll takes over only while the confirm answer is still PENDING, and
  // stops itself once the payment settles.
  const confirmed = confirmPayment.data
  const poll = useQuery({
    queryKey: ['attempt', confirmed?.attempt.id],
    queryFn: () => client.getAttempt(confirmed!.attempt.id),
    enabled: confirmed?.attempt.status === 'PENDING',
    refetchInterval: (query) =>
      (query.state.data?.attempt.status ?? 'PENDING') === 'PENDING' ? 2_000 : false,
  })
  const result = confirmed?.attempt.status === 'PENDING' ? (poll.data ?? confirmed) : confirmed
  const status = result?.attempt.status
  const booking = result?.booking

  useEffect(() => {
    // A finished payment never resumes, so the next try needs its own key.
    if (status && status !== 'PENDING') forgetPaymentKey(hold.id)
  }, [status, hold.id])
  useEffect(() => {
    if (!booking) return
    clearSelection()
    queryClient.setQueryData(['booking', booking.id], booking)
    void queryClient.invalidateQueries({ queryKey: ['bookings'] })
  }, [booking, clearSelection, queryClient])

  if (booking) return <Navigate to={`/booking-confirmation/${booking.id}`} replace />

  const paying = confirmPayment.isPending || status === 'PENDING'
  // A payment already in flight decides the outcome, not the clock.
  if (status === 'RECONCILIATION_REQUIRED' || (remainingMs === 0 && !paying)) return <HoldEnded trip={trip} />

  const total = formatRupees(hold.farePerSeat * seats.length)
  const heldSeats = seats.join(', ')

  return (
    <main id="main-content" className="page-shell checkout-page">
      <header className="checkout-header">
        <div>
          <p className="eyebrow">{hold.trip.route}</p>
          <h1>Traveller details</h1>
          <p className="muted">
            {hold.trip.busName} · {hold.trip.operator} · {formatDate(hold.trip.travelDate)} · departs{' '}
            {hold.trip.departureTime} IST
          </p>
        </div>
        <div
          className={`hold-countdown ${remainingMs <= 60_000 ? 'urgent' : ''}`}
          role="timer"
          aria-label="Time remaining on your seat hold"
        >
          <small>Seats held for</small>
          <strong>{formatClock(remainingMs)}</strong>
        </div>
      </header>
      {/* Announced once. The ticking timer itself stays silent. */}
      <p className="sr-only" role="status">
        {remainingMs <= 60_000 ? 'Less than one minute left on your seat hold.' : ''}
      </p>

      <div className="checkout-grid">
        <form onSubmit={form.handleSubmit((values) => confirmPayment.mutate(values))} noValidate>
          <h2>Who is travelling?</h2>
          <p className="muted">
            Seat{seats.length > 1 ? 's' : ''} <strong>{heldSeats}</strong> held for you — one traveller per
            seat.
          </p>
          {fields.map((field, index) => {
            const errors = form.formState.errors.passengers?.[index]
            return (
              <fieldset className="passenger-row" key={field.id} disabled={paying}>
                <legend>Traveller for seat {seats[index]}</legend>
                <label className="field">
                  <span>Full name</span>
                  <input
                    {...form.register(`passengers.${index}.name`)}
                    autoComplete={index === 0 ? 'name' : 'off'}
                    aria-invalid={!!errors?.name}
                  />
                  {errors?.name && (
                    <small className="form-error" role="alert">
                      {errors.name.message}
                    </small>
                  )}
                </label>
                <label className="field">
                  <span>Age</span>
                  <input
                    {...form.register(`passengers.${index}.age`)}
                    type="number"
                    min={1}
                    max={120}
                    inputMode="numeric"
                    aria-invalid={!!errors?.age}
                  />
                  {errors?.age && (
                    <small className="form-error" role="alert">
                      {errors.age.message}
                    </small>
                  )}
                </label>
              </fieldset>
            )
          })}

          {status === 'FAILED' && (
            <div className="inline-alert" role="alert">
              <strong>The simulated payment was declined.</strong>
              <p>{result?.attempt.message}</p>
              <p className="muted">Your seats are still held — try the payment again.</p>
            </div>
          )}
          {(confirmPayment.isError || releaseHold.isError) && (
            <div className="inline-alert" role="alert">
              <strong>
                {confirmPayment.isError
                  ? 'Confirmation did not go through.'
                  : 'Your seats were not released.'}
              </strong>
              <p>
                {getApiMessage(confirmPayment.error ?? releaseHold.error) ?? 'Please try again in a moment.'}
              </p>
            </div>
          )}

          <div className="checkout-actions">
            <button className="primary wide" disabled={paying}>
              {status === 'PENDING'
                ? 'Processing payment…'
                : paying
                  ? 'Confirming…'
                  : 'Confirm simulated payment →'}
            </button>
            <button
              type="button"
              className="ghost"
              onClick={() => releaseHold.mutate()}
              disabled={releaseHold.isPending || paying}
            >
              Release seats
            </button>
          </div>
          <p className="muted micro">
            This is a portfolio demo: payment is simulated and nothing is charged. If confirmation is
            interrupted, the same payment key safely resumes the same tickets.
          </p>
        </form>

        <aside className="trip-summary" aria-label="Payment summary">
          <h2>Payment summary</h2>
          <dl>
            <div>
              <dt>Seats ({seats.length})</dt>
              <dd>
                {heldSeats} · {formatRupees(hold.farePerSeat)} each
              </dd>
            </div>
            <div>
              <dt>Fare</dt>
              <dd>{total}</dd>
            </div>
            <div>
              <dt>Processing</dt>
              <dd>₹0 (simulated)</dd>
            </div>
            <div className="total-row">
              <dt>Total</dt>
              <dd>{total}</dd>
            </div>
          </dl>
          {trip?.policy && (
            <div className="policy-summary">
              <h3>Cancellation policy · {trip.policy.operatorName}</h3>
              <ul>
                {policyWindows(trip.policy).map((line) => (
                  <li key={line}>{line}</li>
                ))}
                <li className="muted">{closingWindow(trip.policy)}</li>
              </ul>
              <p className="muted micro">
                These are the terms this booking is sold under; refunds are quoted per ticket before you
                cancel.
              </p>
            </div>
          )}
        </aside>
      </div>
    </main>
  )
}
