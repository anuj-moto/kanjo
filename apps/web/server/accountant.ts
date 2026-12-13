import { type Kobo, parseRupees, parseStatementCsv, purchasesSheet, sheetCsv, type PurchaseRow } from '@kanjo/core';
import { today } from './dates';
import { DbError, rpc, select } from './db';
import { sha256Of } from './storage';

// The accountant's month: the bank against the books, supplier statements against their ledgers, every difference
// explained, the purchases sheet in the old layout, and the month signed by the accountant and then the owner.

type Who = { personId: string; outletId: string };
const message = (e: unknown) =>
  e instanceof DbError ? e.message.replace(/^[a-z]/, (c) => c.toUpperCase()) + '.' : 'Something went wrong. Try again.';
export type ActResult = { ok: true; note?: string } | { ok: false; message: string };
const money = (v: string): number | null => {
  try {
    return parseRupees(v.replace(/^-/, '')) * (v.trim().startsWith('-') ? -1 : 1);
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------- the bank

export interface StatementLineRow {
  id: number;
  line_date: string;
  description: string;
  amount_kobo: number;
  reference: string;
  source: string;
  payment_clearances: { payment_id: number } | null;
  statement_line_notes: { note: string } | null;
  // Money in, matched to the card or UPI settlement, or the platform payout, it is.
  settlements: { channel: string; reference: string } | null;
  platform_payouts: { platform: string; utr: string } | null;
}
export interface UnclearedPayment {
  id: number;
  supplier_id: string;
  invoice_no: string | null;
  amount_kobo: number;
  business_date: string;
  suppliers: { name: string } | null;
}

export async function bankView(personId: string, outletId: string) {
  const who = { personId };
  const [balances, lines, payments, cleared, book] = await Promise.all([
    select<{
      id: number;
      as_of: string;
      balance_kobo: number;
      book_kobo: number;
      note: string | null;
      entered_at: string;
    }>(
      who,
      `bank_balances?select=id,as_of,balance_kobo,book_kobo,note,entered_at&outlet_id=eq.${outletId}&order=as_of.desc,id.desc&limit=8`,
    ),
    select<StatementLineRow>(
      who,
      `bank_statement_lines?select=id,line_date,description,amount_kobo,reference,source,payment_clearances(payment_id),statement_line_notes(note),settlements(channel,reference),platform_payouts(platform,utr)&outlet_id=eq.${outletId}&order=line_date.desc,id.desc&limit=100`,
    ),
    select<UnclearedPayment>(
      who,
      `documents?select=id,supplier_id,invoice_no,amount_kobo,business_date,suppliers(name)&outlet_id=eq.${outletId}&doc_type=eq.payment&status=eq.posted&method=eq.bank&order=business_date`,
    ),
    select<{ payment_id: number }>(who, `payment_clearances?select=payment_id`),
    rpc<number>('service', 'account_balance', {
      p_outlet: outletId,
      p_account: '1020',
      p_through: today(),
      p_supplier: null,
    }),
  ]);
  const done = new Set(cleared.map((c) => c.payment_id));
  return { balances, lines, uncleared: payments.filter((p) => !done.has(p.id)), clearedCount: done.size, book };
}

export async function recordBankBalance(who: Who, asOf: string, balance: string, note: string): Promise<ActResult> {
  const k = money(balance);
  if (k === null) return { ok: false, message: `The balance "${balance}" is unclear. Type it as the bank shows it.` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return { ok: false, message: 'Pick the day the balance is for.' };
  try {
    const r = await rpc<{ difference: number }>('service', 'record_bank_balance', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_as_of: asOf,
      p_balance: k,
      p_note: note.trim() || null,
    });
    return {
      ok: true,
      note: r.difference === 0 ? 'Agrees with the books' : 'Differs from the books: it waits for an explanation',
    };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export async function addStatement(who: Who, csv: string): Promise<ActResult> {
  const p = parseStatementCsv(csv);
  if (!p.lines.length)
    return {
      ok: false,
      message: p.unread.length
        ? `No line could be read. First one: “${p.unread[0]}”`
        : 'Paste the statement lines first.',
    };
  try {
    const n = await rpc<number>('service', 'add_statement_lines', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_source: 'csv',
      p_lines: p.lines.map((l) => ({
        date: l.date,
        description: l.description,
        amount_kobo: l.amount,
        reference: l.reference,
      })),
    });
    return {
      ok: true,
      note: `${n} new ${n === 1 ? 'line' : 'lines'} added${p.lines.length - n ? `, ${p.lines.length - n} already there` : ''}${p.unread.length ? `, ${p.unread.length} not read` : ''}.`,
    };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export const matchLine = (who: Who, lineId: number, paymentId: number) =>
  rpc('service', 'match_statement_line', { p_line: lineId, p_payment: paymentId, p_by: who.personId }).then(
    (): ActResult => ({ ok: true }),
    (e): ActResult => ({ ok: false, message: message(e) }),
  );
export const noteLine = (who: Who, lineId: number, note: string) =>
  rpc('service', 'note_statement_line', { p_line: lineId, p_by: who.personId, p_note: note }).then(
    (): ActResult => ({ ok: true }),
    (e): ActResult => ({ ok: false, message: message(e) }),
  );

// ---------------------------------------------------------------- supplier statements and differences

export interface SupplierStatementRow {
  id: number;
  supplier_id: string;
  period_end: string;
  balance_kobo: number;
  ledger_kobo: number;
  note: string | null;
  entered_at: string;
}
export interface ReconItem {
  id: number;
  kind: 'supplier_statement' | 'bank_balance';
  period_end: string;
  title: string;
  difference_kobo: number;
  status: 'open' | 'explained';
  explanation: string | null;
  explained_at: string | null;
}

export const supplierStatements = (personId: string, outletId: string) =>
  select<SupplierStatementRow>(
    { personId },
    `supplier_statements?select=id,supplier_id,period_end,balance_kobo,ledger_kobo,note,entered_at&outlet_id=eq.${outletId}&order=period_end.desc,id.desc&limit=60`,
  );
export const reconItems = (personId: string, outletId: string) =>
  select<ReconItem>(
    { personId },
    `reconciliation_items?select=id,kind,period_end,title,difference_kobo,status,explanation,explained_at&outlet_id=eq.${outletId}&order=status,period_end.desc&limit=100`,
  );

export async function recordSupplierStatement(
  who: Who,
  supplierId: string,
  periodEnd: string,
  balance: string,
  note: string,
): Promise<ActResult> {
  const k = money(balance);
  if (k === null)
    return { ok: false, message: `The balance "${balance}" is unclear. Type it as the statement shows it.` };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(periodEnd)) return { ok: false, message: 'Pick the statement’s last day.' };
  try {
    const r = await rpc<{ difference: number }>('service', 'record_supplier_statement', {
      p_outlet: who.outletId,
      p_by: who.personId,
      p_supplier: supplierId,
      p_period_end: periodEnd,
      p_balance: k,
      p_note: note.trim() || null,
    });
    return {
      ok: true,
      note:
        r.difference === 0
          ? 'Agrees with the ledger'
          : 'Differs from the ledger: explain it before the month is signed',
    };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

export const explainItem = (who: Who, id: number, explanation: string) =>
  rpc('service', 'explain_item', { p_item: id, p_by: who.personId, p_explanation: explanation }).then(
    (): ActResult => ({ ok: true }),
    (e): ActResult => ({ ok: false, message: message(e) }),
  );

// ---------------------------------------------------------------- the month

const lastDay = (month: string) =>
  new Date(Date.parse(`${month}T00:00:00Z`) + 32 * 86_400_000).toISOString().slice(0, 8) + '01';
const monthEnd = (month: string) =>
  new Date(Date.parse(`${lastDay(month)}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
export const monthOf = (asked: string | undefined) =>
  asked && /^\d{4}-\d{2}$/.test(asked) ? `${asked}-01` : `${today().slice(0, 7)}-01`;

/** The month's purchases, from posted entries only: credit bills (accounts payable) and cash buys (the cash counter). */
export async function monthSheet(outletId: string, month: string) {
  const entries = await select<{
    id: number;
    business_date: string;
    memo: string;
    linked_business_date: string | null;
    journal_lines: { account_code: string; debit_kobo: number; credit_kobo: number }[];
  }>(
    'service',
    `journal_entries?select=id,business_date,memo,linked_business_date,journal_lines(account_code,debit_kobo,credit_kobo)&outlet_id=eq.${outletId}&entry_type=eq.purchase&business_date=gte.${month}&business_date=lte.${monthEnd(month)}&order=business_date,id`,
  );
  const reversed = await select<{ reverses_entry_id: number }>(
    'service',
    `journal_entries?select=reverses_entry_id&outlet_id=eq.${outletId}&entry_type=eq.reversal&reverses_entry_id=not.is.null`,
  );
  const gone = new Set(reversed.map((r) => r.reverses_entry_id));
  const rows: PurchaseRow[] = entries
    .filter((e) => !gone.has(e.id))
    .map((e) => {
      const credit = e.journal_lines.find((l) => l.account_code === '2000' && l.credit_kobo > 0);
      const cash = e.journal_lines.find((l) => l.account_code === '1000' && l.credit_kobo > 0);
      const amount = e.journal_lines.filter((l) => l.debit_kobo > 0).reduce((t, l) => t + l.debit_kobo, 0) as Kobo;
      return {
        day: e.business_date,
        description: e.memo.replace(/^Purchase bill, /, ''),
        amount,
        mode: credit || !cash ? 'credit' : 'cash',
        remarks: e.linked_business_date ? `Late, for ${e.linked_business_date.split('-').reverse().join('/')}` : '',
      };
    });
  return purchasesSheet(rows);
}

export async function monthView(personId: string, outletId: string, month: string) {
  const who = { personId };
  const end = monthEnd(month);
  const [gates, [close], sheet, items, selfBills, selfCosts, adjustments, selfOrders, selfRequests] = await Promise.all(
    [
      rpc<{ key: string; ok: boolean; detail: string }[]>('service', 'month_gates', {
        p_outlet: outletId,
        p_month: month,
      }),
      select<{
        accountant_signed_by: string | null;
        accountant_signed_at: string | null;
        owner_signed_by: string | null;
        owner_signed_at: string | null;
        snapshot_id: number | null;
      }>(
        who,
        `month_closes?select=accountant_signed_by,accountant_signed_at,owner_signed_by,owner_signed_at,snapshot_id&outlet_id=eq.${outletId}&month=eq.${month}`,
      ),
      monthSheet(outletId, month),
      select<ReconItem>(
        who,
        `reconciliation_items?select=id,kind,period_end,title,difference_kobo,status,explanation,explained_at&outlet_id=eq.${outletId}&period_end=gte.${month}&period_end=lte.${end}`,
      ),
      select<{
        id: number;
        invoice_no: string | null;
        amount_kobo: number;
        business_date: string;
        suppliers: { name: string } | null;
      }>(
        who,
        `documents?select=id,invoice_no,amount_kobo,business_date,suppliers(name)&outlet_id=eq.${outletId}&self_approved=is.true&business_date=gte.${month}&business_date=lte.${end}`,
      ),
      select<{ id: number; what: string; amount_kobo: number; business_date: string }>(
        who,
        `costs?select=id,what,amount_kobo,business_date&outlet_id=eq.${outletId}&self_approved=is.true&status=eq.posted&business_date=gte.${month}&business_date=lte.${end}`,
      ),
      select<{ id: number; reason: string; business_date: string | null; self_approved: boolean; status: string }>(
        who,
        `adjustment_requests?select=id,reason,business_date,self_approved,status&outlet_id=eq.${outletId}&status=eq.posted&business_date=gte.${month}&business_date=lte.${end}`,
      ),
      select<{ id: number; for_date: string; suppliers: { name: string } | null }>(
        who,
        `orders?select=id,for_date,suppliers(name)&outlet_id=eq.${outletId}&self_approved=is.true&for_date=gte.${month}&for_date=lte.${end}`,
      ),
      select<{ id: number; title: string; created_at: string }>(
        who,
        `requests?select=id,title,created_at&outlet_id=eq.${outletId}&self_approved=is.true&created_at=gte.${month}&created_at=lte.${end}T23:59:59`,
      ),
    ],
  );
  const own = [
    ...selfBills.map((b) => ({
      key: `bill-${b.id}`,
      day: b.business_date,
      what: `Bill ${b.suppliers?.name ?? ''} ${b.invoice_no ?? ''}`.trim(),
      amount: b.amount_kobo as number | null,
    })),
    ...selfCosts.map((c) => ({
      key: `cost-${c.id}`,
      day: c.business_date,
      what: `Cost: ${c.what}`,
      amount: c.amount_kobo as number | null,
    })),
    ...selfOrders.map((o) => ({
      key: `order-${o.id}`,
      day: o.for_date,
      what: `Order: ${o.suppliers?.name ?? ''}`,
      amount: null,
    })),
    ...selfRequests.map((r) => ({
      key: `request-${r.id}`,
      day: r.created_at.slice(0, 10),
      what: `Request: ${r.title}`,
      amount: null,
    })),
  ].sort((a, b) => a.day.localeCompare(b.day));
  return { month, end, gates, close: close ?? null, sheet, items, own, adjustments };
}

export async function signMonth(who: Who, month: string, owner: boolean): Promise<ActResult> {
  let csv: string | null = null,
    sha: string | null = null;
  if (!owner) {
    csv = sheetCsv((await monthSheet(who.outletId, month)).rows);
    sha = await sha256Of(new TextEncoder().encode(csv).buffer as ArrayBuffer);
  }
  try {
    await rpc('service', 'sign_month', {
      p_outlet: who.outletId,
      p_month: month,
      p_by: who.personId,
      p_sheet: csv,
      p_sha256: sha,
    });
    return { ok: true };
  } catch (e) {
    return { ok: false, message: message(e) };
  }
}

/** The sheet as a CSV: the frozen copy once the accountant has signed, otherwise built now from the books. */
export async function sheetFile(
  personId: string,
  outletId: string,
  month: string,
): Promise<{ csv: string; frozen: boolean; sha256: string | null }> {
  const [snap] = await select<{ content: string; sha256: string }>(
    { personId },
    `report_snapshots?select=content,sha256&outlet_id=eq.${outletId}&month=eq.${month}&kind=eq.purchases_sheet&order=id.desc&limit=1`,
  );
  if (snap) return { csv: snap.content, frozen: true, sha256: snap.sha256 };
  return { csv: sheetCsv((await monthSheet(outletId, month)).rows), frozen: false, sha256: null };
}
