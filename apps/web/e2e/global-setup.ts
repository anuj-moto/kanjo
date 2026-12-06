import { freshStack, waitForApi } from '../test/support/stack';
import { startFakeClaude } from '../test/support/fake-claude';
import { FAKE_CLAUDE_PORT } from '../playwright.config';

/** A freshly reset test stack, and the fake Claude the app server talks to, for the whole run. */
export default async function setup() {
  freshStack();
  await waitForApi();
  const claude = await startFakeClaude(FAKE_CLAUDE_PORT);
  return () => claude.close();
}
