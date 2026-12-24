import 'dotenv/config'
import { PrismaMariaDb } from '@prisma/adapter-mariadb'
import { PrismaClient } from '@prisma/client'

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required. VoyageBus does not use an in-memory fallback.')
}

const globalForPrisma = globalThis as unknown as { prisma?: PrismaClient }
const databaseUrl = new URL(process.env.DATABASE_URL)

// Keep the driver adapter aligned with the connection URL. Cloud databases can
// opt into TLS with `sslaccept=strict` or `ssl=true`; local CI MySQL stays plain.
const sslMode = databaseUrl.searchParams.get('sslaccept')
const useTls = sslMode === 'strict' || databaseUrl.searchParams.get('ssl') === 'true'
const adapter = new PrismaMariaDb(
  {
    host: databaseUrl.hostname,
    port: Number(databaseUrl.port || 3306),
    user: decodeURIComponent(databaseUrl.username),
    password: decodeURIComponent(databaseUrl.password),
    database: decodeURIComponent(databaseUrl.pathname.slice(1)),
    ssl: useTls,
    // MySQL 8 sends its public key to protect the first password login after a
    // restart. Accept it only from this machine, where nobody can swap the key.
    allowPublicKeyRetrieval: !useTls && ['localhost', '127.0.0.1'].includes(databaseUrl.hostname),
    // The driver gives up on a new connection after 1s by default, which a
    // cross-region TLS handshake to a waking cloud database can exceed.
    connectTimeout: 10_000,
    acquireTimeout: 20_000,
  },
  // Send each query in one round trip. The default prepares every statement
  // before running it, which doubles the wait when the database is far away.
  // The driver escapes the values, so inputs are still never run as SQL.
  { useTextProtocol: true },
)

export const prisma =
  globalForPrisma.prisma ??
  new PrismaClient({
    adapter,
    // Prisma allows 2s to start a transaction and 5s to finish it. A waking or
    // cross-region database needs more for a multi-seat checkout.
    transactionOptions: { maxWait: 10_000, timeout: 20_000 },
  })

if (process.env.NODE_ENV !== 'production') globalForPrisma.prisma = prisma

export async function connectDatabase() {
  await prisma.$connect()
}

export async function disconnectDatabase() {
  await prisma.$disconnect()
}
