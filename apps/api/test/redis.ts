import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { createLogger } from '../src/lib/logger.js';
import { HoldStore } from '../src/modules/holds/holdStore.js';
import { OrdersService, type OrderJobs } from '../src/modules/orders/orders.service.js';
import type { PaymentEvent, PaymentProvider } from '../src/modules/payments/provider.js';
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
export class RecordingBroadcaster implements SeatBroadcaster {
  readonly changes: { eventId: string; change: SeatChange }[] = [];
  seatsChanged(eventId: string, change: SeatChange) {
    this.changes.push({ eventId, change });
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

/** Runs payment jobs immediately and records expiry schedules, instead of BullMQ. */
export class InlineJobs implements OrderJobs {
  orders: OrdersService | null = null;
  readonly expiries: { orderId: string; at: Date }[] = [];
  readonly payments: PaymentEvent[] = [];

  async processPayment(event: PaymentEvent) {
    this.payments.push(event);
    await this.orders!.handlePaymentEvent(event);
  }

  async scheduleExpiry(orderId: string, at: Date) {
    this.expiries.push({ orderId, at });
  }
}

/** Holds, orders and (by default simulated) payments wired like production. */
export function buildServices(
  opts: { broadcaster?: SeatBroadcaster; provider?: PaymentProvider; graceSeconds?: number } = {},
) {
  const { store, holds, broadcaster } = buildHolds({ broadcaster: opts.broadcaster });
  const provider = opts.provider ?? new SimulatedProvider(testRedis(), TEST_PREFIX);
  const jobs = new InlineJobs();
  const orders = new OrdersService({
    holds,
    store,
    provider,
    jobs,
    graceSeconds: opts.graceSeconds ?? 300,
    logger: createLogger({ level: 'silent' }),
  });
  jobs.orders = orders;
  return { store, holds, broadcaster, provider, jobs, orders };
}
