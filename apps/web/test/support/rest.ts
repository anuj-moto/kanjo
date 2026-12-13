// The test harness's own way into the test stack's REST interface, with the service key. It stands apart from the
// app's server/db.ts so the browser-test process never loads app server code (which expects to run inside Next).

const headers = () => {
  const key = process.env.SUPABASE_SECRET_KEY!;
  return {
    apikey: key,
    ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}),
    'Content-Type': 'application/json',
  };
};
async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(`${process.env.SUPABASE_URL}/rest/v1/${path}`, { ...init, headers: headers() });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path}: ${res.status} ${text}`);
  return (text ? JSON.parse(text) : null) as T;
}

export const serviceSelect = <T>(query: string) => call<T[]>(query);
export const serviceRpc = <T>(fn: string, args: Record<string, unknown>) =>
  call<T>(`rpc/${fn}`, { method: 'POST', body: JSON.stringify(args) });
