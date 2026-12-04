import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { IntentStatus, PaymentEvent, PaymentProvider } from './provider.js';
import type { PayoutAccountStatus, PayoutAccounts } from './payouts.js';

/**
 * A stand-in for Stripe so checkout works locally without an account. Takes
 * no money. The API refuses to start with it in production (see config).
 *
 * Intents live in Redis so they survive restarts and are shared by every API
 * instance. Instead of a card form, the checkout page offers "simulate a
 * successful payment" and "simulate a declined card".
 */
export class SimulatedProvider implements PaymentProvider {
  readonly name = 'simulated' as const;
  /**
   * Off: organizers get simulated payout accounts (like Stripe Connect).
   * On: GatePass keeps the money and pays out by bank transfer (like PayHere).
   */
  collectsForOrganizers = false;
  readonly currencies = null;
  readonly publishableKey = null;
  readonly payouts: SimulatedPayoutAccounts;

  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'gp:',
  ) {
    this.payouts = new SimulatedPayoutAccounts(redis, prefix);
  }

  private key(intentId: string) {
    return `${this.prefix}sim:intent:${intentId}`;
  }

  async createIntent(input: {
    amount: number;
    orderId: string;
    idempotencyKey: string;
    transfer?: { destination: string; applicationFee: number };
  }) {
    const idemKey = `${this.prefix}sim:idem:${input.idempotencyKey}`;
    const existing = await this.redis.get(idemKey);
    if (existing) return JSON.parse(existing) as { id: string; clientSecret: string };

    const id = `sim_pi_${randomBytes(12).toString('hex')}`;
    const intent = { id, clientSecret: `${id}_secret_${randomBytes(12).toString('hex')}` };
    const week = 7 * 24 * 3600;
    await this.redis
      .multi()
      .hset(this.key(id), {
        status: 'requires_payment',
        amount: input.amount,
        orderId: input.orderId,
        ...(input.transfer && {
          destination: input.transfer.destination,
          applicationFee: input.transfer.applicationFee,
        }),
      })
      .expire(this.key(id), week)
      .set(idemKey, JSON.stringify(intent), 'EX', week)
      .exec();
    return intent;
  }

  async getStatus(intentId: string): Promise<IntentStatus> {
    return (
      ((await this.redis.hget(this.key(intentId), 'status')) as IntentStatus | null) ?? 'canceled'
    );
  }

  async cancel(intentId: string) {
    const status = await this.getStatus(intentId);
    if (status !== 'requires_payment') return status;
    await this.redis.hset(this.key(intentId), 'status', 'canceled');
    return 'canceled' as const;
  }

  async refund(
    intentId: string,
    options: { reverseTransfer?: boolean; amount?: number; key?: string } = {},
  ) {
    const key = this.key(intentId);
    if (options.amount !== undefined) {
      // Like Stripe's idempotency key: the same partial refund only counts once.
      const first = await this.redis.hsetnx(
        key,
        `refund:${options.key ?? 'partial'}`,
        options.amount,
      );
      if (first) await this.redis.hincrby(key, 'refundedAmount', options.amount);
    } else {
      await this.redis.hset(key, 'refunded', '1');
    }
    await this.redis.hset(key, 'reverseTransfer', options.reverseTransfer ? '1' : '0');
  }

  /** What was recorded for an intent (tests check transfers and refunds with it). */
  async inspect(intentId: string) {
    return this.redis.hgetall(this.key(intentId));
  }

  async isRefunded(intentId: string) {
    return (await this.redis.hget(this.key(intentId), 'refunded')) === '1';
  }

  /** Simulated provider has no webhooks; `simulate` produces the same events directly. */
  parseWebhook(): PaymentEvent | null {
    throw new Error('Simulated payments have no webhooks');
  }

  /**
   * Plays the part of the card network. Returns the event a real provider
   * would have sent by webhook, or null if the intent can't be paid anymore.
   */
  async simulate(intentId: string, outcome: 'succeed' | 'decline'): Promise<PaymentEvent | null> {
    if ((await this.getStatus(intentId)) !== 'requires_payment') return null;
    const id = `sim_evt_${randomBytes(8).toString('hex')}`;
    if (outcome === 'decline') {
      return {
        id,
        type: 'failed',
        intentId,
        failureMessage: 'Your card was declined (simulated).',
      };
    }
    await this.redis.hset(this.key(intentId), 'status', 'succeeded');
    return { id, type: 'succeeded', intentId };
  }
}

/**
 * Payout accounts without Stripe. Onboarding is a page in the web app with
 * "complete" and "leave unfinished" buttons; there is no balance or payout
 * history, because no money moves.
 */
export class SimulatedPayoutAccounts implements PayoutAccounts {
  constructor(
    private readonly redis: Redis,
    private readonly prefix: string,
  ) {}

  private key(accountId: string) {
    return `${this.prefix}sim:acct:${accountId}`;
  }

  async createAccount(input: { orgId: string; country: string; idempotencyKey: string }) {
    const idemKey = `${this.prefix}sim:acct-idem:${input.idempotencyKey}`;
    const accountId = `sim_acct_${randomBytes(8).toString('hex')}`;
    // First caller wins; a concurrent or repeated call gets the same account.
    const created = await this.redis.set(idemKey, accountId, 'NX');
    if (created !== 'OK') return { accountId: (await this.redis.get(idemKey))! };
    await this.redis.hset(this.key(accountId), {
      orgId: input.orgId,
      country: input.country,
      status: 'pending',
    });
    return { accountId };
  }

  /**
   * The web app's simulated onboarding page, next to the payouts page that
   * `returnUrl` points at (".../orgs/:orgId/payouts?onboarding=return").
   */
  async onboardingLink(_accountId: string, urls: { returnUrl: string }) {
    const url = new URL(urls.returnUrl);
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}/simulated-onboarding`;
  }

  async getAccount(accountId: string): Promise<PayoutAccountStatus> {
    const status = await this.redis.hget(this.key(accountId), 'status');
    const complete = status === 'complete';
    return {
      transfersActive: complete,
      payoutsEnabled: complete,
      detailsSubmitted: complete,
      requirementsDue: complete ? [] : ['simulated_onboarding'],
      disabledReason: complete ? null : 'requirements.past_due',
    };
  }

  /** Plays the organizer filling in (or abandoning) Stripe's onboarding form. */
  async simulateOnboarding(accountId: string, outcome: 'complete' | 'incomplete') {
    if (!(await this.redis.exists(this.key(accountId)))) return false;
    await this.redis.hset(
      this.key(accountId),
      'status',
      outcome === 'complete' ? 'complete' : 'pending',
    );
    return true;
  }

  async dashboardLink() {
    return null;
  }

  async balance() {
    return null;
  }

  async recentPayouts() {
    return [];
  }
}
