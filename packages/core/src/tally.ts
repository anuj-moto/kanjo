import { accountName, type BookEntry, type BookLine, plainFigure } from './reports';

// The month's entries as Tally vouchers, for the accountant to import (Gateway of Tally, Import, Transactions). Each
// entry is one voucher with the same lines: a debit is a negative amount marked deemed positive, a credit a positive
// one, as Tally writes them. Supplier lines on payables and advances go to the supplier's own ledger (by its name).

export type TallyVoucherType = 'Sales' | 'Purchase' | 'Payment' | 'Receipt' | 'Contra' | 'Journal';

const MONEY_ACCOUNTS = new Set(['1000', '1020']);

/** The voucher type Tally expects for an entry: by what it is, then by how cash and bank move in it. */
export function tallyVoucherType(e: Pick<BookEntry, 'entry_type' | 'journal_lines'>): TallyVoucherType {
  if (e.entry_type === 'sales') return 'Sales';
  if (e.entry_type === 'purchase') return 'Purchase';
  const money = e.journal_lines.filter((l) => MONEY_ACCOUNTS.has(l.account_code));
  if (!money.length) return 'Journal';
  if (money.length === e.journal_lines.length) return 'Contra';
  const out = money.some((l) => l.credit_kobo > 0),
    into = money.some((l) => l.debit_kobo > 0);
  if (out && !into) return 'Payment';
  if (into && !out) return 'Receipt';
  return 'Journal';
}

const xml = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');

export interface TallyNames {
  /** The Tally ledger for an account; falls back to the account's own name. */
  ledger: (code: string) => string | undefined;
  /** The supplier's name, for lines on payables and advances. */
  supplier: (id: string) => string | undefined;
}

export const tallyLedgerFor = (l: BookLine, names: TallyNames) =>
  (l.supplier_id && (l.account_code === '2000' || l.account_code === '1400')
    ? names.supplier(l.supplier_id)
    : undefined) ??
  names.ledger(l.account_code) ??
  accountName(l.account_code);

/** One entry as a Tally voucher. */
export function tallyVoucher(e: BookEntry, names: TallyNames): string {
  const type = tallyVoucherType(e);
  const date = e.business_date.replace(/-/g, '');
  const lines = e.journal_lines.map((l) => {
    const debit = l.debit_kobo > 0;
    const amount = debit ? -l.debit_kobo : l.credit_kobo;
    return [
      '<ALLLEDGERENTRIES.LIST>',
      `<LEDGERNAME>${xml(tallyLedgerFor(l, names))}</LEDGERNAME>`,
      `<ISDEEMEDPOSITIVE>${debit ? 'Yes' : 'No'}</ISDEEMEDPOSITIVE>`,
      `<AMOUNT>${plainFigure(amount)}</AMOUNT>`,
      '</ALLLEDGERENTRIES.LIST>',
    ].join('');
  });
  return [
    `<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="${type}" ACTION="Create">`,
    `<DATE>${date}</DATE><EFFECTIVEDATE>${date}</EFFECTIVEDATE>`,
    `<VOUCHERTYPENAME>${type}</VOUCHERTYPENAME>`,
    `<VOUCHERNUMBER>${e.id}</VOUCHERNUMBER>`,
    `<NARRATION>${xml(e.memo + (e.linked_business_date ? ` (for ${e.linked_business_date.split('-').reverse().join('/')})` : ''))}</NARRATION>`,
    ...lines,
    '</VOUCHER></TALLYMESSAGE>',
  ].join('');
}

/** The entries as one Tally import file. Without a company, Tally imports into the one that is open. */
export function tallyXml(i: { company?: string | null; entries: readonly BookEntry[]; names: TallyNames }): string {
  const sorted = [...i.entries].sort((a, b) => a.business_date.localeCompare(b.business_date) || a.id - b.id);
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA>',
    '<REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME>',
    i.company ? `<STATICVARIABLES><SVCURRENTCOMPANY>${xml(i.company)}</SVCURRENTCOMPANY></STATICVARIABLES>` : '',
    '</REQUESTDESC><REQUESTDATA>',
    ...sorted.map((e) => tallyVoucher(e, i.names)),
    '</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>',
    '',
  ].join('\n');
}
