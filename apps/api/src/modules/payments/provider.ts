import type { PayoutAccounts } from './payouts.js';

/**
 * The only payment surface the rest of the app sees. Amounts are integers in
 * the currency's minor unit (cents), which is what Stripe expects.
 */
export interface PaymentProvider {
  readonly name: 'stripe' | 'payhere' | 'simulated';
  /**
   * True when the platform receives the whole payment and pays organizers
   * later by bank transfer (PayHere has no split payments). False when the
   * provider routes each organizer's share itself (Stripe Connect).
   */
  readonly collectsForOrganizers: boolean;
  /** For the browser (Stripe.js). Null when payments are simulated. */
  readonly publishableKey: string | null;
  /** Organizers' payout accounts (Stripe Connect, or simulated). */
  readonly payouts: PayoutAccounts;

  createIntent(input: {
    amount: number;
    currency: string;
    orderId: string;
    description: string;
    /** Retrying with the same key returns the same intent instead of creating another. */
    idempotencyKey: string;
    /**
     * Sends the payment, minus `applicationFee` (the platform's cut), to the
     * organizer's payout account once it succeeds (a destination charge).
     */
    transfer?: { destination: string; applicationFee: number };
  }): Promise<{ id: string; clientSecret: string }>;

  getStatus(intentId: string): Promise<IntentStatus>;

  /** Currencies the provider can charge in (upper-case ISO codes); null means any. */
  readonly currencies: readonly string[] | null;

  /**
   * For hosted checkouts (PayHere): the signed form the browser posts to the
   * provider's payment page. Absent for providers paid inside our page.
   */
  checkoutForm?(input: HostedCheckout): { action: string; fields: Record<string, string> };

  /** Cancels an unpaid intent. Returns its final status (it may already have succeeded). */
  cancel(intentId: string): Promise<IntentStatus>;

  /**
   * Refunds a successful payment in full. Safe to call more than once. With
   * `reverseTransfer`, the organizer's share is pulled back from their
   * account and the platform fee is returned, so the buyer gets everything back.
   */
  refund(
    intentId: string,
    options?: {
      reverseTransfer?: boolean;
      /** Part of the payment, in minor units; the rest of it when omitted. */
      amount?: number;
      /** Distinguishes this partial refund from others of the same payment (idempotency). */
      key?: string;
    },
  ): Promise<void>;

  /**
   * Verifies a webhook's signature and extracts what we care about. Throws if
   * the signature is invalid; returns null for event types we ignore.
   */
  parseWebhook(rawBody: Buffer, signature: string | undefined): PaymentEvent | null;
}

export interface HostedCheckout {
  intentId: string;
  amount: number;
  currency: string;
  description: string;
  customer: { firstName: string; lastName: string; email: string; phone: string; city: string };
  /** Where the payer comes back to, after paying or giving up. */
  returnUrl: string;
  cancelUrl: string;
}

export type IntentStatus = 'requires_payment' | 'processing' | 'succeeded' | 'canceled';

export interface PaymentEvent {
  /** The provider's event id; used to process each event once. */
  id: string;
  type: 'succeeded' | 'failed' | 'chargeback';
  intentId: string;
  /** What was paid, in minor units, when the provider says (checked against the order). */
  amount?: number;
  currency?: string;
  /** The provider's own id for the payment, when it differs from the intent. */
  paymentId?: string;
  /** Why a payment attempt failed, in words the payer can act on. */
  failureMessage?: string;
}

export class WebhookSignatureError extends Error {
  constructor(message = 'Invalid webhook signature') {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}
