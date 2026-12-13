import type { Tone } from './status';

/** Where a spend or a request cost stands, in words, for whoever handed it in and for whoever decides it. */
export function spendStatus(
  c: { status: 'proposed' | 'posted' | 'rejected'; waits_for: 'gm' | 'owner'; paid_by: string },
  repaid: { paid_from: 'cash' | 'bank' } | undefined,
  noGm = false,
): { tone: Tone; label: string } {
  if (c.status === 'rejected') return { tone: 'stop', label: 'Not approved' };
  if (c.status === 'proposed')
    return { tone: 'wait', label: c.waits_for === 'owner' || noGm ? 'Waiting for the owner' : 'Waiting for the GM' };
  if (c.paid_by !== 'staff') return { tone: 'ok', label: 'Posted' };
  if (repaid)
    return { tone: 'ok', label: repaid.paid_from === 'cash' ? 'Paid back from the cash counter' : 'Paid back by bank' };
  return { tone: 'info', label: 'Approved, owed back' };
}
