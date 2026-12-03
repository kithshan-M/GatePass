import type { OrderPricing } from '../api/types';
import { formatMoney } from '../lib/money';

/**
 * Tickets − discount + booking fees (+ tax) = total, one line each, so buyers
 * see exactly what they pay for before paying, and on their order after.
 */
export function PriceBreakdown({
  pricing,
  total,
  currency,
  promoCode,
  ticketCount,
}: {
  pricing: OrderPricing;
  total: number;
  currency: string;
  promoCode?: string | null;
  ticketCount: number;
}) {
  const money = (amount: number) => formatMoney(amount, currency);
  const rate = `${(pricing.taxRateBps / 100).toLocaleString()}%`;
  return (
    <dl className="price-breakdown">
      <dt>
        {ticketCount} {ticketCount === 1 ? 'ticket' : 'tickets'}
      </dt>
      <dd>{money(pricing.subtotal)}</dd>
      {pricing.discount > 0 && (
        <>
          <dt>Discount{promoCode ? ` (${promoCode})` : ''}</dt>
          <dd>−{money(pricing.discount)}</dd>
        </>
      )}
      {pricing.fees > 0 && (
        <>
          <dt>Booking fees</dt>
          <dd>{money(pricing.fees)}</dd>
        </>
      )}
      {pricing.tax > 0 && !pricing.taxInclusive && (
        <>
          <dt>
            {pricing.taxName} ({rate})
          </dt>
          <dd>{money(pricing.tax)}</dd>
        </>
      )}
      <dt className="price-breakdown__total">Total</dt>
      <dd className="price-breakdown__total">{money(total)}</dd>
      {pricing.tax > 0 && pricing.taxInclusive && (
        <dd className="price-breakdown__note muted small">
          Includes {money(pricing.tax)} {pricing.taxName} ({rate})
        </dd>
      )}
    </dl>
  );
}
