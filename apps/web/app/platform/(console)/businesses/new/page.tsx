import { PageHeader } from '@/components/kanjo/primitives';
import { GST_RATES, SAMPLE_GSTIN, STATES } from '@/server/platform/rules';
import { requirePlatformAdmin } from '@/server/platform/session';
import { NewBusinessForm } from './new-business-form';

export const metadata = { title: 'New business' };

/** A new business: its settings, its first outlet and its owner, who gets a temporary PIN to pass on. */
export default async function NewBusiness() {
  await requirePlatformAdmin();
  return (
    <div className="max-w-2xl">
      <PageHeader title="New business" back={{ href: '/platform', label: 'Businesses' }} />
      <NewBusinessForm
        states={STATES.map((s) => s.name)}
        sampleGstin={SAMPLE_GSTIN}
        rates={GST_RATES.map((r) => ({ value: String(r.bp), label: r.label, note: r.note }))}
      />
    </div>
  );
}
