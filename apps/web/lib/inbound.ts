import { safeEqual } from './crypto';

/** Postmark sends the username and password we put in its webhook address. */
export function basicAuthOk(header: string | null, user: string, pass: string): boolean {
  if (!header?.startsWith('Basic ')) return false;
  let decoded = '';
  try {
    decoded = atob(header.slice(6));
  } catch {
    return false;
  }
  return safeEqual(decoded, `${user}:${pass}`);
}

/** Only the POS system's own address may deliver the day-end report. */
export function senderAllowed(from: string, allowed: readonly string[]): boolean {
  const addr = (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
  return allowed.map((a) => a.toLowerCase()).includes(addr);
}

/** Vercel sends "Bearer <CRON_SECRET>" with every scheduled call. */
export const bearerOk = (header: string | null, secret: string): boolean =>
  !!header && safeEqual(header, `Bearer ${secret}`);
