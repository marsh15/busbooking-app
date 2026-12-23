# VoyageBus operations

## Deployment

The demo runs on a $0 stack: Vercel serves the static React frontend, Render runs the Express API (`render.yaml`, service name `voyagebus-api`), and TiDB Cloud Starter is the database with its spending limit set to zero. `vercel.json` rewrites `/api/*` to the Render service so session cookies stay same-origin to the browser, and every other path to `index.html` so deep links and refreshes load the app; the rewrite destination must match the Render service URL exactly.

Required production values: `DATABASE_URL` (TiDB connection string with TLS), `FRONTEND_ORIGIN` (the Vercel origin), a 32+ character `JWT_SECRET`, and `PUBLIC_REGISTRATION=false` so the deployed demo only issues private demo sessions. `OPENAI_API_KEY` is optional; without it, natural-language search uses the deterministic parser.

Startup order is deliberate: validate environment, bind the port, connect, apply checked-in migrations when `RUN_MIGRATIONS_ON_START` is true (on Render it is false: free instances have no pre-deploy step, so the build runs `npm run db:deploy` instead, and wakes from sleep skip the slow Prisma CLI spawn), run the idempotent rolling seed, and only then serve traffic. Expired demo accounts are cleaned up in the background. While the process stays up it re-seeds once per IST day (`demo_data_refreshed`, or `demo_data_refresh_failed` and a retry within 30 minutes). Until boot completes, every endpoint except `/api/health` answers `503 STARTING`, so a slow boot is visible instead of a hung connection. A failed migration or seed logs `server_start_failed` and exits; the API never serves traffic against a stale schema. Boot logs `database_connected`, `migrations_applied`, `demo_data_ready` and `server_started` with durations. `/api/health` is process liveness, `/api/ready` verifies database connectivity and is the Render health check path.

The Render build must install devDependencies (`npm ci --include=dev`): `NODE_ENV=production` is present at build time, and `prisma`, `tsx` and `typescript` are needed to build and boot. Node is pinned to 22 (`NODE_VERSION`, `engines`).

If the API hangs or answers nothing: open the Render service logs and look for `server_start_failed` (its message names the cause) or a missing `server_started`; check the service is not suspended; confirm in the TiDB Cloud console that the cluster is active and within its free quota; confirm `DATABASE_URL` still carries `sslaccept=strict`.

## Free-tier limits, stated honestly

- Render's free web service sleeps after 15 minutes without traffic and takes roughly a minute to wake. The frontend polls `/api/ready` within a bounded window (kept under Vercel's 120-second proxied-request limit) and shows a "starting the demo" screen with a manual retry while the API wakes.
- TiDB Cloud Starter's free automatic backups retain one day. Do not assume longer retention without a separately verified workflow.
- Demo sessions are rate-limited per visitor IP (8 per 15 minutes; Vercel forwards the visitor address), with a 10x backstop per connecting address in case that header is forged. Expired demo accounts lose access when their session token expires.

## Monitoring

- JSON logs include timestamp, request ID, method, path, status, and duration. Domain events are logged with the propagated request ID: `hold_conflict`, `hold_expired_seen`, `hold_released`, `payment_attempt_created`, `payment_response_lost`, `payment_failed`, `booking_confirmed`, `confirmation_reconciled`, `ticket_cancelled`, `demo_session_created`, `demo_cleanup`, and `parser_fallback` (which records only the error name and query length, never the raw search text).
- `PaymentAttempt` rows left in `RECONCILIATION_REQUIRED` need a human decision; check for them with a query on that status. They carry the hold id, amount, and reason code.
- The scheduled production monitor checks `/api/ready`, retrying for about two minutes to cover a cold start, and fails visibly in Actions; each failed attempt logs its status and reason. It is scheduled every 15 minutes, but GitHub often delays or skips scheduled runs, so expect gaps of several hours. It needs the `PRODUCTION_API_URL` secret set to the current Render URL (no trailing slash). GitHub disables scheduled workflows after 60 days without repository activity; re-enable them under Actions when that happens.

## Backups and restore

TiDB Starter's automatic backups retain one day. The nightly `Database backup` workflow adds a 14-day copy. It fails unless the dump is complete, and encrypts the dump because artifacts of a public repository can be downloaded by any signed-in GitHub user. It needs a `BACKUP_PASSPHRASE` secret; store the same passphrase in a password manager, because a backup cannot be read without it. The dump is not a single point-in-time snapshot: TiDB rejects `--single-transaction`.

Decrypt one with:

```bash
openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 -pass env:BACKUP_PASSPHRASE \
  -in voyagebus.sql.gz.enc | gunzip > voyagebus.sql
```

Backups made before this change are incomplete and unencrypted; delete those artifacts.

Restore procedure: create a fresh TiDB Starter cluster (or local MySQL), import the dump, point `DATABASE_URL` at it, and let the boot sequence apply any pending migrations. Verify `/api/ready`, a demo login, search, and one booking before switching traffic. This procedure has been exercised against local MySQL; re-verify it against TiDB before depending on it.

## Rollback

Redeploy the previous Render and Vercel deployments. Migrations in this release are additive except for the dropped flat `Trip.cancellationCutoffMinutes`/`cancellationFeePercent` columns (replaced by versioned policies), so do not roll the database backward; preserve it and roll the application forward with a corrective migration if needed. Roll back immediately for integrity errors, doubled error rate, or readiness failures.
