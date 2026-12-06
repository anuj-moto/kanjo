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
};
