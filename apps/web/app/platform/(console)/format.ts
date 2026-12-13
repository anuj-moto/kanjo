import { clock } from '@/components/kanjo/format';

// The console's dates, formatted on the server like the rest of the app's, in India time (IST).

const DATE = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: 'Asia/Kolkata',
});

/** The day of an instant in India, with the year: "7 Dec 2026". */
export const onDate = (at: string) => DATE.format(new Date(at));
/** The day and time of an instant in India: "7 Dec 2026, 9:30 pm". */
export const onDateAt = (at: string) => `${onDate(at)}, ${clock(at)}`;
