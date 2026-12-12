import { DbError, rpc, select } from './db';
import { today as businessToday } from './dates';

// What each person is told: rows the database writes as things happen (an order approved, a delivery missed, a bill
// waiting), plus the owner's payment reminders, worked out fresh each time so they last until the bill is paid.

export interface Notice {
  id: number | string;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  created_at: string;
  read_at: string | null;
}

export const notices = (personId: string, outletId: string, limit = 50) =>
  select<Notice>(
    { personId },
    `notifications?select=id,kind,title,body,link,created_at,read_at&outlet_id=eq.${outletId}&order=created_at.desc,id.desc&limit=${limit}`,
  );

export async function unreadCount(personId: string, outletId: string) {
  const rows = await select<{ id: number }>(
    { personId },
    `notifications?select=id&outlet_id=eq.${outletId}&read_at=is.null&limit=100`,
  );
  return rows.length;
}

export async function markRead(personId: string, ids?: number[]) {
  try {
    await rpc('service', 'read_notifications', { p_person: personId, p_ids: ids ?? null });
  } catch (e) {
    if (!(e instanceof DbError)) throw e;
  }
}

const addDays = (iso: string, n: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export interface DueAlert {
  documentId: number;
  supplier: string;
  invoiceNo: string | null;
  outstanding: number;
  dueDate: string;
  when: 'overdue' | 'today' | 'tomorrow';
}
/** Bills due tomorrow, today or already overdue and not fully paid: the owner's reminders, until they clear them. */
export async function dueAlerts(personId: string, outletId: string): Promise<DueAlert[]> {
  const today = businessToday();
  const rows = await select<{
    document_id: number;
    supplier_id: string;
    invoice_no: string | null;
    amount_kobo: number;
    paid_kobo: number;
    due_date: string | null;
  }>(
    { personId },
    `bill_dues?select=document_id,supplier_id,invoice_no,amount_kobo,paid_kobo,due_date&outlet_id=eq.${outletId}&due_date=lte.${addDays(today, 1)}&order=due_date`,
  );
  const open = rows.filter((r) => r.amount_kobo > r.paid_kobo && r.due_date);
  if (!open.length) return [];
  const sups = await select<{ id: string; name: string }>(
    { personId },
    `suppliers?select=id,name&id=in.(${[...new Set(open.map((r) => r.supplier_id))].join(',')})`,
  );
  return open.map((r) => ({
    documentId: r.document_id,
    supplier: sups.find((s) => s.id === r.supplier_id)?.name ?? 'Supplier',
    invoiceNo: r.invoice_no,
    outstanding: r.amount_kobo - r.paid_kobo,
    dueDate: r.due_date!,
    when: r.due_date! < today ? 'overdue' : r.due_date === today ? 'today' : 'tomorrow',
  }));
}
