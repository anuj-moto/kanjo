import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import { readOrder, splitGroups, type OrderFields } from '../src';

const fake = (respond: () => unknown) => ({ messages: { parse: async () => respond() } }) as unknown as Anthropic;
const known = [
  { supplierId: 'veg', name: 'Fresh Farm Vegetables' },
  { supplierId: 'fish', name: 'Konkan Coast Seafood' },
];
const sorted: OrderFields = {
  groups: [
    {
      supplier_name: 'Fresh vegetables',
      items: [
        { item: 'Tomatoes (crate)', qty: '4', status: 'read' },
        { item: 'Capsicum (kg)', qty: '', status: 'unclear' },
      ],
    },
    { supplier_name: 'Konkan', items: [{ item: 'Pomfret (kg)', qty: '8', status: 'read' }] },
    { supplier_name: '', items: [{ item: 'Basmati rice (bag)', qty: '2', status: 'read' }] },
  ],
};

describe('splitting a chef’s order', () => {
  it('reads the message into groups, matched to suppliers by code', async () => {
    const r = await readOrder(
      'fresh vegetables 4 crates tomatoes, capsicum; konkan pomfret 8kg; 2 bags basmati',
      fake(() => ({ model: 'claude-haiku-5-5', stop_reason: 'end_turn', parsed_output: sorted })),
    );
    expect(r.outcome).toBe('ok');
    const g = splitGroups(r.fields, known);
    expect(g.map((x) => x.supplierId)).toEqual(['veg', 'fish', null]);
    expect(g[0]!.items[1]).toEqual({ item: 'Capsicum (kg)', qty: '', unclear: true });
  });
  it('a refusal or an outage leaves the chef to type it, and never invents an order', async () => {
    expect(
      (
        await readOrder(
          'x',
          fake(() => ({ model: 'm', stop_reason: 'refusal' })),
        )
      ).outcome,
    ).toBe('refused');
    await expect(
      readOrder(
        'x',
        fake(() => {
          throw new Anthropic.APIConnectionError({ message: 'down' });
        }),
      ),
    ).rejects.toMatchObject({ kind: 'unavailable' });
    expect(splitGroups(null, known)).toEqual([]);
  });
});
