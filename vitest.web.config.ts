import { defineConfig } from 'vitest/config'

export default defineConfig({
  // The stage geometry tests step the replay solver through whole sessions and
  // mesh every piece; on shared CI runners one test can take several seconds.
  // Match the engine suite's limit (vitest.config.ts) instead of vitest's 5 s.
  test: { include: ['web/**/*.test.ts'], environment: 'node', testTimeout: 20000 },
})
