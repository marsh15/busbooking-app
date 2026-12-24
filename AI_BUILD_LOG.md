# AI build log

This log records the AI assistance actually used for the holds, checkout, and cancellation-policy release. Every entry links to evidence in the repository. Nothing here is a reconstruction of what a hypothetical assistant might have done; each correction below was observed and fixed during this work.

## How the work proceeded

- **Mapping before editing.** Two read-only exploration agents produced complete backend and frontend reports (schema, transaction code, routes, seed logic, checkout flow, styles) before any file changed. No code was written from assumptions.
- **Baseline first.** The ~5,000 lines of uncommitted prior work were verified with the full MySQL integration suite, frontend unit tests, lint, build, and Playwright, then committed untouched as `9fe77f9`. Every later feature sits on that verified base.
- **Commit sequence:** `9438322` startup gating and deployment config, `273f589` holds + idempotent checkout, `2d31247` a type fix, `f433888` the hold-based frontend, `f470c09` operator policies.

## Review decisions the assistant made, and why

- **Dropped `SERIALIZABLE` isolation.** TiDB does not support it ([docs](https://docs.pingcap.com/tidbcloud/sql-statement-set-transaction/)). Seat claims, confirmation, and cancellation now use ordered conditional writes inside transactions at the default isolation or explicit `READ COMMITTED`, which both MySQL and TiDB support. The existing race tests and the new ones were re-run on MySQL after the switch.
- **Stored the checkout payload server-side.** An early design kept passenger details only in the client and rebuilt them on retry. That cannot survive a process restart after a lost payment response, so `PaymentAttempt.requestPayload` was added (`prisma/migrations/20260924131000_payment_attempt_payload/migration.sql`) and the attempt-status endpoint resolves stale `PENDING` attempts from it.
- **Exactly-once via constraints, not flags.** Duplicate confirmations are decided by the unique `(userId, idempotencyKey)` on attempts and the unique `BookingGroup.holdId`, plus a conditional claim of the attempt row, rather than application-level locks.
- **Policy snapshots over live reads.** Each booking group stores the operator policy it was sold under (`policySnapshot`), because a live read would let an operator reprice sold tickets. The integration test "keeps a booking on its checkout-time policy even after the operator re-versions" proves it.

## Real AI mistakes, caught by tests and corrected

- **A state write that rolled back with its own error.** The first late-success implementation marked the payment attempt `RECONCILIATION_REQUIRED` inside the same transaction that then threw `409 HOLD_EXPIRED`; the rollback erased the marking, leaving the attempt `PENDING`. The test "issues no ticket and flags reconciliation when simulated success arrives after expiry" failed with `expected 'PENDING' to be 'RECONCILIATION_REQUIRED'`, which localized the bug immediately. The marking moved outside the transaction (`backend/src/services/checkout.ts`).
- **A stale snapshot produced the wrong group status.** Concurrent cancellation of two tickets in one booking ended `PARTIALLY_CANCELLED` instead of `CANCELLED`: under `REPEATABLE READ`, the second transaction's counts read a snapshot taken before it acquired the group lock. The test "cancels two different tickets concurrently" caught it. Fix: `SELECT ... FOR UPDATE` on the group row plus `READ COMMITTED` for that transaction (`backend/src/services/bookings.ts`).
- **A hold that silently never got created.** The checkout page acquired the hold from a mount effect whose cleanup canceled the pending call when React Query re-rendered the component during mount notifications. The frontend test rendered an empty page and `client.hold` was never called; the acquisition now runs as an uncancellable microtask (`frontend/src/pages/Checkout.tsx`).
- **Smaller catches:** the supertest `TestAgent` export no longer exists in v7 (typecheck), and a mock without a `policy` field crashed the checkout render (unit test). Both were fixed in the same session that introduced them.

## Later audit: mistakes that had reached production

A full audit in December 2026 found defects the earlier passes and their green CI had missed. The application bugs now have regression tests.

- **Deep links returned 404 on Vercel.** `vercel.json` had no fallback to `index.html`, so refreshing checkout lost the page. The e2e suite ran on the dev server, which answers every path; it now runs on the production build behind `vercel.json`'s own rules.
- **The search assistant rejected first-time visitors.** That one client call never fetched a CSRF token. The HTTP client now adds it to every mutation.
- **"₹1,200" was read as ₹1.** The page's own example used a comma the parser did not handle.
- **OpenAI answers were never read.** The code used `output_text`, which exists only in OpenAI's SDKs, so every call fell back.
- **Search and My bookings returned a 500 when the database stalled for two seconds.** Both wrapped two independent reads in a transaction, and Prisma stops waiting to start one after 2s by default. They are now plain reads, and real transactions get longer limits (`backend/src/data/prisma.ts`).
- **Backups reported success while incomplete.** `mysqldump` failed inside a pipe without `pipefail`.
- **A test that could not fail.** "Closes cancellation near departure" built a trip without seats and skipped its own assertions.
- **The stored group status was removed.** The lock and the retry loop described above both existed only to keep it in step with the tickets.

## Second audit: what a browser showed that the tests did not

A follow-up audit on 23 December 2026 opened every screen and compared it with the product documents. All checks had been green beforehand.

- **The checkout page had lost its styles.** It used a `page` class that no stylesheet defines, so the payment form touched the window edge and the summary was unstyled text. Every checkout test queried by role and passed.
- **Every seeded trip contradicted itself.** Arrival times and durations were written separately, so a 07:30–13:15 trip claimed to take 5h 55m. The arrival is now calculated. Overnight arrivals are marked "+1".
- **Active filters could look inactive.** A ₹1,000 cap from the search assistant was applied while the menu read "Any price".
- **Ordinary phrases were misread.** "Under 2k" became ₹2, "do not want AC" became AC, and "next Friday" silently became today. The first two now parse; a date that cannot be read now produces a warning. The eval corpus grew from 12 cases to 24.
- **"Bangalore" was an unknown route** in the manual search, although the assistant knew it. Both now share one list (`backend/src/services/cities.ts`).
- **An expired session left the last traveller's tickets in memory** for the next person to sign in on that tab.
- **The integration suite deleted every local account** in the developer's database. It now removes only its own.
- **The content security policy test could not see violations.** It searched console text that Chromium words differently. It now listens for the browser's own event, and Zod's `eval` probe is switched off.
- **Oversized bodies and undecodable URLs returned 500** instead of 413 and 400.

A separate reviewer then rejected the first version of this work. It measured text contrast below WCAG AA on every page, showed that logging out could still reach the login page when the Home chunk was slow, found that "Clear filters" did nothing when only the date was at fault, and noticed that a seat taken by someone else vanished from the selection without a word. All were fixed. While checking those fixes, one new test turned out to pass without its fix; it asserted before the late response arrived, and was corrected.

A second reviewer covered the backend. It caught two mistakes in the new parser ("under 1000 day after tomorrow" lost its price cap, and "max 2 seats" became a ₹2 cap) and an older race: two simultaneous hold requests from one traveller both stayed active. The first fix locked the traveller's row with `SELECT ... FOR UPDATE`, the statement TiDB Cloud Starter had already rejected in this project. Every local test and CI passed, because both use MySQL. `createHold` now raises a counter on the traveller's row (`User.holdVersion`) instead, so simultaneous requests conflict on a write. Running the suite on a local TiDB 8.5.3 then exposed an older fault: two identical payment confirmations could return a 500, because TiDB reported a write conflict where MySQL reports a duplicate key.

**That reviewer also damaged local data.** Told to use a disposable database, it set `DATABASE_URL` in one shell call and assumed later calls kept it. They fell back to `backend/.env` and cleared the accounts in the developer's local MySQL, which held no bookings. The state before the damage was rebuilt from MySQL's binary logs. The lesson: set the variable in the same command that runs the tool, every time.

## Boundaries verified instead of assumed

- `prisma migrate dev` refuses to run non-interactively in this environment. The release therefore uses `prisma migrate diff --from-config-datasource --to-schema ... --script` plus `migrate deploy`, which is also how the checked-in migrations were produced and applied. Migration SQL was reviewed by hand before applying (enum widening, JSON columns, `UPDATE ... JOIN` backfill, and foreign keys were checked against TiDB behavior).
- The mock payment provider keeps no in-memory state: outcomes are deterministic functions of `(scenario, providerRef)`, which is what makes lost-response recovery and restart resolution testable rather than hopeful. Scenario injection other than success is rejected in production (`backend/src/routes/checkout.ts`).
- Raw search text never enters telemetry; the fallback event logs only the error name and query length (`backend/src/services/ai-parser.ts`).

## What the tests prove at this release

`npm run test:integration --prefix backend` (real MySQL) covers hold races with exactly one winner, all-or-nothing multi-seat rollback, expired holds taken over without a cleanup job, departed-trip rejection, replay and concurrent use of one idempotency key producing one PNR, declined payments leaving the hold for a new-key retry, lost responses recovered to the same PNR across a database reconnect, late success reconciled with no ticket, cancellation window boundaries, rounding and ordering (unit suite in `backend/src/services/policies.test.ts`), snapshot immutability, serialized concurrent cancellation, and unauthorized access. `npm run test:e2e --prefix frontend` walks public browse → private demo → hold → checkout → PNR → quote → partial cancellation on desktop and a 390px viewport. A pre-release run of the same integration suite against TiDB Cloud Starter is a release gate documented in the README.

## Not claimed

No scale, uptime, or reliability numbers are claimed beyond the tests above. The payment provider is simulated, the operators are fictional, and the hosting is free-tier.
