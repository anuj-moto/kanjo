import { formatRupees } from '@kanjo/core';
import type { PlatformEvent } from '@/server/platform/businesses';

// The console's changes to a business, in words. The database names each change and keeps its details; a change this
// list doesn't know yet still reads sensibly from its own name. Ids, and anything about a PIN, are never shown.

const SOURCE: Record<string, string> = { pos_report: 'Another POS', tables: 'Tables on the floor' };
const LABEL: Record<string, string> = {
  name: 'Name',
  legal_name: 'Legal name',
  gstin: 'GSTIN',
  address: 'Address',
  state: 'State',
  gst_rate_bp: 'GST',
  service_charge_bp: 'Service charge',
  discount_limit_kobo: 'Discount limit',
  reason: 'Reason',
  status: 'Status',
  sales_source: 'Sales source',
  key: 'Setting',
  value: 'To',
  outlet_name: 'Outlet',
  owner_name: 'Owner',
  owner_phone: 'Owner’s phone',
};
const HIDDEN =
  /^(platform|id|by|actor|business|business_id|outlet|outlet_id|person|person_id|owner|owner_id)$|pin|hash|token|secret|password/i;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const humanize = (s: string) => {
  const t = s
    .replace(/^platform_/, '')
    .replace(/_/g, ' ')
    .trim();
  return t ? t[0]!.toUpperCase() + t.slice(1) : 'Change';
};

const TITLES: [RegExp, string][] = [
  [/outlet.*(add|creat|new)|(add|creat|new).*outlet/, 'Outlet added'],
  [/outlet.*(setting|source)|sales_source/, 'Outlet setting changed'],
  [/pin/, 'New temporary PIN for an owner'],
  [/suspend/, 'Suspended'],
  [/reactivat/, 'Reactivated'],
  [/settings/, 'Settings changed'],
  [/creat|new_business/, 'Business set up'],
];

function valueText(key: string, v: unknown): string | null {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (typeof v === 'number')
    return key.endsWith('_bp') ? `${v / 100}%` : key.endsWith('_kobo') ? formatRupees(v) : String(v);
  if (typeof v !== 'string' || ID.test(v)) return null;
  if (key === 'key') return LABEL[v] ?? humanize(v);
  if (SOURCE[v]) return SOURCE[v]!;
  if (key === 'status') return v === 'suspended' ? 'Suspended' : v === 'active' ? 'Active' : v;
  return v.length > 80 ? `${v.slice(0, 79)}…` : v;
}

/** "Settings changed" and "GST: 18% · State: Karnataka": what happened, and up to five details. */
export function describe(e: PlatformEvent): { title: string; details: string } {
  const action = e.action.toLowerCase();
  const title = /status/.test(action)
    ? e.detail.status === 'suspended'
      ? 'Suspended'
      : e.detail.status === 'active'
        ? 'Reactivated'
        : 'Status changed'
    : (TITLES.find(([pattern]) => pattern.test(action))?.[1] ?? humanize(action));
  const parts: string[] = [];
  const visit = (o: Record<string, unknown>, nested: boolean) => {
    for (const [k, v] of Object.entries(o)) {
      if (parts.length >= 5 || HIDDEN.test(k)) continue;
      if (v && typeof v === 'object') {
        if (!nested && !Array.isArray(v)) visit(v as Record<string, unknown>, true);
        continue;
      }
      const text = valueText(k, v);
      if (text) parts.push(`${LABEL[k] ?? humanize(k)}: ${text}`);
    }
  };
  visit(e.detail, false);
  return { title, details: parts.join(' · ') };
}
