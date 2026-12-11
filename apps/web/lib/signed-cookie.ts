import { env } from './env';
import { hmacSha256Hex, safeEqual } from './crypto';

// Cookie values the server must be able to trust when they come back: `<value>.<HMAC-SHA256 of value>`, signed with
// KANJO_SESSION_SECRET. Anyone can read the value; nobody can change it without the secret. Used by the restaurant session
// (server/session.ts) and the platform console's (server/platform/session.ts). Each kind has its own exact shape, checked
// where it is read: the restaurant session `<person id>:<version>`, its view-as cookie a bare person id, the console's
// `platform:…`. So one kind's value is never accepted as another's.

/** The value with its signature appended. */
export async function sign(value: string): Promise<string> {
  return `${value}.${await hmacSha256Hex(env('KANJO_SESSION_SECRET'), value)}`;
}

/** The value of a signed cookie, or null when it is missing or its signature doesn't match. */
export async function unsign(signed: string | null | undefined): Promise<string | null> {
  if (!signed) return null;
  const i = signed.lastIndexOf('.');
  if (i < 1) return null;
  const value = signed.slice(0, i);
  return safeEqual(await hmacSha256Hex(env('KANJO_SESSION_SECRET'), value), signed.slice(i + 1)) ? value : null;
}
