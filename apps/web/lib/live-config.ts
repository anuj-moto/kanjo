// What a screen needs to listen for live updates. A plain type in a neutral module, so the server (server/live.ts,
// which builds it) and the client hook (lib/use-live.ts, which reads it) share it without either importing the other.

/**
 * As the server's liveConfig() gives it, passed down to a client component as a prop: the mode (`on`, `off`, or
 * `record` for tests), the Supabase URL and its publishable key (never a secret key), and how often to refresh while
 * not connected, in milliseconds.
 */
export interface LiveConfig {
  mode: 'on' | 'off' | 'record';
  url: string;
  key: string;
  pollMs: number;
}
