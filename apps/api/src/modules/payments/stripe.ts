import Stripe from 'stripe';
import {
  WebhookSignatureError,
  type IntentStatus,
  type PaymentEvent,
  type PaymentProvider,
} from './provider.js';

interface StripeIntentLike {
  id: string;
  status: string;
  last_payment_error?: { message?: string } | null;
}

function mapStatus(status: string): IntentStatus {
  switch (status) {
    case 'succeeded':
      return 'succeeded';
    case 'processing':
      return 'processing';
    case 'canceled':
      return 'canceled';
    default:
      // requires_payment_method, requires_confirmation, requires_action, ...
      return 'requires_payment';
  }
}

/** Stripe PaymentIntents, confirmed in the browser with the Payment Element. */
export class StripeProvider implements PaymentProvider {
  readonly name = 'stripe' as const;
  private readonly stripe: Stripe;

  constructor(
    secretKey: string,
    readonly publishableKey: string,
    private readonly webhookSecret: string,
  ) {
    this.stripe = new Stripe(secretKey, { maxNetworkRetries: 2, appInfo: { name: 'GatePass' } });
  }

  async createIntent(input: {
    amount: number;
    currency: string;
    orderId: string;
    description: string;
    idempotencyKey: string;
  }) {
    const intent = await this.stripe.paymentIntents.create(
      {
        amount: input.amount,
        currency: input.currency.toLowerCase(),
        automatic_payment_methods: { enabled: true },
        description: input.description,
        metadata: { orderId: input.orderId },
      },
      { idempotencyKey: input.idempotencyKey },
    );
    if (!intent.client_secret) throw new Error('Stripe returned no client secret');
    return { id: intent.id, clientSecret: intent.client_secret };
  }

  async getStatus(intentId: string) {
    return mapStatus((await this.stripe.paymentIntents.retrieve(intentId)).status);
  }

  async cancel(intentId: string) {
    const current = await this.getStatus(intentId);
    if (current === 'succeeded' || current === 'canceled' || current === 'processing')
      return current;
    return mapStatus((await this.stripe.paymentIntents.cancel(intentId)).status);
  }

  async refund(intentId: string) {
    await this.stripe.refunds.create(
      { payment_intent: intentId },
      { idempotencyKey: `refund-${intentId}` },
    );
  }

  parseWebhook(rawBody: Buffer, signature: string | undefined): PaymentEvent | null {
    if (!signature) throw new WebhookSignatureError('Missing Stripe-Signature header');
    let event: { id: string; type: string; data: { object: unknown } };
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature, this.webhookSecret);
    } catch {
      throw new WebhookSignatureError();
    }
    const intent = event.data.object as StripeIntentLike;
    if (event.type === 'payment_intent.succeeded') {
      return { id: event.id, type: 'succeeded', intentId: intent.id };
    }
    if (event.type === 'payment_intent.payment_failed') {
      return {
        id: event.id,
        type: 'failed',
        intentId: intent.id,
        failureMessage: intent.last_payment_error?.message ?? 'The payment was declined',
      };
    }
    return null;
  }
}
