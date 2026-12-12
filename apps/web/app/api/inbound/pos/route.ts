import { env, list } from '../../../../lib/env';
import { insertOnce } from '../../../../lib/db';
import { sha256Hex } from '../../../../lib/crypto';
import { basicAuthOk, senderAllowed } from '../../../../lib/inbound';
import { select } from '../../../../server/db';
import { fileEmailedReport, type InboundMail } from '../../../../server/pos-email';

export const runtime = 'nodejs';

/**
 * Postmark posts the forwarded POS day-end report here. Nothing else is read from any inbox. The email is kept once;
 * then it is filed at the outlet whose POS name it carries, for the GM to check on Close the day. A resend of an email
 * that was kept but not filed (say the file store was down) is filed then, so Postmark's retry heals it.
 */
export async function POST(req: Request): Promise<Response> {
  if (!basicAuthOk(req.headers.get('authorization'), env('POSTMARK_INBOUND_USER'), env('POSTMARK_INBOUND_PASSWORD'))) {
    return new Response('unauthorised', { status: 401 });
  }
  const raw = await req.text();
  const mail = JSON.parse(raw) as InboundMail;
  const from = mail.From ?? '';
  if (!senderAllowed(from, list('POS_REPORT_SENDERS'))) return new Response('ignored: sender not on the list'); // 200, so Postmark does not retry
  const sha256 = await sha256Hex(raw);
  const stored = await insertOnce('inbound_emails', {
    sender: from,
    subject: mail.Subject ?? null,
    sha256,
    raw: JSON.parse(raw),
  });
  if (stored) await insertOnce('connection_tests', { source: 'email', note: mail.Subject ?? 'POS report' });
  // One email files once: the link comes back as the filed row, or null while it isn't filed.
  const [kept] = await select<{ id: number; pos_emails: { id: number } | null }>(
    'service',
    `inbound_emails?select=id,pos_emails(id)&sha256=eq.${sha256}`,
  );
  if (kept && !kept.pos_emails) {
    const filed = await fileEmailedReport(kept.id, mail);
    return new Response(filed.outlet ? 'stored and filed' : 'stored: no outlet named on it');
  }
  return new Response(stored ? 'stored' : 'already stored');
}
