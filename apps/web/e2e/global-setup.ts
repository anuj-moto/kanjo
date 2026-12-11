import type { FullConfig } from '@playwright/test';
import { freshStack, waitForApi, waitForRealtime } from '../test/support/stack';
import { startFakeClaude } from '../test/support/fake-claude';
import { FAKE_CLAUDE_PORT } from '../playwright.config';

/**
 * A freshly reset test stack, and the fake Claude the app server talks to, for the whole run. The live run (its project
 * is "live", KANJO_LIVE=on) also waits for Realtime to answer through the gateway after the reset.
 */
export default async function setup(config: FullConfig) {
  freshStack();
  await waitForApi();
  if (config.projects.some((p) => p.name === 'live')) await waitForRealtime();
  const claude = await startFakeClaude(FAKE_CLAUDE_PORT);
  return () => claude.close();
}
