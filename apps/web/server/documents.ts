import { select } from './db';

// "My bills": every bill a person handed in, read as them, with where it stands.

export interface MyBill {
  id: number;
  status: 'draft' | 'exception' | 'posted' | 'rejected' | 'reversed';
  supplier_id: string | null;
  printed_supplier: string | null;
  invoice_no: string | null;
  amount_kobo: number | null;
  blind_total_kobo: number | null;
  business_date: string | null;
  created_at: string;
  submitted_at: string | null;
  mode: 'credit' | 'cash' | null;
  entry_id: number | null;
  self_approved: boolean;
  exceptions: {
    assigned_role: 'gm' | 'owner';
    status: string;
    resolution: string | null;
    note: string | null;
    reasons: string[];
  }[];
}

export const myBills = (personId: string, outletId: string) =>
  select<MyBill>(
    { personId },
    'documents?select=id,status,supplier_id,printed_supplier,invoice_no,amount_kobo,blind_total_kobo,business_date,created_at,submitted_at,mode,entry_id,self_approved,' +
      `exceptions(assigned_role,status,resolution,note,reasons)&created_by=eq.${personId}&outlet_id=eq.${outletId}&doc_type=eq.bill&order=created_at.desc`,
  );

/** Photos of a bill this person may see. */
export const billPhotos = (personId: string, documentId: number) =>
  select<{ id: number; kind: string }>({ personId }, `evidence?select=id,kind&document_id=eq.${documentId}&order=id`);
