import { describe, expect, it } from 'vitest';
import { allocate, priceOrder } from '../src/modules/orders/pricing.js';

const line = (lineKey: string, price: number) => ({ lineKey, price });
const sum = (xs: { amount: number }[]) => xs.reduce((n, x) => n + x.amount, 0);

describe('priceOrder', () => {
  it('is just the ticket prices with nothing else set', () => {
    const p = priceOrder({ lines: [line('a', 5000), line('b', 5000)] });
    expect(p).toMatchObject({ subtotal: 10000, discount: 0, fees: 0, tax: 0, total: 10000 });
    expect(p.shares).toEqual([
      { lineKey: 'a', amount: 5000 },
      { lineKey: 'b', amount: 5000 },
    ]);
  });

  it('applies a percentage discount to tickets only, then fees and added tax', () => {
    const p = priceOrder({
      lines: [line('a', 5000), line('b', 3000)],
      discount: { kind: 'percent', percentBps: 1000 }, // 10%
      bookingFee: 250,
      tax: { name: 'VAT', rateBps: 1500, inclusive: false },
    });
    // 8000 − 800 + 500 = 7700; VAT 15% = 1155
    expect(p).toMatchObject({
      subtotal: 8000,
      discount: 800,
      fees: 500,
      tax: 1155,
      taxName: 'VAT',
      total: 8855,
    });
    expect(sum(p.shares)).toBe(8855);
    // The dearer ticket carries the larger share.
    expect(p.shares[0]!.amount).toBeGreaterThan(p.shares[1]!.amount);
  });

  it('shows inclusive tax without adding it', () => {
    const p = priceOrder({
      lines: [line('a', 11500)],
      tax: { name: 'VAT', rateBps: 1500, inclusive: true },
    });
    expect(p).toMatchObject({ total: 11500, tax: 1500, taxInclusive: true });
  });

  it('never discounts below zero, and caps fixed discounts at the ticket prices', () => {
    const p = priceOrder({
      lines: [line('a', 2000)],
      discount: { kind: 'amount', amount: 5000 },
      bookingFee: 300,
    });
    // Tickets become free but the fee is still due.
    expect(p).toMatchObject({ subtotal: 2000, discount: 2000, fees: 300, total: 300 });
    expect(p.shares).toEqual([{ lineKey: 'a', amount: 300 }]);
  });

  it('charges no booking fee on free tickets', () => {
    const p = priceOrder({ lines: [line('a', 0), line('b', 1000)], bookingFee: 200 });
    expect(p).toMatchObject({ fees: 200, total: 1200 });
    expect(p.shares).toEqual([
      { lineKey: 'a', amount: 0 },
      { lineKey: 'b', amount: 1200 },
    ]);
  });

  it('shares always add up to the total, whatever the rounding', () => {
    for (let n = 1; n <= 7; n++) {
      const p = priceOrder({
        lines: Array.from({ length: n }, (_, i) => line(`l${i}`, 1000 + i * 333)),
        discount: { kind: 'percent', percentBps: 3333 },
        bookingFee: 99,
        tax: { name: 'GST', rateBps: 875, inclusive: false },
      });
      expect(sum(p.shares)).toBe(p.total);
      expect(p.shares.every((s) => s.amount >= 0)).toBe(true);
    }
  });
});

describe('allocate', () => {
  it('splits exactly, giving leftovers to the largest remainders', () => {
    expect(allocate(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(allocate(10, [3, 1])).toEqual([8, 2]);
    expect(allocate(0, [1, 2])).toEqual([0, 0]);
    expect(allocate(5, [0, 0])).toEqual([3, 2]);
    expect(allocate(7, [])).toEqual([]);
  });
});
