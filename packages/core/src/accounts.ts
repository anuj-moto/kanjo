/** Starter chart of accounts (accountant to confirm). Codes follow the 25 Oct reference app. */
export const ACCOUNTS = {
  '1000': { name: 'Cash on hand', kind: 'asset' },
  '1010': { name: 'Card clearing', kind: 'asset' },
  '1020': { name: 'Bank', kind: 'asset' },
  '1100': { name: 'Guest credit', kind: 'asset' },
  '1200': { name: 'Inventory at cost', kind: 'asset' },
  '1300': { name: 'GST input credit', kind: 'asset' },
  '1400': { name: 'Supplier advances', kind: 'asset' },
  '2000': { name: 'Accounts payable', kind: 'liability' },
  '2100': { name: 'Other taxes payable', kind: 'liability' },
  '2200': { name: 'Accrued expenses', kind: 'liability' },
  '2300': { name: 'GST and VAT payable', kind: 'liability' },
  '2400': { name: 'Tips owed to staff', kind: 'liability' },
  '3000': { name: 'Owner capital', kind: 'equity' },
  '3900': { name: 'Retained earnings', kind: 'equity' },
  '4000': { name: 'Food and beverage sales', kind: 'revenue' },
  '4100': { name: 'Service charge income', kind: 'revenue' },
  '4900': { name: 'Sales discounts', kind: 'contra_revenue' },
  '5000': { name: 'Purchases', kind: 'cost_of_sales' },
  '5100': { name: 'Stock change', kind: 'cost_of_sales' },
  '5200': { name: 'Waste and spoilage', kind: 'cost_of_sales' },
  '6100': { name: 'Utilities, gas and fuel', kind: 'expense' },
  '6200': { name: 'Salaries and wages', kind: 'expense' },
  '6300': { name: 'Repairs and maintenance', kind: 'expense' },
  '6400': { name: 'Rent', kind: 'expense' },
  '6500': { name: 'Marketing', kind: 'expense' },
  '6600': { name: 'Transport and logistics', kind: 'expense' },
  '6700': { name: 'Bank and card charges', kind: 'expense' },
  '6800': { name: 'Other operating', kind: 'expense' },
  '6900': { name: 'Cash over and short', kind: 'expense' },
} as const;

export type AccountCode = keyof typeof ACCOUNTS;
export type CostHead = '6100' | '6200' | '6300' | '6400' | '6500' | '6600' | '6700' | '6800';

/** Every line on these accounts must name a supplier, so supplier ledgers always add up to the control account. */
export const NEEDS_SUPPLIER: ReadonlySet<AccountCode> = new Set<AccountCode>(['2000', '1400']);
