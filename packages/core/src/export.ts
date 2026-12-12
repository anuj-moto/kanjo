import { type Kobo, kobo, moneyParts, parseRupees, sum } from './money';

/**
 * The accountant's purchases sheet, in the layout the old spreadsheet used: DAY, DESCRIPTION, AMOUNT, REMARKS. Credit
 * purchases first, then cash, then TOTAL CREDIT, TOTAL CASH and TOTAL PURCHASE. Built only from posted entries.
 */
export interface PurchaseRow {
  day: string;
  description: string;
  amount: Kobo;
  mode: 'credit' | 'cash';
  remarks: string;
}
export interface SheetRow {
  day: string;
  description: string;
  amount: string;
  remarks: string;
}

const dayOf = (iso: string) => {
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
};
const figure = (k: Kobo) => {
  const m = moneyParts(k);
  return `${m.sign}${m.whole}${m.fraction ? `.${m.fraction}` : ''}`;
};

export function purchasesSheet(rows: readonly PurchaseRow[]): {
  rows: SheetRow[];
  totalCredit: Kobo;
  totalCash: Kobo;
  total: Kobo;
} {
  const byDay = (a: PurchaseRow, b: PurchaseRow) =>
    a.day.localeCompare(b.day) || a.description.localeCompare(b.description);
  const credit = rows.filter((r) => r.mode === 'credit').sort(byDay);
  const cash = rows.filter((r) => r.mode === 'cash').sort(byDay);
  const totalCredit = sum(credit.map((r) => r.amount)),
    totalCash = sum(cash.map((r) => r.amount));
  const line = (r: PurchaseRow): SheetRow => ({
    day: dayOf(r.day),
    description: r.description,
    amount: figure(r.amount),
    remarks: r.remarks,
  });
  return {
    rows: [
      ...credit.map(line),
      ...cash.map(line),
      { day: '', description: 'TOTAL CREDIT', amount: figure(totalCredit), remarks: '' },
      { day: '', description: 'TOTAL CASH', amount: figure(totalCash), remarks: '' },
      { day: '', description: 'TOTAL PURCHASE', amount: figure(kobo(totalCredit + totalCash)), remarks: '' },
    ],
    totalCredit,
    totalCash,
    total: kobo(totalCredit + totalCash),
  };
}

const cell = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
export const sheetCsv = (rows: readonly SheetRow[]) =>
  [
    'DAY,DESCRIPTION,AMOUNT,REMARKS',
    ...rows.map((r) => [r.day, r.description, r.amount, r.remarks].map(cell).join(',')),
  ].join('\n') + '\n';

/** One CSV row into its cells: commas inside quotes stay in the cell, and "" is a quote. */
export function splitCsv(row: string): string[] {
  const out: string[] = [];
  let cur = '',
    quoted = false;
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]!;
    if (quoted) {
      if (ch !== '"') cur += ch;
      else if (row[i + 1] === '"') {
        cur += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** A bank statement pasted as CSV: date, description, amount (money out is negative), reference. Lines it can't read are returned, never guessed. */
export interface StatementLine {
  date: string;
  description: string;
  amount: Kobo;
  reference: string;
}
export function parseStatementCsv(text: string): { lines: StatementLine[]; unread: string[] } {
  const lines: StatementLine[] = [],
    unread: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const row = raw.trim();
    if (!row || /^date\b/i.test(row)) continue;
    const [d, description, amountText, reference = ''] = splitCsv(row);
    const dm = d?.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    const date =
      d && /^\d{4}-\d{2}-\d{2}$/.test(d)
        ? d
        : dm
          ? `${dm[3]}-${dm[2]!.padStart(2, '0')}-${dm[1]!.padStart(2, '0')}`
          : null;
    if (!date || !description || !amountText) {
      unread.push(row);
      continue;
    }
    try {
      const negative = /^-|\(.*\)$/.test(amountText.trim());
      const k = parseRupees(amountText.replace(/[-()\s]/g, ''));
      lines.push({ date, description, amount: kobo(negative ? -k : k), reference });
    } catch {
      unread.push(row);
    }
  }
  return { lines, unread };
}
