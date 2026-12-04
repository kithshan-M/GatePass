import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { createLogger } from '../src/lib/logger.js';
import { CheckInService, type CheckInBroadcaster } from '../src/modules/checkin/checkin.service.js';
import { HoldStore } from '../src/modules/holds/holdStore.js';
import type { Mail, Mailer } from '../src/lib/mailer.js';
import { OrdersService, type OrderJobs } from '../src/modules/orders/orders.service.js';
import { TicketTokens } from '../src/modules/tickets/ticketToken.js';
import { TicketsService, type TicketJobs } from '../src/modules/tickets/tickets.service.js';
import type { PaymentEvent, PaymentProvider } from '../src/modules/payments/provider.js';
import type { AccountJobs } from '../src/modules/account/account.service.js';
import { PayoutsService } from '../src/modules/payouts/payouts.service.js';
import { LedgerService } from '../src/modules/payouts/ledger.service.js';
import { createSecretBox } from '../src/lib/secretBox.js';
import { SimulatedProvider } from '../src/modules/payments/simulated.js';
import {
  HoldsService,
  type SeatBroadcaster,
  type SeatChange,
} from '../src/modules/holds/holds.service.js';

/**
 * Hold tests run against a real Redis (the Lua scripts are the point), by
 * default the local GatePass one. Each test file gets its own key prefix and
 * deletes only its own keys, so nothing else in that Redis is touched.
 */
export const TEST_REDIS_URL = process.env.TEST_REDIS_URL ?? 'redis://localhost:6380';
export const TEST_PREFIX = `gptest:${randomUUID().slice(0, 8)}:`;

let client: Redis | null = null;

/** Connects on first use, so test files that never touch Redis don't need it. */
export function testRedis(): Redis {
  client ??= new Redis(TEST_REDIS_URL, {
    lazyConnect: true,
    connectTimeout: 2000,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
  });
  return client;
}

export async function requireRedis(): Promise<void> {
  try {
    await testRedis().ping();
  } catch (err) {
    throw new Error(
      `These tests need Redis at ${TEST_REDIS_URL}. Start it with "docker compose up -d redis" ` +
        'or set TEST_REDIS_URL.',
      { cause: err },
    );
  }
}

export async function clearTestKeys(): Promise<void> {
  if (!client || client.status !== 'ready') return;
  let cursor = '0';
  do {
    const [next, keys] = await client.scan(cursor, 'MATCH', `${TEST_PREFIX}*`, 'COUNT', 500);
    if (keys.length > 0) await client.del(...keys);
    cursor = next;
  } while (cursor !== '0');
}

export async function closeTestRedis(): Promise<void> {
  if (!client) return;
  await clearTestKeys();
  client.disconnect();
  client = null;
}

/** Records broadcasts so tests can assert on them. */
export class RecordingBroadcaster implements SeatBroadcaster, CheckInBroadcaster {
  readonly changes: { eventId: string; change: SeatChange }[] = [];
  readonly checkIns: {
    eventId: string;
    update: Parameters<CheckInBroadcaster['checkInChanged']>[1];
  }[] = [];
  seatsChanged(eventId: string, change: SeatChange) {
    this.changes.push({ eventId, change });
  }
  checkInChanged(eventId: string, update: Parameters<CheckInBroadcaster['checkInChanged']>[1]) {
    this.checkIns.push({ eventId, update });
  }
}

export function buildHolds(opts: { ttlSeconds?: number; broadcaster?: SeatBroadcaster } = {}) {
  const store = new HoldStore(testRedis(), TEST_PREFIX);
  const broadcaster = opts.broadcaster ?? new RecordingBroadcaster();
  // No event cache in tests, so cancellations etc. apply immediately.
  const holds = new HoldsService(store, broadcaster, {
    ttlSeconds: opts.ttlSeconds ?? 600,
    cacheMs: 0,
  });
  return { store, holds, broadcaster };
}

/** Runs jobs immediately (or records them), instead of BullMQ. */
export class InlineJobs implements OrderJobs, TicketJobs, AccountJobs {
  orders: OrdersService | null = null;
  tickets: TicketsService | null = null;
  mailer: Mailer | null = null;
  readonly expiries: { orderId: string; at: Date }[] = [];
  readonly payments: PaymentEvent[] = [];
  readonly emails: { orderId: string; reason: 'issued' | 'resend' }[] = [];

  async processPayment(event: PaymentEvent) {
    this.payments.push(event);
    await this.orders!.handlePaymentEvent(event);
  }

  async scheduleExpiry(orderId: string, at: Date) {
    this.expiries.push({ orderId, at });
  }

  async issueTickets(orderId: string) {
    await this.tickets!.issueForOrder(orderId);
    await this.emailTickets(orderId, 'issued');
  }

  async emailTickets(orderId: string, reason: 'issued' | 'resend') {
    this.emails.push({ orderId, reason });
    await this.tickets!.emailOrder(orderId, reason);
  }

  readonly eventRefunds: { orgId: string; eventId: string }[] = [];
  /** Recorded only; tests run `orders.refundEvent` themselves to control timing. */
  async refundEvent(orgId: string, eventId: string) {
    this.eventRefunds.push({ orgId, eventId });
  }

  async emailRefund(orderId: string, refundId?: string) {
    await this.tickets!.emailRefund(orderId, refundId);
  }

  async sendAccountEmail(mail: Mail) {
    await this.mailer!.send(mail);
  }
}

/** Keeps sent emails for assertions. */
export class RecordingMailer implements Mailer {
  readonly sent: Mail[] = [];
  async send(mail: Mail) {
    this.sent.push(mail);
  }
}

export const TEST_TICKET_SECRET = 'test-ticket-secret-that-is-at-least-32-chars';

/** Holds, orders, tickets and (by default simulated) payments wired like production. */
export function buildServices(
  opts: {
    broadcaster?: SeatBroadcaster & CheckInBroadcaster;
    provider?: PaymentProvider;
    graceSeconds?: number;
    /** As in production with Stripe: paid events need an organizer payout account. */
    payoutsRequired?: boolean;
    /** Platform fee in basis points. */
    feeBps?: number;
    /** Days after an event starts before its money can be paid out (ledger mode). */
    payoutDelayDays?: number;
  } = {},
) {
  const broadcaster = opts.broadcaster ?? new RecordingBroadcaster();
  const { store, holds } = buildHolds({ broadcaster });
  const provider = opts.provider ?? new SimulatedProvider(testRedis(), TEST_PREFIX);
  const jobs = new InlineJobs();
  const logger = createLogger({ level: 'silent' });
  const payouts = new PayoutsService({
    provider,
    appUrl: 'http://localhost:5173',
    feeBps: opts.feeBps ?? 0,
    required: opts.payoutsRequired ?? false,
    logger,
    ledger: new LedgerService({
      box: createSecretBox({ fallbackSecret: 'test-secret-that-is-at-least-32-characters-long' }),
      payoutDelayDays: opts.payoutDelayDays ?? 3,
      logger,
    }),
  });
  const orders = new OrdersService({
    holds,
    store,
    provider,
    jobs,
    graceSeconds: opts.graceSeconds ?? 300,
    logger,
    payouts,
  });
  const mailer = new RecordingMailer();
  const tokens = new TicketTokens(TEST_TICKET_SECRET);
  const tickets = new TicketsService({
    tokens,
    mailer,
    jobs,
    redis: testRedis(),
    appUrl: 'http://localhost:5173',
    logger,
    keyPrefix: TEST_PREFIX,
  });
  jobs.orders = orders;
  jobs.tickets = tickets;
  jobs.mailer = mailer;
  const checkIn = new CheckInService({ tokens, broadcaster, logger });
  return {
    store,
    holds,
    broadcaster,
    provider,
    jobs,
    orders,
    tickets,
    mailer,
    tokens,
    checkIn,
    payouts,
  };
}
