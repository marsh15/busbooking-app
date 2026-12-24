# VoyageBus engineering guide

For whoever owns this code next, and for explaining it in an interview. It describes the code as of 23 December 2026. Functions are named instead of line numbers, because line numbers go stale.

## The idea in 30 seconds

> VoyageBus is a bus-booking demo built with React, Express, Prisma and MySQL. The interesting part is what happens when people collide: two travellers want one seat, a payment answer gets lost, or a hold expires mid-payment. Seats are held for ten minutes with one conditional database write, and a payment can be retried safely because each try carries an idempotency key. The integration tests race real requests against a real MySQL database. Payments are simulated.

## The idea in two minutes

Add these four points:

1. **Holding.** `POST /api/holds` runs one `UPDATE … WHERE seat is available or its hold has lapsed`. If it changes fewer rows than the traveller asked for, everything rolls back. There is no lock service and no cleanup timer: an expired hold is treated as free the moment its time passes.
2. **Paying.** The server saves a `PaymentAttempt` before it calls the provider. If the answer is lost, the same key or the status poll finds that attempt and finishes it. A unique `BookingGroup.holdId` makes a second booking for one hold impossible.
3. **Cancelling.** Each booking stores a copy of the refund rules it was sold under. The quote and the cancellation run the same function, and the cancellation runs it again at commit.
4. **AI search.** A model may turn text into filters. It never decides what is available, and an offline parser takes over when it fails.

End with the limits: no real money, one API instance, rate limits held in memory, and sessions that cannot be revoked before they expire.

## How it starts

`backend/src/server.ts`, `start()`:

1. `validateEnvironment()` stops the process when settings are missing or a production secret is short.
2. The port opens immediately, and everything except `/api/health` answers `503 STARTING`.
3. It connects, runs migrations (on Render they run in the build instead), and seeds seven days of trips.
4. It starts serving. If any step fails, the process exits instead of serving an outdated schema.

In the browser, `ReadyGate` polls `/api/ready` and shows a "starting the demo" screen, because the free host sleeps.

## The main journey, end to end

| Step | Browser | Server | Database |
|---|---|---|---|
| Search | `Search.tsx`; the URL holds the filters | `searchTrips` in `services/search.ts` | reads `Trip`, counts free seats |
| Pick seats | `BusDetails.tsx`; `store.ts` holds the picks | `getTrip` in `services/buses.ts` | reads `Seat`; refreshed every 15 seconds |
| Hold | `AcquireHold` in `Checkout.tsx` | `createHold` in `services/holds.ts` | `Seat` → `HELD`, new `SeatHold` |
| Pay | `TravellerForm` in `Checkout.tsx` | `confirmCheckout` in `services/checkout.ts` | new `PaymentAttempt` |
| Issue tickets | poll while pending | `issueTickets` | `Seat` → `BOOKED`, new `BookingGroup` and `Booking` rows |
| Cancel | `CancelTicketDialog` in `Bookings.tsx` | `cancelTicket` in `services/bookings.ts` | `Booking` → `CANCELLED`, `Seat` → `AVAILABLE` |

Every request passes, in order: security headers, CORS, JSON parsing, cookies, logging, the general rate limit, the CSRF check, the startup gate, then its router (`backend/src/app.ts`). Routers check input with Zod and call a service. Services own the rules. `data/dto.ts` decides what leaves the server.

## The five functions to know by heart

1. **`createHold`** — why one conditional write is enough, and why the count check matters.
2. **`confirmCheckout`** with `openAttempt` — what is checked before money is requested, and how a repeated key is recognised.
3. **`issueTickets`** — how a booking happens exactly once.
4. **`inTransaction`** (`data/transaction.ts`) — which database errors mean "you lost a race, try again", and why its callback may only use `tx`.
5. **`quoteRefund`** (`services/policies.ts`) — the refund windows, with decimal money.

## Decisions and what they cost

| Decision | Why | Alternative | Cost |
|---|---|---|---|
| Conditional writes at `READ COMMITTED` | TiDB has no `SERIALIZABLE`; one statement decides the winner | `SELECT … FOR UPDATE`, or serializable isolation | You must check the affected row count every time |
| Expiry worked out from the clock | Correct even when no job runs | A cleanup job or a queue | `HELD` rows can remain after they lapse, so every reader must check the time |
| Attempt saved before the provider call | A crash leaves a record to resume | Keep it in memory | One extra write, and a `PENDING` state to handle |
| Policy copied into each booking | Later edits cannot change a sale | Read the live policy | Some repeated JSON |
| Group status calculated from tickets | Two cancellations at once cannot leave it wrong | Store and update it | Tickets are always loaded with the group |
| JWT in an HttpOnly cookie | Page scripts cannot read it; no session table | Server-side sessions | Logging out does not revoke a stolen token |
| React Query as the only session record | One place to clear when a session ends | A second store | Sign-out must clear private queries (`endSession`) |

## When things go wrong

| Failure | What happens |
|---|---|
| Two people take one seat | One gets `201`, the other `409 SEAT_UNAVAILABLE`, with nothing half-held |
| The confirm button is pressed twice | Same key, same booking reference |
| The payment answer is lost | The attempt stays `PENDING`; the poll or a retry settles it |
| Payment succeeds after the hold ends | No ticket; the attempt becomes `RECONCILIATION_REQUIRED` |
| Payment is declined | The seats stay held, and the next try uses a new key |
| One traveller sends two holds at once | Both raise `User.holdVersion`, so they conflict and run in turn; the last one replaces the others |
| Database deadlock or write conflict | Up to three tries, then `503 BUSY` |
| The session expires | Any `401` signs the tab out and clears private data |
| OpenAI is slow or down | The offline parser answers, with a warning |

## Changing it safely

- **A new city or nickname:** `backend/src/services/cities.ts`. Add a route in `data/seed.ts`.
- **A new phrase for the parser:** add the sentence to `data/ai-eval-corpus.json` first, watch it fail, then edit `ai-parser.ts`.
- **A new filter:** `tripSearchSchema`, then `searchTrips`, then `Search.tsx` (including `filterLabels`).
- **A schema change:** add columns first, and remove old ones a release later. `BookingGroup.status` is at that second stage: nothing reads it, and it can be dropped after the current version has been deployed.
- **A multi-step write:** always use `inTransaction`, and check `count` after each conditional update.
- **A new page:** wrap it in `main#main-content.page-shell` and call `useTitle`.
- **A new React Query key with private data:** nothing to do. `endSession` clears every key except those listed in `publicQueries`.

## Known limits

- Rate limits live in memory, so a second API instance would count separately.
- Search loads every seat of each trip on the page to count the free ones. That is fine for 24 seats and six trips.
- No constraint stops two active bookings for one seat. The conditional write does, so new code must not write to `Seat` or `Booking` directly.
- The offline parser understands today, tonight, tomorrow and the day after. For other dates it asks the traveller to check.
- Two confirmations of one hold with *different* keys at the same instant can both reach the provider. Only one booking results and the money is simulated, but a real provider would need one open attempt per hold.
- The age field starts at 25, to keep the demo quick. A real product should leave it empty.

## Who did what

`AI_BUILD_LOG.md` records which parts AI assistance produced and which mistakes were found. Say so plainly if asked. What you can claim is what you can explain and change yourself, which is what the exercises below are for.

## Thirty questions to practise

**Basics**
1. What does each folder in `backend/src` do?
2. Why does the API validate input that the form already checked?
3. Why is money stored as `DECIMAL`?
4. What is the difference between `/api/health` and `/api/ready`?
5. Why do dates need `Asia/Kolkata` handling on a UTC server?
6. What belongs in the URL, in React Query, and in Zustand?
7. Why does every list query end by sorting on `id`?
8. What does a DTO protect you from?
9. Why does `/api` go through a Vercel rewrite?
10. What does the seed do on its second run?

**Core**

11. Walk through two simultaneous holds on seat 1A.
12. What happens if a hold wins two of three seats?
13. Why is there no job that expires holds?
14. What is an idempotency key, and who creates it here?
15. Same key, different passengers: what happens, and why?
16. Why save the attempt before calling the provider?
17. Where exactly is a second booking for one hold prevented?
18. Why does the refund get calculated twice?
19. How does double-submit CSRF work? What does it not stop?
20. Why is the policy copied into the booking?

**Hard**

21. Why `READ COMMITTED`? What would break under `REPEATABLE READ`?
22. Why is retrying a transaction safe here, and when would it not be?
23. Why is `P2002` treated as a lost race inside `inTransaction`, but as a duplicate email in registration?
24. A payment succeeds one second after the hold expires. Trace it.
25. Why are there two rate-limit keys, and what can still be forged?
26. How would you revoke a stolen session?
27. What breaks with two API instances?
28. How would you make search work for 100,000 trips?
29. How would you replace the mock provider with a real one that sends webhooks?
30. The tests were green while checkout had no styles. How would you catch that next time?

## Ten exercises

1. Add an amenity filter from schema to interface.
2. Teach the offline parser weekday names, corpus first.
3. Make holds last eight minutes, and find every place that says ten.
4. Drop `BookingGroup.status` with a migration.
5. Count free seats in SQL instead of loading them.
6. Add a "log out everywhere" button using a token version on `User`.
7. Allow only one open payment attempt per hold, and write the race test for two different keys.
8. Add a `CHECK` that a `HELD` seat has a hold and an expiry.
9. Add an automatic accessibility check to the browser suite.
10. Break `createHold` by removing the count check, and see which tests fail.

## Five improvements worth making your own

1. **Boarding points** with their own times. The product documents list them as follow-up work.
2. **Seat suggestions** that keep a group together.
3. **A waiting list** that offers a seat when someone cancels.
4. **An operator view** that edits policies, using the version rules already in place.
5. **A public failure demo** where a visitor triggers a race or a lost payment and watches it resolve.
