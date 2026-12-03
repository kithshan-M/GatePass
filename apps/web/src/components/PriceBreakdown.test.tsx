import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { PriceBreakdown } from './PriceBreakdown';

afterEach(cleanup);

const base = {
  subtotal: 10000,
  discount: 0,
  fees: 0,
  tax: 0,
  taxInclusive: false,
  taxName: null,
  taxRateBps: 0,
};

describe('PriceBreakdown', () => {
  it('lists discount, fees and added tax before the total', () => {
    render(
      <PriceBreakdown
        pricing={{
          ...base,
          discount: 1000,
          fees: 500,
          tax: 1425,
          taxName: 'VAT',
          taxRateBps: 1500,
        }}
        total={10925}
        currency="USD"
        promoCode="EARLY10"
        ticketCount={2}
      />,
    );
    const text = document.querySelector('.price-breakdown')!.textContent!;
    expect(text).toContain('2 tickets$100');
    expect(text).toContain('Discount (EARLY10)−$10');
    expect(text).toContain('Booking fees$5');
    expect(text).toContain('VAT (15%)$14.25');
    expect(text).toContain('Total$109.25');
  });

  it('shows inclusive tax as a note, not a line that adds up', () => {
    render(
      <PriceBreakdown
        pricing={{ ...base, tax: 1304, taxInclusive: true, taxName: 'VAT', taxRateBps: 1500 }}
        total={10000}
        currency="USD"
        ticketCount={1}
      />,
    );
    expect(screen.getByText('Includes $13.04 VAT (15%)')).toBeTruthy();
    expect(screen.queryByText('VAT (15%)')).toBeNull();
  });
});
