import { type Kobo, divRoundHalfUp, kobo } from './money';

/**
 * What the restaurant sold, one meaning everywhere: net sales are food and drink after discounts, before GST, VAT and
 * service charge (none of which is the restaurant's food). In the books that is 4000 less 4900; on a day's report it
 * is gross (including tax) less taxes, service charge and discounts. Service charge (4100) is income too, shown on its
 * own line; taxes are owed to the government. Today, Insights, the close, the exports and Ask all read these.
 */

/** A journal line as core builds it, or a ledger row as the database returns it. */
export type LedgerLine =
  | { account: string; debit: number; credit: number }
  | { account_code: string; debit_kobo: number; credit_kobo: number };

const parts = (l: LedgerLine) =>
  'account' in l
    ? { code: l.account, debit: l.debit, credit: l.credit }
    : { code: l.account_code, debit: l.debit_kobo, credit: l.credit_kobo };

/** Credits less debits on the accounts chosen. */
const creditNet = (lines: readonly LedgerLine[], on: (code: string) => boolean) =>
  lines.reduce((t, l) => {
    const p = parts(l);
    return on(p.code) ? t + p.credit - p.debit : t;
  }, 0);

/** Net sales from the books: 4000 food and beverage sales less 4900 discounts. */
export const ledgerNetSales = (lines: readonly LedgerLine[]) =>
  creditNet(lines, (c) => c === '4000') + creditNet(lines, (c) => c === '4900');

/** Service charge income (4100), apart from net sales. */
export const serviceCharge = (lines: readonly LedgerLine[]) => creditNet(lines, (c) => c === '4100');

/** The taxes on the sales, by head: CGST, SGST and VAT, and any still in the account from before the split (2300). */
export const taxesByHead = (lines: readonly LedgerLine[]) => ({
  cgst: creditNet(lines, (c) => c === '2310'),
  sgst: creditNet(lines, (c) => c === '2320'),
  vat: creditNet(lines, (c) => c === '2330'),
  unsplit: creditNet(lines, (c) => c === '2300'),
});

/** The figures of a day's report that net sales come from; gross is in the including-tax form. */
export interface ReportSales {
  gross: number | null;
  discounts: number | null;
  taxesAndService: number | null;
  service?: number | null;
}

/**
 * Net sales from a day's report: gross less taxes, service charge and discounts. On a POS report saved before the tax
 * split, "taxes" held the service charge too and service was 0, so the figure is the same either way.
 */
export const reportNetSales = (r: ReportSales) =>
  kobo((r.gross ?? 0) - (r.taxesAndService ?? 0) - (r.service ?? 0) - (r.discounts ?? 0));

/** What the guests paid for the bills: gross less discounts. The payments must add up to it (with tips on top). */
export const billsTotal = (r: Pick<ReportSales, 'gross' | 'discounts'>) => kobo((r.gross ?? 0) - (r.discounts ?? 0));

/** Spend per cover: net sales over covers, rounded half-up to the paisa; none without covers. */
export const perCover = (net: number, covers: number | null | undefined) =>
  covers ? divRoundHalfUp(net, covers) : null;

/** A combined GST figure split into CGST and SGST, half each; an odd paisa goes to CGST. */
export function splitGst(gst: number): { cgst: Kobo; sgst: Kobo } {
  if (!Number.isInteger(gst) || gst < 0) throw new Error('GST must be a whole number of paise, not below zero');
  return { cgst: kobo(Math.ceil(gst / 2)), sgst: kobo(Math.floor(gst / 2)) };
}
