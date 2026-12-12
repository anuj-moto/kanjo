import { readPosFile } from './close';
import { rpc, select } from './db';
import { DOCUMENT_TYPES, putDocument } from './storage';

// The POS day-end report by email (Postmark's inbound webhook). The report's text comes from its first readable
// attachment (PDF, text or CSV, read the same way as an upload) or else the email's own text; the attachment is kept.
// The database finds the outlet from the name its POS prints on the report, and dates it to the India (IST) business day.

export interface InboundMail {
  From?: string;
  Subject?: string;
  TextBody?: string;
  Date?: string;
  Attachments?: { Name?: string; Content?: string; ContentType?: string; ContentLength?: number }[];
}
export interface Filed {
  id: number;
  outlet: string | null;
  business_date: string;
  matches: number;
}

const mimeOf = (a: { Name?: string; ContentType?: string }) => {
  const t = (a.ContentType ?? '').split(';')[0]!.trim().toLowerCase();
  if (DOCUMENT_TYPES[t]) return t;
  const ext = (a.Name ?? '').toLowerCase().split('.').pop();
  return ext === 'pdf' ? 'application/pdf' : ext === 'csv' ? 'text/csv' : ext === 'txt' ? 'text/plain' : t;
};

/** Files one stored inbound email as a POS report. Returns where it went. */
export async function fileEmailedReport(inboundId: number, mail: InboundMail, received = new Date()): Promise<Filed> {
  const attachment = (mail.Attachments ?? []).find((a) => a.Content && DOCUMENT_TYPES[mimeOf(a)]);
  let text = mail.TextBody?.trim() ?? '';
  let file: Awaited<ReturnType<typeof putDocument>> | null = null;
  if (attachment) {
    const mime = mimeOf(attachment);
    const bytes = Buffer.from(attachment.Content!, 'base64');
    const read = await readPosFile(new File([new Uint8Array(bytes)], attachment.Name ?? 'report', { type: mime }));
    if (read.ok && read.kind === 'text') text = read.text;
    // Kept even when it can't be read (a scan, a photo): the GM types the figures from it.
    file = await putDocument(
      'inbox',
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
      mime,
    ).catch(() => null);
  }
  return rpc<Filed>('service', 'record_pos_email', {
    p_inbound: inboundId,
    p_received: received.toISOString(),
    p_subject: mail.Subject ?? null,
    p_text: text || null,
    p_file_name: attachment?.Name ?? null,
    p_file: file,
  });
}

export interface EmailedReport {
  id: number;
  received_at: string;
  subject: string | null;
  file_name: string | null;
  raw_text: string | null;
  file: { path: string; mime: string; bytes: number; sha256: string } | null;
}

/** The emailed report waiting for this outlet's day, if any, as this person may see it. */
export async function emailedReport(personId: string, outletId: string, date: string): Promise<EmailedReport | null> {
  const [row] = await select<EmailedReport>(
    { personId },
    `pos_emails?select=id,received_at,subject,file_name,raw_text,file&outlet_id=eq.${outletId}&business_date=eq.${date}&used_at=is.null&order=received_at.desc&limit=1`,
  );
  return row ?? null;
}
