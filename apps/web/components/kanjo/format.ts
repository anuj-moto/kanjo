// Dates and times are formatted on the server: Node and browsers disagree on some month names ("Sep"/"Sept").
// Times of day are India time (IST, Asia/Kolkata).

const DATE = new Intl.DateTimeFormat('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const CLOCK = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
  timeZone: 'Asia/Kolkata',
});
const DAY = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Kolkata',
});

/** A business date ("2026-12-07"), as "Mon, 7 Dec". It is a calendar day, not an instant, so it is read as UTC midnight. */
export const longDate = (iso: string) => DATE.format(new Date(`${iso}T00:00:00Z`));
/** The time of an instant in India: "9:30 pm". */
export const clock = (d: Date | string) => CLOCK.format(new Date(d));
/** The day of an instant in India: "Mon, 7 Dec". */
export const dayOf = (d: Date | string) => DAY.format(new Date(d));

/** "Priya (owner)" reads as "Priya": the role is shown beside the name, not inside it. */
export const plainName = (name: string) => name.replace(/\s*\(.*?\)\s*/g, ' ').trim();

export function initials(name: string): string {
  const words = plainName(name).split(/\s+/).filter(Boolean);
  if (words.length > 1) return (words[0]![0]! + words[1]![0]!).toUpperCase();
  const w = words[0] ?? '?';
  return w.length <= 3 && w === w.toUpperCase() ? w : w[0]!.toUpperCase();
}

export const ROLE_LABEL: Record<string, string> = {
  owner: 'Owner',
  accountant: 'Accountant',
  gm: 'GM',
  staff: 'Staff',
};
/** "Staff", or "Staff, service" with the floor duties: ordering and receiving go unsaid, every staff member has them. */
export const roleLabel = (role: string, duties: string[] = []) => {
  const extra = duties.filter((d) => d !== 'receiving' && d !== 'ordering');
  return (ROLE_LABEL[role] ?? role) + (role === 'staff' && extra.length ? `, ${extra.join(', ')}` : '');
};
