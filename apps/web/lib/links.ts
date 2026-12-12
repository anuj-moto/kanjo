// Every figure opens the entries behind it. One way to write those links, so every screen and Ask agree.

export interface EntryFilter {
  account?: string;
  from?: string;
  to?: string;
  type?: string;
  entry?: number;
}

const query = (f: Record<string, string | number | undefined>) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(f)) if (v !== undefined && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
};

/** The entries screen, filtered: an account, a period, a kind of entry, or one entry opened. */
export const entriesHref = (f: EntryFilter = {}) => `/entries${query({ ...f })}`;

/** An account's page: its opening balance, every line in the period, and where it ends. */
export const accountHref = (code: string, f: { from?: string; to?: string } = {}) => `/ledgers/${code}${query(f)}`;

/** One day's entries. */
export const dayHref = (date: string, type?: string) => entriesHref({ from: date, to: date, type });
