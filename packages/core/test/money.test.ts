import { describe, expect, it } from 'vitest';
import {
  basisPoints,
  compactRupees,
  divRoundHalfUp,
  formatRupees,
  inr,
  kobo,
  moneyParts,
  parseRupees,
  plainRupees,
  times,
} from '../src';

describe('money', () => {
  it('parses amounts exactly as printed', () => {
    expect(parseRupees('₹1,23,456.50')).toBe(kobo(12_345_650));
    expect(parseRupees('Rs 500')).toBe(inr(500));
    expect(parseRupees('Rs.500')).toBe(inr(500));
    expect(parseRupees('rs. 500')).toBe(inr(500));
    expect(parseRupees('INR 1,234')).toBe(inr(1_234));
    expect(parseRupees('123456')).toBe(inr(123_456));
    expect(parseRupees('123,456.00')).toBe(inr(123_456));
    expect(parseRupees('86 500')).toBe(inr(86_500));
  });
  it('refuses ambiguous amounts instead of guessing', () => {
    for (const bad of ['12.5', '86.500', '86,50', '-5', '', '₹', '8a500'])
      expect(() => parseRupees(bad)).toThrow(/Unclear/);
  });
  it('never holds money as a fraction', () => {
    expect(() => kobo(10.5)).toThrow();
    expect(() => inr(1.5)).toThrow();
  });
  it('rounds half away from zero, the same way everywhere', () => {
    expect(divRoundHalfUp(5, 2)).toBe(3);
    expect(divRoundHalfUp(-5, 2)).toBe(-3);
    expect(divRoundHalfUp(4, 3)).toBe(1);
    expect(times(inr(1_800), 4.5)).toBe(inr(8_100));
    expect(times(kobo(333), 1.5)).toBe(kobo(500)); // 499.5 rounds up
  });
  it('works out ratios in basis points', () => {
    expect(basisPoints(inr(317_200), inr(3_816_000))).toBe(831); // 8.31%
    expect(basisPoints(inr(22_000 - 18_000), inr(18_000))).toBe(2222); // +22.2%
  });
  it('formats rupees with Indian grouping', () => {
    expect(formatRupees(0)).toBe('₹0');
    expect(formatRupees(inr(50))).toBe('₹50');
    expect(formatRupees(inr(100))).toBe('₹100');
    expect(formatRupees(12_345_678)).toBe('₹1,23,456.78');
    expect(formatRupees(kobo(-200_050))).toBe('−₹2,000.50');
    expect(formatRupees(inr(-500))).toBe('−₹500');
    expect(formatRupees(inr(12_345_678))).toBe('₹1,23,45,678');
    expect(formatRupees(inr(1_000))).toBe('₹1,000');
    expect(formatRupees(inr(100_000))).toBe('₹1,00,000');
  });
  it('reads back what it prints', () => {
    for (const minor of [0, 5, 100, 5_000, inr(1_000), inr(123_456), inr(12_345_678), 12_345_650, 12_345_678]) {
      const text = formatRupees(minor).replace('₹', '');
      expect(parseRupees(text)).toBe(kobo(minor));
    }
  });
  it('gives chart axes short labels (K, lakh, crore)', () => {
    expect(compactRupees(inr(999))).toBe('₹999');
    expect(compactRupees(kobo(99_949))).toBe('₹999');
    expect(compactRupees(kobo(99_950))).toBe('₹1K'); // ₹999.50 rounds up into the next tier, as ₹99,999 does
    expect(compactRupees(inr(1_000))).toBe('₹1K');
    expect(compactRupees(inr(12_500))).toBe('₹12.5K');
    expect(compactRupees(inr(99_999))).toBe('₹1L');
    expect(compactRupees(inr(100_000))).toBe('₹1L');
    expect(compactRupees(inr(120_000))).toBe('₹1.2L');
    expect(compactRupees(inr(9_999_999))).toBe('₹1Cr');
    expect(compactRupees(inr(10_000_000))).toBe('₹1Cr');
    expect(compactRupees(inr(34_000_000))).toBe('₹3.4Cr');
  });
  it('splits an amount into the parts <Money> renders', () => {
    expect(moneyParts(12_345_650)).toEqual({ sign: '', symbol: '₹', whole: '1,23,456', fraction: '50' });
    expect(moneyParts(inr(-500))).toEqual({ sign: '−', symbol: '₹', whole: '500', fraction: '' });
    expect(moneyParts(0)).toEqual({ sign: '', symbol: '₹', whole: '0', fraction: '' });
  });
  it('writes an amount as a person types it, which reads back to the same paise', () => {
    expect(plainRupees(4550)).toBe('45.50');
    expect(plainRupees(inr(4_80_000))).toBe('4,80,000');
    expect(plainRupees(12_345_605)).toBe('1,23,456.05');
    for (const k of [4550, 5, inr(4_80_000), 12_345_605]) expect(parseRupees(plainRupees(k))).toBe(k);
  });
});
