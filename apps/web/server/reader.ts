import { BILL_PROMPTS, ReaderError, isReadable, readBill, readerEnabled } from '@kanjo/reader';
import { insert, rpc, select } from './db';
import { getEvidence } from './storage';

// Both readings of a bill photo start as soon as it is stored, in the background, and are saved as they arrive.
// The reveal step then joins the reads already running instead of starting new ones; a stored reading is never bought twice.

const running = new Map<number, Promise<void>>();

export function ensureReads(evidenceId: number): Promise<void> {
  if (!readerEnabled()) return Promise.resolve();
  const already = running.get(evidenceId);
  if (already) return already;
  const job = (async () => {
    const [photo] = await select<{ storage_path: string; mime: string }>(
      'service',
      `evidence?select=storage_path,mime&id=eq.${evidenceId}`,
    );
    if (!photo || !isReadable(photo.mime)) return;
    const have = await select<{ read_no: number; prompt_version: string }>(
      'service',
      `extractions?select=read_no,prompt_version&evidence_id=eq.${evidenceId}&task=eq.bill_read`,
    );
    const missing = ([1, 2] as const).filter(
      (n) => !have.some((h) => h.read_no === n && h.prompt_version === BILL_PROMPTS[n].version),
    );
    if (!missing.length) return;
    const base64 = Buffer.from(await getEvidence(photo.storage_path)).toString('base64');
    await Promise.all(
      missing.map(async (n) => {
        try {
          const r = await readBill({ base64, mediaType: photo.mime }, n);
          await rpc('service', 'record_extraction', {
            p_evidence: evidenceId,
            p_task: 'bill_read',
            p_read_no: n,
            p_model: r.model,
            p_prompt: r.promptVersion,
            p_schema: r.schemaVersion,
            p_outcome: r.outcome,
            p_fields: r.fields,
            p_usage: r.usage,
          });
        } catch (e) {
          // A failed call isn't a reading. Note it, so a refused key or an outage shows up, and the person types instead.
          const kind = e instanceof ReaderError ? e.kind : 'failed';
          await insert('service', 'audit_log', {
            action: 'reader_failed',
            detail: { evidence_id: evidenceId, read_no: n, kind, message: (e as Error).message },
          }).catch(() => {});
        }
      }),
    );
  })().finally(() => running.delete(evidenceId));
  running.set(evidenceId, job);
  return job;
}
