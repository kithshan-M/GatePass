/**
 * How an order's total is built. Every amount is an integer in the currency's
 * minor unit (cents):
 *
 *   ticket prices                     (each ticket's tier price, early bird if it applies)
 *   − discount                        (promo code; on ticket prices only, never below zero)
 *   + booking fees                    (per paid ticket, set by the organizer)
 *   = taxable amount
 *   + tax                             (only when prices exclude tax)
 *   = total
 *
 * The total is then split across the tickets, so a partial refund can return
 * exactly each refunded ticket's share, and the shares always add up to the
 * total (no cent lost or invented by rounding).
 */

export interface TaxSettings {
  /** Shown to buyers, e.g. "VAT". */
  name: string;
  /** Basis points: 1500 = 15%. */
  rateBps: number;
  /** True when ticket prices already include the tax (it's shown, not added). */
  inclusive: boolean;
}

export type Discount = { kind: 'percent'; percentBps: number } | { kind: 'amount'; amount: number };

export interface PricedLine {
  /** Matches the ticket that will be issued, e.g. "seat:front/A-1" or "standing:pit:2". */
  lineKey: string;
  price: number;
}

export interface Pricing {
  subtotal: number;
  discount: number;
  fees: number;
  /** The tax in the total: added on top, or contained in the prices when inclusive. */
  tax: number;
  taxInclusive: boolean;
  taxName: string | null;
  taxRateBps: number;
  total: number;
  /** Each ticket's share of the total, in line order. Sums to `total`. */
  shares: { lineKey: string; amount: number }[];
}

export function priceOrder(input: {
  lines: PricedLine[];
  bookingFee?: number;
  tax?: TaxSettings | null;
  discount?: Discount | null;
}): Pricing {
  const { lines } = input;
  const subtotal = lines.reduce((sum, l) => sum + l.price, 0);

  let discount = 0;
  if (input.discount?.kind === 'percent') {
    discount = Math.floor((subtotal * input.discount.percentBps) / 10_000);
  } else if (input.discount?.kind === 'amount') {
    discount = input.discount.amount;
  }
  discount = Math.max(0, Math.min(discount, subtotal));

  // Free tickets carry no booking fee.
  const paidLines = lines.filter((l) => l.price > 0).length;
  const fees = (input.bookingFee ?? 0) * paidLines;
  const taxable = subtotal - discount + fees;

  const rate = input.tax?.rateBps ?? 0;
  const inclusive = input.tax?.inclusive ?? false;
  let tax = 0;
  if (rate > 0) {
    tax = inclusive
      ? taxable - Math.round((taxable * 10_000) / (10_000 + rate))
      : Math.round((taxable * rate) / 10_000);
  }
  const total = taxable + (inclusive ? 0 : tax);

  // Each ticket's weight: its price after its share of the discount, plus its fee.
  const keep = subtotal > 0 ? (subtotal - discount) / subtotal : 0;
  const weights = lines.map((l) => l.price * keep + (l.price > 0 ? (input.bookingFee ?? 0) : 0));
  const amounts = allocate(total, weights);

  return {
    subtotal,
    discount,
    fees,
    tax,
    taxInclusive: inclusive,
    taxName: rate > 0 ? (input.tax?.name ?? 'Tax') : null,
    taxRateBps: rate,
    total,
    shares: lines.map((l, i) => ({ lineKey: l.lineKey, amount: amounts[i]! })),
  };
}

/**
 * Splits an integer total in proportion to the weights, using the largest
 * remainders for the leftover units, so the parts sum to exactly the total.
 */
export function allocate(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, w) => a + w, 0);
  if (weights.length === 0) return [];
  if (sum <= 0) {
    // Nothing to go by: spread evenly (only reachable when total is 0 in practice).
    return allocate(
      total,
      weights.map(() => 1),
    );
  }
  const exact = weights.map((w) => (total * w) / sum);
  const parts = exact.map(Math.floor);
  let left = total - parts.reduce((a, p) => a + p, 0);
  const byRemainder = exact
    .map((x, i) => ({ i, remainder: x - Math.floor(x) }))
    .sort((a, b) => b.remainder - a.remainder || a.i - b.i);
  for (const { i } of byRemainder) {
    if (left <= 0) break;
    parts[i]!++;
    left--;
  }
  return parts;
}
