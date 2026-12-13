import { splitCsv } from './export';
import { ist } from './days';
import { Ledger } from './ledger';
import { type Kobo, kobo, parseRupees, sum } from './money';
import { purchase } from './posting';
import { matchSupplier } from './reading';

/**
 * The parallel run: the old purchases sheet (DAY, DESCRIPTION, AMOUNT, REMARKS; credit rows, then cash rows, then the
 * totals) read back in, compared with the app's books day by day, and replayed through the posting rules.
 */
export interface SheetLine {
  day: string;
  description: string;
  amount: Kobo;
  mode: 'credit' | 'cash';
  remarks: string;
}
export interface ParsedSheet {
  lines: SheetLine[];
  totals: { credit: Kobo | null; cash: Kobo | null; purchase: Kobo | null };
  unread: string[];
  problems: string[];
}

const isoDay = (d: string) => {
  const m = d.trim().match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  if (m) return `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(d.trim()) ? d.trim() : null;
};

export function parseOldSheet(csv: string): ParsedSheet {
  type Row = Omit<SheetLine, 'mode'> & { mode: SheetLine['mode'] | null };
  const rows: Row[] = [],
    unread: string[] = [],
    problems: string[] = [];
  const totals: ParsedSheet['totals'] = { credit: null, cash: null, purchase: null };
  let section: SheetLine['mode'] | null = null,
    sawSections = false;
  for (const raw of csv.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const [day = '', description = '', amountText = '', remarks = ''] = splitCsv(line);
    if (/^day$/i.test(day)) continue;
    const label = `${day} ${description}`.trim().toUpperCase();
    // A section heading ("CREDIT", "CASH PURCHASES") with no amount sets the mode of the rows below it.
    if (!amountText && /^(CREDIT|CASH)( PURCHASES?)?$/.test(label)) {
      section = label.startsWith('CREDIT') ? 'credit' : 'cash';
      sawSections = true;
      continue;
    }
    const total = description.toUpperCase().match(/^TOTAL (CREDIT|CASH|PURCHASES?)$/);
    if (total) {
      try {
        const k = parseRupees(amountText);
        if (total[1] === 'CREDIT') totals.credit = k;
        else if (total[1] === 'CASH') totals.cash = k;
        else totals.purchase = k;
      } catch {
        unread.push(line);
      }
      continue;
    }
    const d = isoDay(day);
    if (!d || !description || !amountText) {
      unread.push(line);
      continue;
    }
    try {
      rows.push({ day: d, description, amount: parseRupees(amountText), mode: section, remarks });
    } catch {
      unread.push(line);
    }
  }

  // Without headings, credit rows are the run from the top that adds up to TOTAL CREDIT; the rest is cash.
  if (!sawSections) {
    if (totals.credit === null)
      problems.push(
        'The sheet has no CREDIT or CASH headings and no TOTAL CREDIT line, so credit and cash can’t be told apart.',
      );
    else {
      let run = 0,
        cut = -1;
      for (const [i, r] of rows.entries()) {
        run += r.amount;
        if (run === totals.credit) {
          cut = i + 1;
          break;
        }
        if (run > totals.credit) break;
      }
      if (totals.credit === 0) cut = 0;
      if (cut < 0)
        problems.push('No run of rows from the top adds up to TOTAL CREDIT, so credit and cash can’t be told apart.');
      else
        rows.forEach((r, i) => {
          r.mode = i < cut ? 'credit' : 'cash';
        });
    }
  }
  const lines = rows.filter((r): r is SheetLine => r.mode !== null);
  const credit = sum(lines.filter((l) => l.mode === 'credit').map((l) => l.amount)),
    cash = sum(lines.filter((l) => l.mode === 'cash').map((l) => l.amount));
  if (lines.length && totals.credit !== null && credit !== totals.credit)
    problems.push(`Credit rows add up to ${credit / 100}, but TOTAL CREDIT says ${totals.credit / 100}.`);
  if (lines.length && totals.cash !== null && cash !== totals.cash)
    problems.push(`Cash rows add up to ${cash / 100}, but TOTAL CASH says ${totals.cash / 100}.`);
  if (totals.purchase !== null && totals.purchase !== credit + cash)
    problems.push(
      `TOTAL PURCHASE says ${totals.purchase / 100}, but credit and cash add up to ${(credit + cash) / 100}.`,
    );
  return { lines, totals, unread, problems };
}

export interface DayTotals {
  credit: Kobo;
  cash: Kobo;
}
export function totalsByDay(lines: readonly SheetLine[]): Map<string, DayTotals> {
  const out = new Map<string, DayTotals>();
  for (const l of lines) {
    const t = out.get(l.day) ?? { credit: kobo(0), cash: kobo(0) };
    out.set(
      l.day,
      l.mode === 'credit' ? { ...t, credit: kobo(t.credit + l.amount) } : { ...t, cash: kobo(t.cash + l.amount) },
    );
  }
  return out;
}

/** Clean days in a row, counting back from the latest day compared. An explained difference still breaks the run. */
export function cleanStreak(days: readonly { day: string; clean: boolean }[]): number {
  let n = 0;
  for (const d of [...days].sort((a, b) => b.day.localeCompare(a.day))) {
    if (!d.clean) break;
    n++;
  }
  return n;
}

export interface Replay {
  ledger: { credit: Kobo; cash: Kobo; purchase: Kobo; balanced: boolean };
  agrees: boolean;
  bySupplier: { supplierId: string | null; name: string; amount: Kobo }[];
  unmatched: string[];
}
/**
 * Runs every sheet row through the posting rules into an in-memory ledger (nothing is saved) and checks the ledger's
 * totals equal the sheet's. Credit rows need a supplier: each is matched by name; rows that match none are listed.
 */
export function replaySheet(
  sheet: ParsedSheet,
  known: readonly { supplierId: string; name: string }[],
  outletId = 'replay',
): Replay {
  let now = new Date(0);
  const ledger = new Ledger(() => now);
  const unmatched: string[] = [];
  const by = new Map<string, { supplierId: string | null; name: string; amount: Kobo }>();
  for (const [i, l] of sheet.lines.entries()) {
    now = ist(`${l.day} 12:00`);
    const supplierId = matchSupplier(l.description, known);
    if (!supplierId && l.mode === 'credit') unmatched.push(l.description);
    const sid = supplierId ?? (l.mode === 'credit' ? `unmatched:${l.description}` : undefined);
    ledger.post(
      purchase({
        outletId,
        businessDate: l.day,
        idempotencyKey: `replay:${i}`,
        ...(sid ? { supplierId: sid } : {}),
        supplierName: l.description,
        ref: '',
        amount: l.amount,
        mode: l.mode,
      }),
    );
    const key = supplierId ?? 'other';
    const name = supplierId
      ? (known.find((k) => k.supplierId === supplierId)?.name ?? l.description)
      : 'Not matched to a supplier';
    by.set(key, { supplierId: supplierId ?? null, name, amount: kobo((by.get(key)?.amount ?? 0) + l.amount) });
  }
  const credit = ledger.payablesControl(),
    cash = kobo(-ledger.balance('1000')),
    purchaseTotal = ledger.balance('5000');
  const t = ledger.totals();
  const agrees =
    (sheet.totals.credit ?? credit) === credit &&
    (sheet.totals.cash ?? cash) === cash &&
    (sheet.totals.purchase ?? purchaseTotal) === purchaseTotal &&
    sheet.problems.length === 0;
  return {
    ledger: { credit, cash, purchase: purchaseTotal, balanced: t.debits === t.credits },
    agrees,
    bySupplier: [...by.values()].sort((a, b) => b.amount - a.amount),
    unmatched,
  };
}
