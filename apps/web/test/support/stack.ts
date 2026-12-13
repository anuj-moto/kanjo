import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// The isolated Supabase stack the scenario and browser tests run on. It sits beside the dev stack on ports 553xx, shares
// the real migrations and seed, and is reset at the start of each run, so tests never touch anyone's local data.

export const ROOT = path.resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
export const WORKDIR = path.join(ROOT, 'supabase/test-stack');
export const DB_CONTAINER = 'supabase_db_kanjo-test'; // project_id in supabase/test-stack/supabase/config.toml
export const GATEWAY_CONTAINER = 'supabase_kong_kanjo-test';
export const REALTIME_CONTAINER = 'supabase_realtime_kanjo-test';
export const API_URL = 'http://127.0.0.1:55321';
// Only what the app uses: the database, its REST interface, storage, Realtime (the floor's live updates, for the live
// browser run) and the gateway in front of them.
const EXCLUDE = 'imgproxy,mailpit,edge-runtime,logflare,vector,supavisor,studio,postgres-meta';

const cli = (args: string[]) =>
  execFileSync('supabase', [...args, '--workdir', WORKDIR], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

/** Fixed stand-ins for the app's other secrets. They mean nothing outside this test stack. */
export const TEST_SECRETS = {
  KANJO_SESSION_SECRET: 'kanjo-test-session-secret-not-used-anywhere-else',
  KANJO_ADMIN_TOKEN: 'kanjo-test-admin-token',
  CRON_SECRET: 'kanjo-test-cron-secret',
  POSTMARK_INBOUND_USER: 'postmark',
  POSTMARK_INBOUND_PASSWORD: 'kanjo-test-postmark-password',
  POS_REPORT_SENDERS: 'reports@pos.test',
  ANTHROPIC_API_KEY: 'kanjo-test-key', // only ever sent to the fake Claude server the tests start
} as const;

/** Whether one of the test stack's containers is running (only ever a kanjo-test name). */
export function up(container: string): boolean {
  if (!/^supabase_[a-z_]+_kanjo-test$/.test(container)) throw new Error(`Not a test stack container: ${container}`);
  try {
    return (
      execFileSync('docker', ['inspect', '-f', '{{.State.Running}}', container], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim() === 'true'
    );
  } catch {
    return false;
  }
}

export const running = () => up(DB_CONTAINER);

/**
 * Starts the test stack, or resets it to the migrations and seed when it is already up. Before a reset: the gateway is
 * started again (a killed database-down run leaves it stopped; nothing happens when it runs), and a stack running
 * without Realtime (started before Realtime was switched on in its config) is stopped and started again with it, so
 * every run, the live browser run included, has the same stack.
 */
export function freshStack() {
  // A stack stopped with its data kept starts on its old database, without the migrations added since: reset it too.
  if (!running()) {
    cli(['start', '-x', EXCLUDE]);
    cli(['db', 'reset']);
    return;
  }
  try {
    execFileSync('docker', ['start', GATEWAY_CONTAINER], { stdio: 'ignore' });
  } catch {
    /* not there: the restart below brings it */
  }
  if (!up(REALTIME_CONTAINER) || !up(GATEWAY_CONTAINER)) {
    cli(['stop', '--no-backup']);
    cli(['start', '-x', EXCLUDE]);
    cli(['db', 'reset']);
    return;
  }
  cli(['db', 'reset']);
}

/**
 * Waits until the gateway passes requests through to Realtime (any answer below 500; 502 or 503 while it starts), for
 * the live browser run, whose first screen gives Realtime only a few seconds to connect. Two good answers in a row,
 * within 90 seconds.
 */
export async function waitForRealtime() {
  const { SUPABASE_PUBLISHABLE_KEY: key } = stackEnv();
  const deadline = Date.now() + 90_000;
  for (let good = 0; good < 2;) {
    if (Date.now() > deadline)
      throw new Error(
        `Realtime on the test stack at ${API_URL}/realtime/v1/ did not come up. Is it enabled in supabase/test-stack/supabase/config.toml?`,
      );
    const ok = await fetch(`${API_URL}/realtime/v1/`, { headers: { apikey: key } }).then(
      (r) => r.status < 500,
      () => false,
    );
    good = ok ? good + 1 : 0;
    await new Promise((r) => setTimeout(r, ok ? 300 : 1000));
  }
}

/**
 * Waits until the stack's REST interface answers a real query again. A reset restarts it and it reloads its schema, and
 * for a few seconds it answers 400s or 503s; a test that starts then fails for no reason of its own. Three good answers
 * in a row, within a minute.
 */
export async function waitForApi() {
  const { SUPABASE_SECRET_KEY: key } = stackEnv();
  const deadline = Date.now() + 60_000;
  for (let good = 0; good < 3;) {
    if (Date.now() > deadline)
      throw new Error(`The test stack's REST interface at ${API_URL} did not come back after the reset`);
    const ok = await fetch(`${API_URL}/rest/v1/outlets?select=id&limit=1`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    }).then(
      (r) => r.ok,
      () => false,
    );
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
  for (const k of ['PUBLISHABLE_KEY', 'SECRET_KEY', 'JWT_SECRET'])
    if (!s[k]) throw new Error(`The test stack didn't report ${k}`);
  return {
    SUPABASE_URL: API_URL,
    SUPABASE_PUBLISHABLE_KEY: s.PUBLISHABLE_KEY!,
    SUPABASE_SECRET_KEY: s.SECRET_KEY!,
    SUPABASE_JWT_SECRET: s.JWT_SECRET!,
  };
}

/** Runs SQL as the database owner on the test stack, for setting up a situation; the app's own code never comes this way. */
export function psql(sql: string): string {
  return execFileSync(
    'docker',
    ['exec', '-i', DB_CONTAINER, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-qAt'],
    { input: sql, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
  ).trim();
}
