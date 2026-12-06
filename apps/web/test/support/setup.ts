import { afterAll, inject } from 'vitest';
import { PRODUCT_NAME } from '@ki/core';
import './next';
import { startFakeClaude } from './fake-claude';

// Every scenario file runs against the test stack, with a fake Claude of its own on a free port, and Slack (and the
// Phase 0 check's direct call to Anthropic) caught here: nothing ever leaves the machine.
Object.assign(process.env, inject('kiEnv'));
export const claude = await startFakeClaude();
process.env.ANTHROPIC_BASE_URL = claude.url;
afterAll(() => claude.close());

/** The Slack workspace the fake Slack says the bot token belongs to. */
export const SLACK_TEAM = 'Test workspace';
/** What the fake Anthropic answers the connection check with. */
export const CLAUDE_CONNECTED = `${PRODUCT_NAME} is connected.`;

/** What the app posted to Slack, in order. */
export const slackPosts: { method: string; body: Record<string, unknown> }[] = [];
/** Slack members by email, for the app's lookups. */
export const slackDirectory = new Map<string, string>();

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  if (url.hostname === 'slack.com') {
    const method = url.pathname.replace('/api/', '');
    if (method === 'users.lookupByEmail') {
      const id = slackDirectory.get(url.searchParams.get('email') ?? '');
      return Response.json(id ? { ok: true, user: { id } } : { ok: false, error: 'users_not_found' });
    }
    slackPosts.push({ method, body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} });
    return Response.json(method === 'auth.test' ? { ok: true, team: SLACK_TEAM } : { ok: true });
  }
  if (url.hostname === 'api.anthropic.com') return Response.json({ content: [{ type: 'text', text: CLAUDE_CONNECTED }] });
  return realFetch(input, init);
}) as typeof fetch;
