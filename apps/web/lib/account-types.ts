// The account types someone picks when they sign in, and the screen each one opens on. Picking one never gives access:
// after the PIN is right, the server checks the person really holds that role before letting them in.

export const ACCOUNT_TYPES = ['owner', 'gm', 'accountant', 'staff'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

export const ACCOUNT_LABEL: Record<AccountType, string> = { owner: 'Owner', gm: 'Manager', accountant: 'Accountant', staff: 'Staff' };

/** Where each type's day starts: the same screens the app's own landing sends each role to. */
export const ACCOUNT_HOME: Record<AccountType, string> = { owner: '/today', gm: '/today', accountant: '/ledgers', staff: '/home' };

export const isAccountType = (v: unknown): v is AccountType => typeof v === 'string' && (ACCOUNT_TYPES as readonly string[]).includes(v);
