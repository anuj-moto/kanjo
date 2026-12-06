import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// The isolated Supabase stack the scenario and browser tests run on. It sits beside the dev stack on ports 553xx, shares
// the real migrations and seed, and is reset at the start of each run, so tests never touch anyone's local data.

export const ROOT = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
export const WORKDIR = path.join(ROOT, 'supabase/test-stack');
export const DB_CONTAINER = 'supabase_db_kanjo-test'; // project_id in supabase/test-stack/supabase/config.toml
export const API_URL = 'http://127.0.0.1:55321';
// Only what the app uses: the database, its REST interface, storage, and the gateway in front of them.
const EXCLUDE = 'realtime,imgproxy,mailpit,edge-runtime,logflare,vector,supavisor,studio,postgres-meta';

const cli = (args: string[]) => execFileSync('supabase', [...args, '--workdir', WORKDIR], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Fixed stand-ins for the app's other secrets. They mean nothing outside this test stack. */
export const TEST_SECRETS = {
  KI_SESSION_SECRET: 'ki-test-session-secret-not-used-anywhere-else',
  KI_ADMIN_TOKEN: 'ki-test-admin-token',
  CRON_SECRET: 'ki-test-cron-secret',
  POSTMARK_INBOUND_USER: 'postmark',
  POSTMARK_INBOUND_PASSWORD: 'ki-test-postmark-password',
  POS_REPORT_SENDERS: 'reports@pos.test',
  SLACK_SIGNING_SECRET: 'ki-test-slack-signing-secret',
  SLACK_BOT_TOKEN: 'xoxb-ki-test',
  KI_TEST_CHANNELS: 'C_TEST',
  KI_ALERT_CHANNEL: 'C_ALERT',
  ANTHROPIC_API_KEY: 'ki-test-key', // only ever sent to the fake Claude server the tests start
} as const;

export function running(): boolean {
  try {
    return execFileSync('docker', ['inspect', '-f', '{{.State.Running}}', DB_CONTAINER], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() === 'true';
  } catch { return false; }
}

/** Starts the test stack, or resets it to the migrations and seed when it is already up. */
export function freshStack() {
  if (running()) cli(['db', 'reset']);
  else cli(['start', '-x', EXCLUDE]);
}

/**
 * Waits until the stack's REST interface answers a real query again. A reset restarts it and it reloads its schema, and
 * for a few seconds it answers 400s or 503s; a test that starts then fails for no reason of its own (and a Slack send
 * in the background fails silently). Three good answers in a row, within a minute.
 */
export async function waitForApi() {
  const { SUPABASE_SECRET_KEY: key } = stackEnv();
  const deadline = Date.now() + 60_000;
  for (let good = 0; good < 3;) {
    if (Date.now() > deadline) throw new Error(`The test stack's REST interface at ${API_URL} did not come back after the reset`);
    const ok = await fetch(`${API_URL}/rest/v1/outlets?select=id&limit=1`, { headers: { apikey: key, Authorization: `Bearer ${key}` } })
      .then((r) => r.ok, () => false);
    good = ok ? good + 1 : 0;
    await new Promise((r) => setTimeout(r, ok ? 300 : 1000));
  }
}

export function stopStack() {
  if (running()) cli(['stop', '--no-backup']);
}

/** The test stack's own local keys, read from the CLI into this process only. Refuses any database but the test stack. */
export function stackEnv(): Record<string, string> {
  const s = JSON.parse(cli(['status', '-o', 'json'])) as Record<string, string>;
  if (s.API_URL !== API_URL) throw new Error(`The tests run only on the test stack at ${API_URL}`);
  for (const k of ['PUBLISHABLE_KEY', 'SECRET_KEY', 'JWT_SECRET']) if (!s[k]) throw new Error(`The test stack didn't report ${k}`);
  return { SUPABASE_URL: API_URL, SUPABASE_PUBLISHABLE_KEY: s.PUBLISHABLE_KEY!, SUPABASE_SECRET_KEY: s.SECRET_KEY!, SUPABASE_JWT_SECRET: s.JWT_SECRET! };
}

/** Runs SQL as the database owner on the test stack, for setting up a situation; the app's own code never comes this way. */
export function psql(sql: string): string {
  return execFileSync('docker', ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'], { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
}
