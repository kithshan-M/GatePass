import { randomBytes } from 'node:crypto';
import type { Redis } from 'ioredis';
import type { IntentStatus, PaymentEvent, PaymentProvider } from './provider.js';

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
  readonly publishableKey = null;

  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'gp:',
  ) {}

  private key(intentId: string) {
    return `${this.prefix}sim:intent:${intentId}`;
  }

  async createIntent(input: { amount: number; orderId: string; idempotencyKey: string }) {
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

  async refund(intentId: string) {
    await this.redis.hset(this.key(intentId), 'refunded', '1');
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
