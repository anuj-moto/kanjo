import { ACCOUNTS, type CostHead } from './accounts';
import { type Kobo, parseRupees } from './money';

/**
 * A cost typed as one line ("diesel 4800 bank"). Code finds the amount and how it was paid; the head is proposed from
 * the words (Claude can propose one too when reading is on), and the person always sees and can change it.
 */
export const COST_HEADS: { code: CostHead; name: string; words: RegExp }[] = [
  {
    code: '6100',
    name: ACCOUNTS['6100'].name,
    words: /\b(diesel|fuel|petrol|gas|cylinder|electric(ity)?|power|water|generator|utility|utilities)\b/i,
  },
  {
    code: '6200',
    name: ACCOUNTS['6200'].name,
    words: /\b(salar(y|ies)|wages?|staff pay|overtime|casual|payroll|bonus)\b/i,
  },
  {
    code: '6300',
    name: ACCOUNTS['6300'].name,
    words: /\b(repairs?|maintenance|fix(ed|ing)?|technician|plumb(er|ing)|electrician|compressor|servic(e|ing))\b/i,
  },
  { code: '6400', name: ACCOUNTS['6400'].name, words: /\b(rent|lease|landlord)\b/i },
  {
    code: '6500',
    name: ACCOUNTS['6500'].name,
    words: /\b(marketing|advert(s|ising)?|ads?|instagram|flyers?|promo(tion)?|influencer)\b/i,
  },
  {
    code: '6600',
    name: ACCOUNTS['6600'].name,
    words: /\b(transport|logistics|delivery|uber|ola|rickshaw|taxi|dispatch)\b/i,
  },
  {
    code: '6700',
    name: ACCOUNTS['6700'].name,
    words: /\b(bank charges?|card charges?|pos charges?|transfer fees?|sms alert|stamp duty)\b/i,
  },
  {
    code: '6800',
    name: ACCOUNTS['6800'].name,
    words: /\b(cleaning|detergent|stationery|internet|wifi|license|permit|security|pest|laundry|misc(ellaneous)?)\b/i,
  },
];

export type PaidBy = 'bank' | 'cash' | 'accrued';
/** How a recorded cost was paid: a typed one says bank, cash or still owed; a staff spend or a request may say paid from someone's own pocket (owed to staff). */
export type CostPaidBy = PaidBy | 'staff';
export interface CostLine {
  what: string;
  amount: Kobo | null;
  head: CostHead | null;
  paidBy: PaidBy | null;
  problem: string | null;
}

const PAID: [PaidBy, RegExp][] = [
  ['cash', /\b(cash|till|petty)\b/i],
  ['bank', /\b(bank|transfer|trf|card|upi|gpay|neft|imps)\b/i],
  ['accrued', /\b(owed?|owing|unpaid|credit|later|accrued?)\b/i],
];

/** The head a cost's words point to, if exactly one does. */
export function proposeHead(text: string): CostHead | null {
  const hits = COST_HEADS.filter((h) => h.words.test(text)).map((h) => h.code);
  return hits.length === 1 ? hits[0]! : null;
}

/** Reads one line. Exactly one amount must be in it, written as a whole figure ("4800", "4,800", "₹4,800.00"). */
export function parseCostLine(line: string): CostLine {
  const text = line.trim();
  const figures = [...text.matchAll(/(?:^|\s)(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)(?=\s|$)/gi)].map((m) => m[1]!);
  let amount: Kobo | null = null;
  let problem: string | null = null;
  if (figures.length === 0) problem = 'Add the amount, like 4800.';
  else if (figures.length > 1)
    problem = `There are ${figures.length} figures in the line. Keep one amount, and put other numbers in words.`;
  else {
    try {
      amount = parseRupees(figures[0]!);
    } catch {
      problem = `The amount "${figures[0]}" is unclear.`;
    }
  }
  const paidBy = PAID.find(([, re]) => re.test(text))?.[0] ?? null;
  const what = text
    .replace(/(?:^|\s)(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d{1,2})?(?=\s|$)/gi, ' ')
    .replace(/\b(paid|by|via|from|in|with)\b/gi, ' ')
    .replace(new RegExp(PAID.map(([, re]) => re.source).join('|'), 'gi'), ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return {
    what: what ? what[0]!.toUpperCase() + what.slice(1) : '',
    amount,
    head: proposeHead(text),
    paidBy,
    problem: problem ?? (what ? null : 'Say what the cost was for.'),
  };
}
