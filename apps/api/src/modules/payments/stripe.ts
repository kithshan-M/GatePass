import Stripe from 'stripe';
import {
  WebhookSignatureError,
  type IntentStatus,
  type PaymentEvent,
  type PaymentProvider,
} from './provider.js';
import type { PayoutAccountStatus, PayoutAccounts } from './payouts.js';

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

/**
 * Stripe PaymentIntents, confirmed in the browser with the Payment Element.
 * Organizers are paid with Connect destination charges: the buyer pays the
 * platform, and Stripe moves the organizer's share to their Express account.
 */
export class StripeProvider implements PaymentProvider {
  readonly name = 'stripe' as const;
  readonly collectsForOrganizers = false;
  readonly currencies = null;
  private readonly stripe: Stripe;
  readonly payouts: PayoutAccounts;

  constructor(
    secretKey: string,
    readonly publishableKey: string,
    private readonly webhookSecret: string,
    options: {
      /** Signing secret of the Connect webhook endpoint (account updates). */
      connectWebhookSecret?: string;
      /** For tests: a stand-in for the Stripe client. */
      client?: Stripe;
    } = {},
  ) {
    this.stripe =
      options.client ??
      new Stripe(secretKey, { maxNetworkRetries: 2, appInfo: { name: 'GatePass' } });
    this.payouts = new StripePayoutAccounts(this.stripe, options.connectWebhookSecret);
  }

  async createIntent(input: {
    amount: number;
    currency: string;
    orderId: string;
    description: string;
    idempotencyKey: string;
    transfer?: { destination: string; applicationFee: number };
  }) {
    const intent = await this.stripe.paymentIntents.create(
      {
        amount: input.amount,
        currency: input.currency.toLowerCase(),
        automatic_payment_methods: { enabled: true },
        description: input.description,
        metadata: { orderId: input.orderId },
        ...(input.transfer && {
          transfer_data: { destination: input.transfer.destination },
          ...(input.transfer.applicationFee > 0 && {
            application_fee_amount: input.transfer.applicationFee,
          }),
        }),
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

  async refund(
    intentId: string,
    options: { reverseTransfer?: boolean; amount?: number; key?: string } = {},
  ) {
    await this.stripe.refunds.create(
      {
        payment_intent: intentId,
        ...(options.amount !== undefined && { amount: options.amount }),
        // Take the organizer's share back from their account, and return the
        // platform fee, so the whole refund doesn't come out of the platform.
        ...(options.reverseTransfer && { reverse_transfer: true, refund_application_fee: true }),
      },
      { idempotencyKey: options.key ? `refund-${intentId}-${options.key}` : `refund-${intentId}` },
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

/** Connect Express accounts: Stripe hosts onboarding, identity checks and the organizer dashboard. */
class StripePayoutAccounts implements PayoutAccounts {
  constructor(
    private readonly stripe: Stripe,
    private readonly connectWebhookSecret?: string,
  ) {}

  async createAccount(input: {
    orgId: string;
    orgName: string;
    country: string;
    email: string;
    idempotencyKey: string;
  }) {
    const account = await this.stripe.accounts.create(
      {
        type: 'express',
        country: input.country,
        email: input.email,
        business_profile: { name: input.orgName },
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        metadata: { orgId: input.orgId },
      },
      { idempotencyKey: input.idempotencyKey },
    );
    return { accountId: account.id };
  }

  async onboardingLink(accountId: string, urls: { returnUrl: string; refreshUrl: string }) {
    const link = await this.stripe.accountLinks.create({
      account: accountId,
      type: 'account_onboarding',
      return_url: urls.returnUrl,
      refresh_url: urls.refreshUrl,
    });
    return link.url;
  }

  async getAccount(accountId: string): Promise<PayoutAccountStatus> {
    const account = await this.stripe.accounts.retrieve(accountId);
    const requirements = account.requirements;
    return {
      transfersActive: account.capabilities?.transfers === 'active',
      payoutsEnabled: account.payouts_enabled ?? false,
      detailsSubmitted: account.details_submitted ?? false,
      requirementsDue: [
        ...new Set([...(requirements?.past_due ?? []), ...(requirements?.currently_due ?? [])]),
      ],
      disabledReason: requirements?.disabled_reason ?? null,
    };
  }

  async dashboardLink(accountId: string) {
    const account = await this.stripe.accounts.retrieve(accountId);
    // Stripe only issues dashboard links once onboarding is complete.
    if (!account.details_submitted) return null;
    return (await this.stripe.accounts.createLoginLink(accountId)).url;
  }

  async balance(accountId: string) {
    const balance = await this.stripe.balance.retrieve({}, { stripeAccount: accountId });
    const money = (list: { amount: number; currency: string }[]) =>
      list.map((m) => ({ amount: m.amount, currency: m.currency.toUpperCase() }));
    return { available: money(balance.available), pending: money(balance.pending) };
  }

  async recentPayouts(accountId: string) {
    const payouts = await this.stripe.payouts.list({ limit: 10 }, { stripeAccount: accountId });
    return payouts.data.map((p) => ({
      id: p.id,
      amount: p.amount,
      currency: p.currency.toUpperCase(),
      status: p.status,
      arrivalDate: new Date(p.arrival_date * 1000),
    }));
  }

  parseAccountWebhook(rawBody: Buffer, signature: string | undefined) {
    if (!this.connectWebhookSecret)
      throw new WebhookSignatureError('Connect webhooks are not configured');
    if (!signature) throw new WebhookSignatureError('Missing Stripe-Signature header');
    let event: Stripe.Event;
    try {
      event = this.stripe.webhooks.constructEvent(rawBody, signature, this.connectWebhookSecret);
    } catch {
      throw new WebhookSignatureError();
    }
    if (event.type !== 'account.updated') return null;
    return { accountId: event.account ?? event.data.object.id };
  }
}
