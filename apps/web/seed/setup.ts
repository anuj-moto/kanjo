import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { GlobalSetupContext } from 'vitest/node';
import { DB_CONTAINER, TEST_SECRETS, freshStack, stackEnv, waitForApi } from '../test/support/stack';

declare module 'vitest' {
  export interface ProvidedContext {
    kanjoEnv: Record<string, string>;
    seedDb: string;
  }
}

/**
 * Where the sample month goes: the local dev database (the default), read from apps/web/.env.local and refused unless
 * it is on this machine; or, with SEED_TARGET=test, a freshly reset test stack, for trying the seeder out.
 */
export default async function setup({ provide }: GlobalSetupContext) {
  if (process.env.SEED_TARGET === 'test') {
    freshStack();
    await waitForApi();
    provide('kanjoEnv', { ...stackEnv(), ...TEST_SECRETS, NODE_ENV: 'test' });
    provide('seedDb', DB_CONTAINER);
    return;
  }
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const env: Record<string, string> = {};
  for (const line of readFileSync(`${root}apps/web/.env.local`, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m) env[m[1]!] = m[2]!.trim().replace(/^["']|["']$/g, '');
  }
  // SEED_TARGET=hosted: the hosted project in .env.local, before it serves anyone. The month goes into its existing
  // outlet (SEED_OUTLET_NAME, default "Daroma Cafe"); SQL goes through the Supabase CLI's linked project
  // (seed/remote-sql.mjs) instead of docker exec, so .env.local must name the same project the CLI is linked to.
  if (process.env.SEED_TARGET === 'hosted') {
    const ref = (env.SUPABASE_URL ?? '').match(/^https:\/\/([a-z0-9]+)\.supabase\.co\/?$/)?.[1];
    if (!ref)
      throw new Error('SEED_TARGET=hosted needs SUPABASE_URL in apps/web/.env.local to be a *.supabase.co project.');
    let linked = '';
    try {
      linked = readFileSync(`${root}supabase/.temp/project-ref`, 'utf8').trim();
    } catch {
      /* not linked */
    }
    if (linked !== ref)
      throw new Error(
        `The Supabase CLI is linked to "${linked || 'nothing'}", not ${ref}: run supabase link --project-ref ${ref}.`,
      );
    for (const k of ['SUPABASE_SECRET_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_JWT_SECRET', 'KANJO_SESSION_SECRET'])
      if (!env[k]) throw new Error(`apps/web/.env.local has no ${k}`);
    delete env.ANTHROPIC_API_KEY;
    provide('kanjoEnv', { ...env, NODE_ENV: 'test', KANJO_LIVE: 'off' });
    provide('seedDb', 'hosted');
    return;
  }
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\/?$/.test(env.SUPABASE_URL ?? ''))
    throw new Error(
      'The sample month loads only into a local database. SUPABASE_URL in apps/web/.env.local is not on this machine.',
    );
  const project = readFileSync(`${root}supabase/config.toml`, 'utf8').match(/^project_id\s*=\s*"([^"]+)"/m)?.[1];
  const container = `supabase_db_${project}`;
  let running = '';
  try {
    running = execFileSync('docker', ['inspect', '-f', '{{.State.Running}}', container], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    /* not there */
  }
  if (running !== 'true')
    throw new Error(`The local database (${container}) isn't running. Start it with \`supabase start\` first.`);
  for (const k of ['SUPABASE_SECRET_KEY', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_JWT_SECRET', 'KANJO_SESSION_SECRET'])
    if (!env[k]) throw new Error(`apps/web/.env.local has no ${k}`);
  // Nothing is read by Claude and nothing is emailed: people type their bills, and the seeder blocks every address off this machine.
  delete env.ANTHROPIC_API_KEY;
  provide('kanjoEnv', { ...env, NODE_ENV: 'test', KANJO_LIVE: 'off' });
  provide('seedDb', container);
}
