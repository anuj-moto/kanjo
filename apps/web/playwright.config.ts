import { defineConfig, devices } from '@playwright/test';
import { TEST_SECRETS, freshStack, running, stackEnv } from './test/support/stack';

// Browser journeys (npm run test:e2e): the real screens in the installed Chrome, on a production build of the app
// pointed at the isolated test stack and a fake Claude. Each journey builds its own outlet and signs people in by cookie.

export const FAKE_CLAUDE_PORT = 55400;
export const BASE_URL = 'http://localhost:3210';
if (!running()) freshStack(); // the stack's keys are needed below; global setup then resets it for the run
const env = { ...stackEnv(), ...TEST_SECRETS };
Object.assign(process.env, env); // the journeys set up their outlets with the same keys

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 2,
  reporter: [['list'], ['html', { open: 'never' }]],
  use: { baseURL: BASE_URL, channel: 'chrome', trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'phone', use: { ...devices['Pixel 7'], channel: 'chrome' } },
    {
      name: 'desktop',
      use: { viewport: { width: 1280, height: 860 }, channel: 'chrome' },
      testMatch: /navigation\.spec\.ts/,
    },
  ],
  webServer: {
    command: 'npx next build && npx next start -p 3210',
    url: `${BASE_URL}/api/health`,
    timeout: 300_000,
    reuseExistingServer: false,
    env: {
      ...env,
      KANJO_DEV_LOGIN: '1',
      NEXT_TELEMETRY_DISABLED: '1',
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${FAKE_CLAUDE_PORT}`,
      // The floor's screens update by polling here, fast and deterministically; Realtime has its own run
      // (playwright.live.config.ts, npm run test:e2e:live).
      KANJO_LIVE: 'off',
      KANJO_LIVE_POLL_MS: '1000', // once a second: the fastest the screens poll (lib/use-live.ts)
    },
  },
});
