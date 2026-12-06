import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// The week simulation (npm run test:sim: four seeds one after another; or SIM_SEED=<n> npx vitest run -c
// vitest.sim.config.ts for one): a simulated trading week at one outlet on the isolated test stack, which each run resets.
// Not part of test:all.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./', import.meta.url)) } },
  test: {
    include: ['test/sim/**/*.sim.ts'],
    globalSetup: ['test/support/global-setup.ts'],
    setupFiles: ['test/support/setup.ts'],
    testTimeout: 1_800_000,
    hookTimeout: 120_000,
    pool: 'forks',
    poolOptions: { forks: { minForks: 1, maxForks: 1 } },
  },
});
