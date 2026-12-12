import { describe, expect, it } from 'vitest';
import { blocks, inline } from '../lib/answer';
import { matches } from '../lib/search';

// Ask Kanjō's answers are drawn from plain text: these check that the structure comes through and that nothing in an
// answer can become a link or an image.

describe('an answer', () => {
  it('becomes paragraphs and lists', () => {
    const b = blocks(
      'You owe three suppliers.\n\n- City Beverages ₹1,20,000\n- Konkan Coast Seafood ₹80,500.50\n\n1. Pay City Beverages\n2. Then Konkan\nThat clears the week.',
    );
    expect(b.map((x) => x.kind)).toEqual(['p', 'ul', 'ol', 'p']);
    expect(b[1]).toMatchObject({
      kind: 'ul',
      items: [
        [{ text: 'City Beverages ' }, { text: '₹1,20,000', money: true }],
        [{ text: 'Konkan Coast Seafood ' }, { text: '₹80,500.50', money: true }],
      ],
    });
  });

  it('keeps bold and marks rupee amounts, including negative ones and lakhs', () => {
    expect(inline('Profit was **₹12,00,000**, cash −₹4,500 short')).toEqual([
      { text: 'Profit was ' },
      { text: '₹12,00,000', bold: true, money: true },
      { text: ', cash ' },
      { text: '−₹4,500', money: true },
      { text: ' short' },
    ]);
    expect(inline('Sales were ₹1.2 lakh')).toEqual([{ text: 'Sales were ' }, { text: '₹1.2 lakh', money: true }]);
  });

  it('never carries a link or an image address', () => {
    const text = blocks(
      'See [the report](https://evil.example/x?d=secret) and ![chart](https://evil.example/p.png) or `code`.',
    )
      .flatMap((x) => (x.kind === 'p' ? x.parts : x.items.flat()))
      .map((p) => p.text)
      .join('');
    expect(text).toBe('See the report and chart or code.');
    expect(text).not.toContain('evil.example');
  });

  it('turns a heading into a bold line and drops table rules', () => {
    expect(blocks('## This week\n|---|---|')).toEqual([{ kind: 'p', parts: [{ text: 'This week', bold: true }] }]);
  });
});

describe('search', () => {
  it('ignores case and accents and wants every word', () => {
    expect(matches('konkan', 'Kônkan Coast Seafood')).toBe(true);
    expect(matches('fresh veg', 'Fresh Farm Vegetables')).toBe(true);
    expect(matches('fresh fish', 'Fresh Farm Vegetables')).toBe(false);
    expect(matches('  ', 'anything')).toBe(true);
  });
});
