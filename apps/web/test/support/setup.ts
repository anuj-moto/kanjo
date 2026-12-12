import { afterAll, inject } from 'vitest';
import { PRODUCT_NAME } from '@kanjo/core';
import './next';
import { startFakeClaude } from './fake-claude';

// Every scenario file runs against the test stack, with a fake Claude of its own on a free port, and the Phase 0
// check's direct call to Anthropic caught here: nothing ever leaves the machine.
Object.assign(process.env, inject('kanjoEnv'));
export const claude = await startFakeClaude();
process.env.ANTHROPIC_BASE_URL = claude.url;
afterAll(() => claude.close());

/** What the fake Anthropic answers the connection check with. */
export const CLAUDE_CONNECTED = `${PRODUCT_NAME} is connected.`;

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === 'api.anthropic.com')
    return Response.json({ content: [{ type: 'text', text: CLAUDE_CONNECTED }] });
  return realFetch(input, init);
}) as typeof fetch;
