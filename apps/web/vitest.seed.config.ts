import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The month of sample data (npm run seed:month -w @kanjo/web): five weeks of trading at one outlet, driven through the
// app's own actions as each person. It loads into the LOCAL dev database; SEED_TARGET=test tries it on the test stack.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./', import.meta.url)) } },
  test: {
    include: ['seed/**/*.seed.ts'],
    globalSetup: ['seed/setup.ts'],
    setupFiles: ['test/support/setup.ts'],
    testTimeout: 3_600_000,
    hookTimeout: 120_000,
    pool: 'forks',
    poolOptions: { forks: { minForks: 1, maxForks: 1 } },
  },
});
