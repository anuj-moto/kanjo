import { defineConfig, devices } from '@playwright/test';
import { REALTIME_CONTAINER, TEST_SECRETS, freshStack, running, stackEnv, up } from './test/support/stack';
import { FAKE_CLAUDE_PORT } from './playwright.config';

// The floor with Realtime on (npm run test:e2e:live): the table-service journey with live updates instead of fast
// polling, then the database-down check. Polling is back to its slow default (15 s), so a screen that keeps up within
// the journey's few seconds was told by Realtime. One worker: the database-down check stops the test stack's gateway.
// Its own port, so it never meets the ordinary run's server. Realtime is enabled in supabase/test-stack/supabase/config.toml;
// freshStack restarts a test stack found running without it, and global setup waits for it to answer. Never run two
// browser runs at once (they share apps/web/.next).

export const LIVE_URL = 'http://localhost:3220';
if (!running() || !up(REALTIME_CONTAINER)) freshStack(); // the keys are needed below (and a restart with Realtime changes nothing in them); global setup then resets it for the run
const env = { ...stackEnv(), ...TEST_SECRETS };
Object.assign(process.env, env); // the journey sets up its outlet with the same keys

export default defineConfig({
  testDir: 'e2e',
  testMatch: /table-service\.spec\.ts/,
  globalSetup: './e2e/global-setup.ts',
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: LIVE_URL, channel: 'chrome', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [{ name: 'live', use: { ...devices['Pixel 7'], channel: 'chrome' } }],
  webServer: {
    command: 'npx next build && npx next start -p 3220',
    url: `${LIVE_URL}/api/health`,
    timeout: 300_000,
    reuseExistingServer: false,
    env: {
      ...env,
      KANJO_DEV_LOGIN: '1',
      NEXT_TELEMETRY_DISABLED: '1',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${FAKE_CLAUDE_PORT}`,
      // Live updates through Realtime; an empty poll setting leaves the screens on the default slow poll.
      KANJO_LIVE: 'on',
      KANJO_LIVE_POLL_MS: '',
    },
  },
});
