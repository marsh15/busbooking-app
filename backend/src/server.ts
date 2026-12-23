import { app, setStarting } from './app.js'
import { connectDatabase, disconnectDatabase } from './data/prisma.js'
import { seedDemoData } from './data/seed.js'
import { applyMigrations } from './data/migrate.js'
import { scheduleDemoCleanup } from './data/demo-cleanup.js'
import { startDailyRefresh } from './data/maintenance.js'
import { validateEnvironment } from './config/env.js'
import { logger } from './config/logger.js'

const SHUTDOWN_GRACE_MS = 10_000

function fail(error: unknown) {
  logger.error('server_start_failed', { error: error instanceof Error ? error.message : String(error) })
  // Exit even if disconnecting hangs on a broken pool, so the host restarts
  // the process instead of leaving it answering 503 STARTING indefinitely.
  setTimeout(() => process.exit(1), 5_000).unref()
  void disconnectDatabase().finally(() => process.exit(1))
}

async function start() {
  const environment = validateEnvironment()
  // Bind first so the host sees the port open, but answer 503 STARTING until
  // migrations and the idempotent rolling seed complete. A boot failure still
  // exits the process; the API never serves traffic against a stale schema.
  setStarting(true)
  // Express passes listen errors (such as a port already in use) to this callback.
  const server = app.listen(environment.PORT, '0.0.0.0', (error?: Error) => {
    if (error) return fail(error)
    logger.info('server_listening', { port: environment.PORT })
  })
  const shutdown = () => {
    // A stuck request must not hold the process open past the host's patience.
    setTimeout(() => process.exit(0), SHUTDOWN_GRACE_MS).unref()
    server.close(() => void disconnectDatabase().finally(() => process.exit(0)))
  }
  process.once('SIGINT', shutdown)
  process.once('SIGTERM', shutdown)

  const bootStarted = Date.now()
  await connectDatabase()
  logger.info('database_connected', { durationMs: Date.now() - bootStarted })
  if (environment.RUN_MIGRATIONS_ON_START) {
    await applyMigrations()
    logger.info('migrations_applied', { durationMs: Date.now() - bootStarted })
  }
  const seedStarted = Date.now()
  await seedDemoData()
  logger.info('demo_data_ready', { durationMs: Date.now() - seedStarted })
  setStarting(false)
  logger.info('server_started', { port: environment.PORT, bootMs: Date.now() - bootStarted })

  scheduleDemoCleanup()
  startDailyRefresh(async () => {
    await seedDemoData()
    scheduleDemoCleanup()
  })
}

start().catch(fail)
