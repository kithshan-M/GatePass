/**
 * The only payment surface the rest of the app sees. Amounts are integers in
 * the currency's minor unit (cents), which is what Stripe expects.
 */
export interface PaymentProvider {
  readonly name: 'stripe' | 'simulated';
  /** For the browser (Stripe.js). Null when payments are simulated. */
  readonly publishableKey: string | null;

  createIntent(input: {
    amount: number;
    currency: string;
    orderId: string;
    description: string;
    /** Retrying with the same key returns the same intent instead of creating another. */
    idempotencyKey: string;
  }): Promise<{ id: string; clientSecret: string }>;

  getStatus(intentId: string): Promise<IntentStatus>;

  /** Cancels an unpaid intent. Returns its final status (it may already have succeeded). */
  cancel(intentId: string): Promise<IntentStatus>;

  /** Refunds a successful payment in full. Safe to call more than once. */
  refund(intentId: string): Promise<void>;

  /**
   * Verifies a webhook's signature and extracts what we care about. Throws if
   * the signature is invalid; returns null for event types we ignore.
   */
  parseWebhook(rawBody: Buffer, signature: string | undefined): PaymentEvent | null;
}

export type IntentStatus = 'requires_payment' | 'processing' | 'succeeded' | 'canceled';

export interface PaymentEvent {
  /** The provider's event id; used to process each event once. */
  id: string;
  type: 'succeeded' | 'failed';
  intentId: string;
  /** Why a payment attempt failed, in words the payer can act on. */
  failureMessage?: string;
}

export class WebhookSignatureError extends Error {
  constructor(message = 'Invalid webhook signature') {
    super(message);
    this.name = 'WebhookSignatureError';
  }
}
