import { type Verdict } from './checks';
import { DEFAULT_POLICY, type Policy } from './policy';

/**
 * Turning what Claude read off a bill into what the checks need. Claude transcribes; everything here is code,
 * the same way every time.
 */

/** The key two spellings of one name share: "Tomatoes (Basket)" and "tomatoes basket". The database's alias_key uses the same rule. */
export const itemKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Quantities are stored as whole thousandths (4.5 kg is 4500), so no float is ever kept. */
export const toQtyMilli = (qty: number) => Math.round(qty * 1000);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);

/**
 * A date as printed, read day first, as Indian bills are. "03/10/26" could be either way round, so a date like that
 * is accepted only when it lands inside the bill-age window; otherwise it is unclear and the person picks it.
 */
export function parseBillDate(printed: string, today: string, policy: Policy = DEFAULT_POLICY): string | null {
  const s = printed.trim().toLowerCase();
  let y: number, m: number, d: number;
  let ambiguous = false;
  let hit: RegExpMatchArray | null;
  if ((hit = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) {
    [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
  } else if ((hit = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/))) {
    [d, m, y] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
    ambiguous = d <= 12 && m <= 12 && d !== m;
  } else if ((hit = s.match(/^(\d{1,2})(?:st|nd|rd|th)?[\s\-/.]*([a-z]{3,9})[\s\-/.,]*(\d{2}|\d{4})$/))) {
    [d, m, y] = [Number(hit[1]), MONTHS.indexOf(hit[2]!.slice(0, 3)) + 1, Number(hit[3])];
  } else {
    return null;
  }
  if (y < 100) y += 2000;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (m < 1 || date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
  const iso = date.toISOString().slice(0, 10);
  if (ambiguous) {
    const age = daysBetween(iso, today);
    if (age < 0 || age > policy.maxBillAgeDays) return null;
  }
  return iso;
}

/** The supplier a printed name belongs to: an exact match on a known name or alias, else a single unambiguous partial one. */
export function matchSupplier(printed: string, known: readonly { supplierId: string; name: string }[]): string | null {
  const key = itemKey(printed);
  if (!key) return null;
  const only = (ids: string[]) => {
    const u = [...new Set(ids)];
    return u.length === 1 ? u[0]! : null;
  };
  const exact = only(known.filter((k) => itemKey(k.name) === key).map((k) => k.supplierId));
  if (exact) return exact;
  const within = only(
    known
      .filter((k) => {
        const n = itemKey(k.name);
        return n.length >= 4 && (key.includes(n) || n.includes(key));
      })
      .map((k) => k.supplierId),
  );
  if (within || key.length < 4) return within;
  // A short form that skips a word, the way a chef types it: every word written appears in the name ("Bandra veg").
  const words = key.split(' ');
  return only(
    known
      .filter((k) => {
        const n = itemKey(k.name).split(' ');
        return words.every((w) => n.includes(w));
      })
      .map((k) => k.supplierId),
  );
}

/** The fields someone changed away from what both readings clearly agreed on. Each is named in the words a GM reads. */
export function readingEdits(clear: Record<string, string>, confirmed: Record<string, string>): string[] {
  const norm = (v: string | undefined) => (v ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
  return Object.keys(clear).filter((k) => norm(clear[k]) !== norm(confirmed[k]));
}

/**
 * Who clears a bill that didn't post. The GM, unless it is over a limit only the owner can approve, or it was entered by
 * the GM or the owner: nobody clears their own exception (the owner's own are flagged as self-approved).
 */
export const exceptionRoute = (verdict: Verdict, enteredByManager: boolean): 'gm' | 'owner' =>
  verdict === 'owner' || verdict === 'blocked' || enteredByManager ? 'owner' : 'gm';
