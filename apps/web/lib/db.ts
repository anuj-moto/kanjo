import { env } from './env';

// Talks to Supabase's REST interface with the server-only secret key. Never used in the browser.
function headers(): Record<string, string> {
  const key = env('SUPABASE_SECRET_KEY');
  const h: Record<string, string> = { apikey: key, 'Content-Type': 'application/json' };
  if (key.startsWith('eyJ')) h.Authorization = `Bearer ${key}`; // legacy service_role keys are JWTs and also go here
  return h;
}

/** Inserts a row. Returns false when an identical key already exists (a resend), true when stored. */
export async function insertOnce(table: string, row: Record<string, unknown>): Promise<boolean> {
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/${table}`, {
    method: 'POST',
    headers: { ...headers(), Prefer: 'return=minimal' },
    body: JSON.stringify(row),
  });
  if (res.status === 409) return false;
  if (!res.ok) throw new Error(`Saving to ${table} failed: ${res.status} ${await res.text()}`);
  return true;
}
