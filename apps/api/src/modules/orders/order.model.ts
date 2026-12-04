import { randomInt } from 'node:crypto';
import { Schema, Types, model, type HydratedDocument } from 'mongoose';
import { tenantScoped } from '../../lib/tenantScope.js';
import { allocate, type Pricing } from './pricing.js';

/**
 *   pending_payment ──paid──▶ paid ──organizer refund or event cancelled──▶ refunded
 *        │  └─expiry──▶ expired ─┐
 *        └──buyer──▶ cancelled ──┤ a payment that succeeds anyway still
 *                                │ completes the order if the seats are free,
 *                                ▼ otherwise it is refunded:
 *                              failed
 *
 * Every transition is a conditional update on the current status, so a
 * duplicate webhook or a race between expiry and payment can't apply twice.
 */
export const ORDER_STATUSES = [
  'pending_payment',
  'paid',
  'expired',
  'cancelled',
  'failed',
  'refunded',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export interface SeatItem {
  kind: 'seat';
  seatId: string;
  sectionId: string;
  section: string;
  row: string;
  number: number;
  tierId: string | null;
  tierName: string | null;
  price: number;
}

export interface StandingItem {
  kind: 'standing';
  sectionId: string;
  section: string;
  quantity: number;
  tierId: string | null;
  tierName: string | null;
  unitPrice: number;
  price: number;
}

export type OrderItem = SeatItem | StandingItem;

export interface Order {
  orgId: Types.ObjectId;
  eventId: Types.ObjectId;
  userId: Types.ObjectId;
  /** Short reference for people, e.g. "GP-7KQ2M9XD". */
  reference: string;
  status: OrderStatus;
  /** What was bought and at what price, frozen at checkout. */
  items: OrderItem[];
  ticketCount: number;
  total: number;
  currency: string;
  /** Event details at checkout, for order lists. */
  event: { title: string; startsAt: Date; venue: string; timezone: string };
  payment: {
    provider: 'stripe' | 'payhere' | 'simulated' | 'none';
    intentId?: string;
    /** The provider's id for the payment, when it isn't the intent (PayHere's payment_id). */
    paymentId?: string;
    /** The payer's bank reversed the payment (PayHere chargeback): needs a person to look. */
    chargedBackAt?: Date;
    clientSecret?: string;
    lastError?: string;
    /** The organizer's payout account that receives the money (destination charge). */
    destination?: string;
    /** The platform's cut, in minor units, kept from the organizer's share. */
    platformFee?: number;
  };
  /** Sent by the client; retrying a checkout with the same key returns the same order. */
  idempotencyKey: string;
  /** Unpaid orders expire with the seat hold. */
  expiresAt: Date;
  paidAt: Date | null;
  failureReason: string | null;
  refundedAt: Date | null;
  /** Why the organizer refunded, shown to the buyer. */
  refundReason: string | null;
  /**
   * Set while a refund is in progress, so two refunds of one order can't run
   * at once. A claim older than a few minutes is treated as abandoned.
   */
  refundClaimedAt: Date | null;
  /** Set once tickets exist for every item; null on paid orders means issuing is still due. */
  ticketsIssuedAt: Date | null;
  /** When the tickets email was first sent. */
  ticketsEmailedAt: Date | null;
  /** How the total was built (see pricing.ts). Missing on orders from before it existed. */
  pricing?: Omit<Pricing, 'total' | 'shares'>;
  /** Each ticket's share of the total, so partial refunds return exactly that. */
  shares?: { lineKey: string; amount: number }[];
  /** The promo code used. `released` once an unpaid order gave its use back. */
  promo?: { promoId: Types.ObjectId; code: string; released: boolean } | null;
  /** Every refund, partial or full, in order. */
  refunds?: OrderRefund[];
  /** Sum of `refunds`. Equals `total` once the order is fully refunded. */
  refundedAmount?: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface OrderRefund {
  /** Stable for a given set of tickets, so a retried refund can't pay out twice. */
  id: string;
  amount: number;
  lineKeys: string[];
  reason: string;
  createdAt: Date;
}

const orderSchema = new Schema<Order>(
  {
    eventId: { type: Schema.Types.ObjectId, ref: 'Event', required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    reference: { type: String, required: true, unique: true },
    status: { type: String, enum: ORDER_STATUSES, required: true, default: 'pending_payment' },
    // A frozen snapshot, validated when it is built at checkout.
    items: { type: Schema.Types.Mixed, required: true },
    ticketCount: { type: Number, required: true },
    total: { type: Number, required: true, min: 0 },
    currency: { type: String, required: true },
    event: {
      title: { type: String, required: true },
      startsAt: { type: Date, required: true },
      venue: { type: String, required: true },
      timezone: { type: String, required: true },
    },
    payment: {
      provider: {
        type: String,
        enum: ['stripe', 'payhere', 'simulated', 'none'],
        required: true,
      },
      intentId: { type: String },
      paymentId: { type: String },
      chargedBackAt: { type: Date },
      clientSecret: { type: String },
      lastError: { type: String },
      destination: { type: String },
      platformFee: { type: Number, min: 0 },
    },
    idempotencyKey: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    paidAt: { type: Date, default: null },
    failureReason: { type: String, default: null },
    refundedAt: { type: Date, default: null },
    refundReason: { type: String, default: null, maxlength: 500 },
    refundClaimedAt: { type: Date, default: null },
    ticketsIssuedAt: { type: Date, default: null },
    ticketsEmailedAt: { type: Date, default: null },
    pricing: { type: Schema.Types.Mixed },
    shares: { type: Schema.Types.Mixed },
    promo: {
      type: new Schema(
        {
          promoId: { type: Schema.Types.ObjectId, required: true },
          code: { type: String, required: true },
          released: { type: Boolean, default: false },
        },
        { _id: false },
      ),
      default: null,
    },
    refunds: { type: Schema.Types.Mixed, default: [] },
    refundedAmount: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true },
);
orderSchema.plugin(tenantScoped);
orderSchema.index({ userId: 1, idempotencyKey: 1 }, { unique: true });
orderSchema.index({ 'payment.intentId': 1 }, { unique: true, sparse: true });
orderSchema.index({ userId: 1, createdAt: -1 });
// Reports and the organizer's order list: an event's orders by status, in sale order.
orderSchema.index({ orgId: 1, eventId: 1, status: 1, paidAt: -1 });

export type OrderDocument = HydratedDocument<Order>;
export const OrderModel = model<Order>('Order', orderSchema);

// No 0/O or 1/I, so references can be read out over the phone.
const ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export function newReference(): string {
  let code = '';
  for (let i = 0; i < 8; i++) code += ALPHABET[randomInt(ALPHABET.length)];
  return `GP-${code}`;
}

/** The buyer's view. The client secret is only needed while payment is pending. */
export function toOrder(o: Order & { _id: Types.ObjectId }) {
  return {
    id: o._id.toString(),
    reference: o.reference,
    status: o.status,
    eventId: o.eventId.toString(),
    event: o.event,
    items: o.items,
    ticketCount: o.ticketCount,
    total: o.total,
    currency: o.currency,
    pricing: o.pricing ?? legacyPricing(o.total),
    promoCode: o.promo?.code ?? null,
    refundedAmount: o.refundedAmount ?? (o.status === 'refunded' ? o.total : 0),
    refunds: (o.refunds ?? []).map((r) => ({
      id: r.id,
      amount: r.amount,
      tickets: r.lineKeys.length,
      reason: r.reason,
      createdAt: r.createdAt,
    })),
    payment: {
      provider: o.payment.provider,
      ...(o.status === 'pending_payment' && o.payment.clientSecret
        ? { clientSecret: o.payment.clientSecret }
        : {}),
      ...(o.payment.lastError ? { lastError: o.payment.lastError } : {}),
    },
    expiresAt: o.expiresAt,
    paidAt: o.paidAt,
    failureReason: o.failureReason,
    refundedAt: o.refundedAt,
    refundReason: o.refundReason ?? null,
    ticketsIssuedAt: o.ticketsIssuedAt ?? null,
    ticketsEmailedAt: o.ticketsEmailedAt ?? null,
    createdAt: o.createdAt,
  };
}

/**
 * Aggregation expressions for money: how much of an order was refunded
 * (partial refunds, or all of it), and what's left.
 */
export const REFUNDED_AMOUNT = {
  $cond: [{ $eq: ['$status', 'refunded'] }, '$total', { $ifNull: ['$refundedAmount', 0] }],
};
export const NET_AMOUNT = { $subtract: ['$total', REFUNDED_AMOUNT] };

/** Orders from before price breakdowns: the total was just the ticket prices. */
function legacyPricing(total: number): Omit<Pricing, 'total' | 'shares'> {
  return {
    subtotal: total,
    discount: 0,
    fees: 0,
    tax: 0,
    taxInclusive: false,
    taxName: null,
    taxRateBps: 0,
  };
}

/**
 * One line per ticket the order will issue, keyed as tickets are
 * ("seat:front/A-1", "standing:pit:2"), with each ticket's price.
 */
export function orderLines(items: OrderItem[]): { lineKey: string; price: number }[] {
  return items.flatMap((item) =>
    item.kind === 'seat'
      ? [{ lineKey: `seat:${item.seatId}`, price: item.price }]
      : Array.from({ length: item.quantity }, (_, i) => ({
          lineKey: `standing:${item.sectionId}:${i + 1}`,
          price: item.unitPrice,
        })),
  );
}

/** Each ticket's share of the total (worked out from prices for older orders). */
export function orderShares(o: Pick<Order, 'items' | 'total' | 'shares'>) {
  if (o.shares && o.shares.length > 0) return o.shares;
  const lines = orderLines(o.items);
  const amounts = allocate(
    o.total,
    lines.map((l) => l.price),
  );
  return lines.map((l, i) => ({ lineKey: l.lineKey, amount: amounts[i]! }));
}
