import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    // Test files share one database, and app.test.ts clears the seeded trips
    // before each test, so files running together delete each other's rows.
    fileParallelism: false,
    // Most tests make several round trips to a real database, which can take
    // more than Vitest's 5s default on a busy machine or a remote cluster.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
})
