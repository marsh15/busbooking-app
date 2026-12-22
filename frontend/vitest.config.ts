import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
    exclude: ['e2e/**', 'node_modules/**'],
    // Must exceed asyncUtilTimeout in setup.ts, or a slow wait can never finish.
    testTimeout: 20_000,
  },
})
