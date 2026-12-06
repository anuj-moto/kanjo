import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The use-case scenarios: every situation runs through the app's own server actions on the isolated test stack
// (npm run test:scenarios). Each file builds its own outlet, so files run side by side.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./', import.meta.url)) } },
  test: {
    include: ['test/scenarios/**/*.test.ts'],
    globalSetup: ['test/support/global-setup.ts'],
    setupFiles: ['test/support/setup.ts'],
    testTimeout: 30_000,
    hookTimeout: 60_000,
    pool: 'forks',
    poolOptions: { forks: { minForks: 1, maxForks: 3 } },
  },
});
