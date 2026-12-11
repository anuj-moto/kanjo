import { type Kobo, inr } from './money';

/** Limits the owner and the accountant sign off. Every check result records this version. */
export interface Policy {
  version: string;
  unitPriceTolerancePct: number;   // above this: exception
  ownerApprovalPricePct: number;   // above this: the owner approves
  orderTotalTolerancePct: number;  // bill vs approved order
  noOrderLimit: Kobo;              // unordered buys above this need the owner
  maxBillAgeDays: number;
  lineRounding: Kobo;              // qty × price may differ from the printed line by this much
  cashTolerance: Kobo;             // posts with a note
  cashGmLimit: Kobo;               // above tolerance and up to this: GM explains; beyond: the owner
  duplicateWindowMinutes: number;
  cutoffHour: number;         // before this hour, entries belong to the previous business day
  lockHour: number;           // the next day at this hour, the business day locks
  majorAmount: Kobo;          // at or above this a request or a spend goes to the owner; the GM sends it on with a note
}

export const DEFAULT_POLICY: Policy = {
  version: 'policy-1.0',
  unitPriceTolerancePct: 10,
  ownerApprovalPricePct: 15,
  orderTotalTolerancePct: 5,
  noOrderLimit: inr(25_000),
  maxBillAgeDays: 7,
  lineRounding: inr(1),
  cashTolerance: inr(500),
  cashGmLimit: inr(2_000),
  duplicateWindowMinutes: 10,
  cutoffHour: 6,
  lockHour: 11,
  majorAmount: inr(5_000),
};

/** A request's actual cost more than this share over its estimate goes to the owner before it posts (the database's over_estimate). */
export const OVER_ESTIMATE_PCT = 20;
export const overEstimate = (actual: Kobo, estimate: Kobo | null): boolean => estimate !== null && actual * 100 > estimate * (100 + OVER_ESTIMATE_PCT);
