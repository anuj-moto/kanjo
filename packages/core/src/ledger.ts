import { type Entry, assertBalanced } from './posting';
import { type AccountCode } from './accounts';
import { type Kobo, kobo, sum } from './money';
import { acceptsEntries } from './days';
import { DEFAULT_POLICY, type Policy } from './policy';

/**
 * An in-memory ledger with the same rules as the database. Used by tests, the September replay
 * and the parallel-run diff, so the code and the database can be checked against each other.
 */
export class Ledger {
  readonly entries: (Entry & { id: number })[] = [];
  private byKey = new Map<string, number>();
  private unlocks = new Map<string, Date>();

  constructor(
    private clock: () => Date = () => new Date(),
    private policy: Policy = DEFAULT_POLICY,
  ) {}

  post(e: Entry): number {
    const existing = this.byKey.get(e.idempotencyKey);
    if (existing !== undefined) return existing; // the same request twice gives the same result
    assertBalanced(e);
    if (
      !acceptsEntries(
        e.businessDate,
        this.clock(),
        { unlockedUntil: this.unlocks.get(e.businessDate) ?? null },
        this.policy,
      )
    ) {
      throw new Error(`Business day ${e.businessDate} is locked; post to today and link it`);
    }
    for (const l of e.lines) {
      if (l.account === '2000' && l.debit > 0) {
        const owed = this.supplierBalance(l.supplierId!);
        if (l.debit > owed) throw new Error(`Payable is ${owed} kobo; ${l.debit} would overpay`);
      }
    }
    const id = this.entries.length + 1;
    this.entries.push({ ...e, id });
    this.byKey.set(e.idempotencyKey, id);
    return id;
  }

  unlock(businessDate: string, until: Date) {
    this.unlocks.set(businessDate, until);
  }

  /** Debit-positive balance of an account. */
  balance(account: AccountCode): Kobo {
    return sum(
      this.entries.flatMap((e) => e.lines.filter((l) => l.account === account).map((l) => kobo(l.debit - l.credit))),
    );
  }

  /** What the business owes one supplier (credit-positive on accounts payable). */
  supplierBalance(supplierId: string): Kobo {
    return sum(
      this.entries.flatMap((e) =>
        e.lines.filter((l) => l.account === '2000' && l.supplierId === supplierId).map((l) => kobo(l.credit - l.debit)),
      ),
    );
  }

  supplierIds(): string[] {
    return [
      ...new Set(this.entries.flatMap((e) => e.lines.filter((l) => l.account === '2000').map((l) => l.supplierId!))),
    ];
  }

  payablesControl(): Kobo {
    return kobo(-this.balance('2000'));
  }
  supplierLedgersTotal(): Kobo {
    return sum(this.supplierIds().map((s) => this.supplierBalance(s)));
  }

  totals(): { debits: Kobo; credits: Kobo } {
    const lines = this.entries.flatMap((e) => e.lines);
    return { debits: sum(lines.map((l) => l.debit)), credits: sum(lines.map((l) => l.credit)) };
  }

  entriesOn(businessDate: string, type?: Entry['type']) {
    return this.entries.filter((e) => e.businessDate === businessDate && (!type || e.type === type));
  }
}
