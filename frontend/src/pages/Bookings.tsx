import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useParams } from 'react-router-dom'
import { client } from '../lib/api'
import { getApiMessage } from '../lib/errors'
import { formatDate, formatRupees } from '../lib/format'
import { useTitle } from '../lib/navigation'
import type { BookingGroup, Ticket } from '../types'

export function ConfirmationPage() {
  useTitle('Booking confirmation')
  const { bookingGroupId = '' } = useParams()
  const booking = useQuery({
    queryKey: ['booking', bookingGroupId],
    queryFn: () => client.booking(bookingGroupId),
  })
  if (booking.isLoading)
    return (
      <main id="main-content" className="page-shell">
        <div className="skeleton detail-skeleton" />
      </main>
    )
  if (booking.isError || !booking.data)
    return (
      <main id="main-content" className="page-shell">
        <div className="empty-state">
          <h1>We couldn't find that confirmation.</h1>
          <Link className="primary inline" to="/my-bookings">
            View my bookings
          </Link>
        </div>
      </main>
    )
  return (
    <main id="main-content" className="page-shell confirmation">
      {booking.data.status === 'CANCELLED' ? (
        <section className="confirmation-hero">
          <p className="eyebrow">Booking cancelled</p>
          <h1>These tickets are cancelled.</h1>
          <p>
            Reference <strong>{booking.data.pnr}</strong> · The refunds below are simulated.
          </p>
        </section>
      ) : (
        <section className="confirmation-hero">
          <p className="success-icon">✓</p>
          <p className="eyebrow">Booking confirmed</p>
          <h1>Your seats are reserved.</h1>
          <p>
            Reference <strong>{booking.data.pnr}</strong> · Your payment was simulated successfully.
          </p>
        </section>
      )}
      <BookingGroupCard group={booking.data} showCancel={false} />
      <div className="confirmation-actions">
        <Link className="primary inline" to="/my-bookings">
          Manage my booking
        </Link>
        <Link className="outline-button" to="/">
          Find another bus
        </Link>
      </div>
    </main>
  )
}

export function MyBookingsPage() {
  useTitle('My bookings')
  const [page, setPage] = useState(1)
  const bookings = useQuery({ queryKey: ['bookings', page], queryFn: () => client.bookings(page) })
  const pageCount = Math.ceil(
    (bookings.data?.pagination.total ?? 0) / (bookings.data?.pagination.pageSize ?? 20),
  )
  return (
    <main id="main-content" className="page-shell">
      <header className="booking-header">
        <p className="eyebrow">Your travel desk</p>
        <h1>My bookings</h1>
        <p>Every checkout stays together. You can cancel one ticket without changing the rest.</p>
      </header>
      {bookings.isLoading && (
        <>
          <div className="skeleton card-skeleton" />
          <div className="skeleton card-skeleton" />
        </>
      )}
      {bookings.isError && (
        <div className="empty-state">
          <h2>We couldn't load your bookings.</h2>
          <button className="primary" onClick={() => bookings.refetch()}>
            Try again
          </button>
        </div>
      )}
      {bookings.data?.data.length === 0 && (
        <div className="empty-state">
          <h2>No trips booked yet.</h2>
          <p>Start with a route that feels like a good idea.</p>
          <Link className="primary inline" to="/">
            Find buses
          </Link>
        </div>
      )}
      {bookings.data?.data.map((group) => (
        <BookingGroupCard key={group.id} group={group} showCancel />
      ))}
      {pageCount > 1 && (
        <nav className="pagination" aria-label="Booking history pages">
          <button
            className="outline-button"
            disabled={page === 1}
            onClick={() => setPage((value) => value - 1)}
          >
            Previous
          </button>
          <span>
            Page {page} of {pageCount}
          </span>
          <button
            className="outline-button"
            disabled={page === pageCount}
            onClick={() => setPage((value) => value + 1)}
          >
            Next
          </button>
        </nav>
      )}
    </main>
  )
}

function BookingGroupCard({ group, showCancel }: { group: BookingGroup; showCancel: boolean }) {
  const [cancelling, setCancelling] = useState<Ticket | null>(null)
  const [cancelledSeat, setCancelledSeat] = useState<string | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  return (
    <article className="booking-group">
      <header>
        <div>
          <span className={`status ${group.status.toLowerCase()}`}>{group.status.replaceAll('_', ' ')}</span>
          <h2 ref={heading} tabIndex={-1}>
            {group.pnr}
          </h2>
          <p>
            Booked{' '}
            {new Date(group.createdAt).toLocaleDateString('en-IN', {
              timeZone: 'Asia/Kolkata',
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            })}
          </p>
        </div>
        <strong>{formatRupees(group.tickets.reduce((total, ticket) => total + ticket.totalFare, 0))}</strong>
      </header>
      <div className="tickets">
        {group.tickets.map((ticket) => (
          <div className="ticket" key={ticket.id}>
            <div className="ticket-route">
              <b>
                {ticket.trip.route.source.name} → {ticket.trip.route.destination.name}
              </b>
              <span>
                {formatDate(ticket.trip.travelDate)} · {ticket.trip.departureTime} · Seat {ticket.seatNumber}
              </span>
            </div>
            <div>
              <b>{ticket.passengerName}</b>
              <span>
                {ticket.status === 'CANCELLED'
                  ? `Cancelled · Mock refund ${formatRupees(ticket.refundAmount ?? 0)}`
                  : 'Active ticket'}
              </span>
            </div>
            {showCancel && ticket.status === 'ACTIVE' && (
              <button
                type="button"
                className="danger-button"
                aria-label={`Cancel ticket for seat ${ticket.seatNumber}`}
                onClick={() => setCancelling(ticket)}
              >
                Cancel ticket
              </button>
            )}
          </div>
        ))}
      </div>
      <p className="sr-only" role="status">
        {cancelledSeat && `The ticket for seat ${cancelledSeat} is cancelled.`}
      </p>
      {cancelling && (
        <CancelTicketDialog
          ticket={cancelling}
          onClose={(cancelled) => {
            setCancelling(null)
            if (!cancelled) return
            // The button that opened the dialog is about to disappear.
            setCancelledSeat(cancelling.seatNumber)
            heading.current?.focus()
          }}
        />
      )}
    </article>
  )
}

/**
 * Mounted once per ticket, so a quote or an error never carries over to the
 * next one. The native modal dialog traps focus, closes on Escape and returns
 * focus to the button that opened it.
 */
function CancelTicketDialog({ ticket, onClose }: { ticket: Ticket; onClose: (cancelled: boolean) => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const queryClient = useQueryClient()
  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog?.open) dialog?.showModal()
  }, [])
  const close = () => dialogRef.current?.close()
  const cancelled = useRef(false)

  // The quote comes from the server — the same calculation the cancellation
  // commit re-runs, so the numbers cannot drift from the operator policy.
  const quoteQuery = useQuery({
    queryKey: ['cancellation-quote', ticket.id],
    queryFn: () => client.cancellationQuote(ticket.id),
    gcTime: 0,
  })
  const quote = quoteQuery.data
  const cancellation = useMutation({
    mutationFn: () => client.cancel(ticket.id),
    onSuccess: (updated) => {
      queryClient.setQueryData(['booking', updated.id], updated)
      cancelled.current = true
      close()
    },
    // On failure too: a refusal means this list is out of date.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['bookings'] }),
  })

  return (
    <dialog
      ref={dialogRef}
      className="modal"
      aria-labelledby="cancel-title"
      aria-describedby="cancel-description"
      onClose={() => onClose(cancelled.current)}
      onClick={(event) => {
        // The dialog's own box is fully covered by its content, so a click that
        // lands on the element itself was on the backdrop.
        if (event.target === event.currentTarget) close()
      }}
    >
      <div className="modal-body">
        <p className="eyebrow">Cancel ticket</p>
        <h2 id="cancel-title">Cancel seat {ticket.seatNumber}?</h2>
        <div id="cancel-description" aria-live="polite">
          {quoteQuery.isPending && <p>Checking this operator's cancellation policy…</p>}
          {quote?.eligible && (
            <>
              <p>
                Simulated refund of <strong>{formatRupees(quote.refundAmount)}</strong> (
                {100 - quote.refundPercent}% fee) under the {quote.windowLabel} window.
              </p>
              <p className="muted">
                {quote.policy.operatorName} policy v{quote.policy.version}: the refund is recalculated when
                you confirm, in case the departure window changes while you decide.
              </p>
            </>
          )}
          {quote && !quote.eligible && (
            <p className="form-error">{quote.reason ?? 'This ticket can no longer be cancelled.'}</p>
          )}
          {quoteQuery.isError && (
            <p className="form-error">Could not load the cancellation quote. Close and try again.</p>
          )}
        </div>
        {cancellation.isError && (
          <p className="form-error" role="alert">
            {getApiMessage(cancellation.error) ?? 'We could not cancel this ticket. Please try again.'}
          </p>
        )}
        <div className="modal-actions">
          <button type="button" className="outline-button" onClick={close}>
            Keep ticket
          </button>
          <button
            type="button"
            className="danger-button"
            disabled={cancellation.isPending || !quote?.eligible}
            onClick={() => cancellation.mutate()}
          >
            {cancellation.isPending ? 'Cancelling…' : 'Confirm cancellation'}
          </button>
        </div>
      </div>
    </dialog>
  )
}
