import { defineConfig } from 'vitest/config'

// Most tests make several round trips to a real database, which can take more
// than Vitest's 5s default on a busy machine or against a remote cluster.
export default defineConfig({ test: { testTimeout: 30_000, hookTimeout: 30_000 } })
