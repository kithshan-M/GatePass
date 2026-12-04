import { createHash, timingSafeEqual } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { Logger } from '../../lib/logger.js';
import type { PayoutAccounts } from './payouts.js';
import {
  WebhookSignatureError,
  type HostedCheckout,
  type IntentStatus,
  type PaymentEvent,
  type PaymentProvider,
} from './provider.js';

/**
 * PayHere, Sri Lanka's payment gateway (https://support.payhere.lk).
 *
 * - Checkout is a hosted page: we sign a form (merchant id, order, amount,
 *   currency) with the merchant secret, and the browser posts it to PayHere.
 * - PayHere tells us the outcome by posting to our notify URL, signed the
 *   same way (`md5sig`). The page the buyer returns to carries no status.
 * - Refunds and status checks use the Merchant API (OAuth client credentials).
 *
 * PayHere has no split payments: every payment lands in GatePass's account,
 * and organizers are paid by bank transfer from a ledger (see PayoutsService).
 *
 * The intent id is our order id, which is PayHere's `order_id`.
 */
export const PAYHERE_CURRENCIES = ['LKR', 'USD'] as const;

const HOSTS = { sandbox: 'https://sandbox.payhere.lk', live: 'https://www.payhere.lk' } as const;

const md5 = (value: string) => createHash('md5').update(value, 'utf8').digest('hex').toUpperCase();

/** 123450 (minor units) → "1234.50": two decimals, no thousands separator, as PayHere requires. */
export function payhereAmount(minor: number): string {
  return (minor / 100).toFixed(2);
}

/** "1234.50" → 123450. Null when it isn't an amount. */
function parseAmount(text: string | null): number | null {
  if (!text || !/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

export interface PayHereConfig {
  merchantId: string;
  merchantSecret: string;
  appId: string;
  appSecret: string;
  env: 'sandbox' | 'live';
  notifyUrl: string;
}

/** Statuses from the Retrieval API that mean the buyer paid (then maybe got it back). */
const PAID_STATUSES = new Set([
  'RECEIVED',
  'REFUND REQUESTED',
  'REFUND PROCESSING',
  'REFUNDED',
  'CHARGEBACKED',
]);

interface RetrievedPayment {
  payment_id: number | string;
  order_id: string;
  status: string;
  currency: string;
  amount: number;
}

export class PayHereProvider implements PaymentProvider {
  readonly name = 'payhere' as const;
  readonly collectsForOrganizers = true;
  readonly currencies = PAYHERE_CURRENCIES;
  readonly publishableKey = null;
  readonly payouts: PayoutAccounts = noPayoutAccounts;

  private token: { value: string; expiresAt: number } | null = null;
  private readonly host: string;

  constructor(
    private readonly config: PayHereConfig,
    private readonly deps: {
      redis: Redis;
      logger: Logger;
      /** Injected in tests, so no request reaches PayHere. */
      fetch?: typeof fetch;
      prefix?: string;
    },
  ) {
    this.host = HOSTS[config.env];
  }

  private get http() {
    return this.deps.fetch ?? fetch;
  }

  private key(name: string) {
    return `${this.deps.prefix ?? 'gp:'}payhere:${name}`;
  }

  // --- Checkout --------------------------------------------------------------------

  /** Nothing to create up front: the order itself is PayHere's order. */
  async createIntent(input: { orderId: string }) {
    return { id: input.orderId, clientSecret: '' };
  }

  /** The signed form for PayHere's payment page. The secret never leaves the server. */
  checkoutForm(input: HostedCheckout) {
    const amount = payhereAmount(input.amount);
    const hash = md5(
      this.config.merchantId +
        input.intentId +
        amount +
        input.currency +
        md5(this.config.merchantSecret),
    );
    // PayHere rejects some characters ("Something went wrong"): keep text plain.
    const plain = (text: string, max = 100) =>
      text
        .replace(/[<>]/g, '')
        .replace(/[^\p{L}\p{N}\p{P}\p{Zs}]/gu, '')
        .slice(0, max) || '-';
    return {
      action: `${this.host}/pay/checkout`,
      fields: {
        merchant_id: this.config.merchantId,
        return_url: input.returnUrl,
        cancel_url: input.cancelUrl,
        notify_url: this.config.notifyUrl,
        order_id: input.intentId,
        items: plain(input.description),
        currency: input.currency,
        amount,
        first_name: plain(input.customer.firstName, 50),
        last_name: plain(input.customer.lastName, 50),
        email: input.customer.email,
        phone: input.customer.phone,
        // Required fields we don't collect: tickets aren't delivered by post.
        address: '-',
        city: plain(input.customer.city, 50),
        country: 'Sri Lanka',
        hash,
      },
    };
  }

  // --- Notifications ---------------------------------------------------------------

  /**
   * PayHere's notify_url callback (form-encoded). Verified by `md5sig`, which
   * covers merchant, order, amount, currency and status, so none of them can
   * be forged without the merchant secret.
   */
  parseWebhook(rawBody: Buffer): PaymentEvent | null {
    const form = new URLSearchParams(rawBody.toString('utf8'));
    const field = (name: string) => form.get(name) ?? '';
    const expected = md5(
      field('merchant_id') +
        field('order_id') +
        field('payhere_amount') +
        field('payhere_currency') +
        field('status_code') +
        md5(this.config.merchantSecret),
    );
    const given = Buffer.from(field('md5sig').toUpperCase());
    if (given.length !== expected.length || !timingSafeEqual(given, Buffer.from(expected))) {
      throw new WebhookSignatureError('Invalid PayHere signature');
    }
    if (field('merchant_id') !== this.config.merchantId) {
      throw new WebhookSignatureError('Notification for another merchant');
    }

    const base = {
      id: `payhere-${field('payment_id')}-${field('status_code')}`,
      intentId: field('order_id'),
      paymentId: field('payment_id'),
      currency: field('payhere_currency'),
      amount: parseAmount(field('payhere_amount')) ?? undefined,
    };
    switch (field('status_code')) {
      case '2':
        return { ...base, type: 'succeeded' };
      case '-1':
        return { ...base, type: 'failed', failureMessage: 'The payment was cancelled.' };
      case '-2':
        return {
          ...base,
          type: 'failed',
          failureMessage: field('status_message') || 'The payment was declined.',
        };
      case '-3':
        return { ...base, type: 'chargeback' };
      default:
        return null; // 0: pending; another notification follows
    }
  }

  // --- Merchant API ----------------------------------------------------------------

  /** OAuth client credentials; tokens last about 10 minutes and are reused until then. */
  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now()) return this.token.value;
    const basic = Buffer.from(`${this.config.appId}:${this.config.appSecret}`).toString('base64');
    const res = await this.http(`${this.host}/merchant/v1/oauth/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basic}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: 'grant_type=client_credentials',
    });
    const body = (await res.json().catch(() => null)) as {
      access_token?: string;
      expires_in?: number;
    } | null;
    if (!res.ok || !body?.access_token) {
      throw new Error(`PayHere authorization failed (${res.status})`);
    }
    this.token = {
      value: body.access_token,
      expiresAt: Date.now() + Math.max(30, (body.expires_in ?? 300) - 30) * 1000,
    };
    return body.access_token;
  }

  private async merchantApi<T>(path: string, init: { method: string; body?: unknown }) {
    const call = async () =>
      this.http(`${this.host}/merchant/v1/${path}`, {
        method: init.method,
        headers: {
          Authorization: `Bearer ${await this.accessToken()}`,
          'Content-Type': 'application/json',
        },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    let res = await call();
    if (res.status === 401) {
      // The token may have been revoked early: get a new one once.
      this.token = null;
      res = await call();
    }
    const body = (await res.json().catch(() => null)) as T | null;
    if (!body) throw new Error(`PayHere ${path} answered ${res.status} without a body`);
    return body;
  }

  /** Every payment PayHere has for one of our orders (normally zero or one). */
  private async payments(intentId: string): Promise<{ status: number; data: RetrievedPayment[] }> {
    const body = await this.merchantApi<{ status: number; data?: RetrievedPayment[] | null }>(
      `payment/search?order_id=${encodeURIComponent(intentId)}`,
      { method: 'GET' },
    );
    return { status: body.status, data: body.data ?? [] };
  }

  /**
   * Asks PayHere directly, for when a notification is late or lost. The Merchant
   * API allows 20 requests per 10 seconds, so each order is looked up at most
   * once every 15 seconds; in between, the last answer is reused.
   */
  async getStatus(intentId: string): Promise<IntentStatus> {
    const cacheKey = this.key(`status:${intentId}`);
    const cached = await this.deps.redis.get(cacheKey);
    if (cached) return cached as IntentStatus;
    let status: IntentStatus;
    try {
      const found = await this.payments(intentId);
      status = found.data.some((p) => PAID_STATUSES.has(p.status))
        ? 'succeeded'
        : found.status === 0
          ? 'processing'
          : 'requires_payment';
    } catch (err) {
      // Not knowing isn't a reason to fail the page; the notification still counts.
      this.deps.logger.warn({ err, intentId }, 'Could not check a PayHere payment');
      return 'processing';
    }
    await this.deps.redis.set(cacheKey, status, 'EX', status === 'succeeded' ? 3600 : 15);
    return status;
  }

  /** PayHere can't cancel a checkout; an unpaid order simply isn't paid. */
  async cancel(intentId: string): Promise<IntentStatus> {
    await this.deps.redis.del(this.key(`status:${intentId}`));
    const status = await this.getStatus(intentId);
    return status === 'succeeded' ? status : 'canceled';
  }

  /**
   * Refunds through the Merchant API. The payment is looked up by order, so
   * this works even if its notification never arrived. A partial refund is
   * remembered by `key` once PayHere confirms it, so a retry of the same
   * refund (after a later step failed) doesn't send the money twice.
   */
  async refund(intentId: string, options: { amount?: number; key?: string } = {}) {
    const done = this.key(`refund:${intentId}:${options.key ?? 'full'}`);
    if (await this.deps.redis.exists(done)) return;

    const { data } = await this.payments(intentId);
    const payment = data.find((p) => PAID_STATUSES.has(p.status));
    if (!payment) throw new Error(`PayHere has no payment for order ${intentId}`);
    if (payment.status === 'REFUNDED' && options.amount === undefined) return;

    const result = await this.merchantApi<{ status: number; msg?: string; data?: unknown }>(
      'payment/refund',
      {
        method: 'POST',
        body: {
          payment_id: String(payment.payment_id),
          description: 'Refund from GatePass',
          ...(options.amount !== undefined && { amount: payhereAmount(options.amount) }),
        },
      },
    );
    if (result.status !== 1) {
      throw new Error(`PayHere refund failed: ${result.msg ?? `status ${result.status}`}`);
    }
    await this.deps.redis.set(done, String(result.data ?? '1'), 'EX', 400 * 24 * 3600);
    await this.deps.redis.del(this.key(`status:${intentId}`));
  }
}

/** PayHere has no organizer accounts: GatePass keeps a ledger instead. */
const noPayoutAccounts: PayoutAccounts = {
  createAccount: () => Promise.reject(new Error('PayHere payouts are recorded by hand')),
  onboardingLink: () => Promise.reject(new Error('PayHere payouts are recorded by hand')),
  getAccount: () => Promise.reject(new Error('PayHere payouts are recorded by hand')),
  dashboardLink: async () => null,
  balance: async () => null,
  recentPayouts: async () => [],
};
