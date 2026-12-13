import { formatRupees } from '@kanjo/core';
import { PRODUCT_NAME } from '@/lib/brand';
import { personNames } from '@/server/books';
import { EDITABLE, activePolicy, listPolicies } from '@/server/policy';
import { has, requireViewer, today } from '@/server/session';
import { longDate, plainName } from '@/components/kanjo/format';
import { ListCard, PageHeader, Row, Section } from '@/components/kanjo/primitives';
import { StatusBadge } from '@/components/kanjo/status';
import { ProposeLimits, SignLimits } from './forms';

/** A limit as typed back into a rupee field: whole rupees without decimals, otherwise two decimals; no grouping. */
const rupeeText = (paise: number) => (paise % 100 === 0 ? String(paise / 100) : (paise / 100).toFixed(2));
const show = (unit: string, v: number | undefined) =>
  v === undefined ? 'n/a' : unit === '₹' ? formatRupees(v) : `${v}${unit === '%' ? '%' : ` ${unit}`}`;

/** The money limits every check uses, versioned. A new version applies only once the owner and the accountant have both signed. */
export default async function Limits() {
  const v = await requireViewer((v) => has(v, 'owner', 'accountant'));
  const [current, all] = await Promise.all([activePolicy(v.outlet.id), listPolicies(v.person.id)]);
  const names = await personNames(all.flatMap((p) => p.signed_by));
  const day = today();
  const cur = current as unknown as Record<string, number>;
  // Not yet in force: a signature missing, or signed by both and waiting for its start day.
  const pending = all.filter(
    (p) =>
      p.version !== current.version && p.version !== 'policy-1.0' && (p.signed_by.length < 2 || p.effective_from > day),
  );
  const last = all
    .map((p) => p.version.match(/^policy-(\d+)\.(\d+)$/))
    .filter(Boolean)
    .map((m) => [Number(m![1]), Number(m![2])] as const)
    .sort((a, b) => b[0] - a[0] || b[1] - a[1])[0] ?? [1, 0];
  return (
    <div className="max-w-2xl">
      <PageHeader title="Limits" />
      <Section
        title={`In force: ${current.version}`}
        description={
          current.version === 'policy-1.0' ? `India’s starting limits, set up by ${PRODUCT_NAME}.` : undefined
        }
      >
        <ListCard className="px-4">
          {EDITABLE.map((f) => (
            <Row key={f.key} label={f.label}>
              {show(f.unit, cur[f.key])}
            </Row>
          ))}
        </ListCard>
      </Section>
      {pending.length ? (
        <Section title="Waiting for a signature">
          <ul className="space-y-2.5">
            {pending.map((p) => {
              const mine = p.signed_by.includes(v.signedIn.id);
              return (
                <li key={p.version} className="rounded-2xl bg-card p-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-semibold">
                      {p.version}, from {longDate(p.effective_from)}
                    </span>
                    <StatusBadge tone="wait">
                      Signed by{' '}
                      {p.signed_by
                        .map((s) => (s === v.signedIn.id ? 'you' : plainName(names.get(s) ?? 'someone')))
                        .join(' and ')}
                    </StatusBadge>
                  </div>
                  {p.note ? <p className="text-sm text-muted-foreground">{p.note}</p> : null}
                  <ul className="mt-2 space-y-0.5 text-sm">
                    {EDITABLE.filter((f) => (p.body as Record<string, number>)[f.key] !== cur[f.key]).map((f) => (
                      <li key={f.key}>
                        {f.label}: {show(f.unit, cur[f.key])} →{' '}
                        <span className="font-semibold">{show(f.unit, (p.body as Record<string, number>)[f.key])}</span>
                      </li>
                    ))}
                  </ul>
                  {!mine && !v.readOnly ? <SignLimits version={p.version} /> : null}
                </li>
              );
            })}
          </ul>
        </Section>
      ) : null}
      {!v.readOnly ? (
        <Section title="Propose new limits">
          <ProposeLimits
            today={day}
            nextVersion={`policy-${last[0]}.${last[1] + 1}`}
            fields={EDITABLE.map((f) => ({
              key: f.key,
              label: f.label,
              unit: f.unit,
              value: f.unit === '₹' ? rupeeText(cur[f.key] ?? 0) : String(cur[f.key] ?? ''),
            }))}
          />
        </Section>
      ) : null}
    </div>
  );
}
