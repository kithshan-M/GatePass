import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../lib/logger.js';
import type { HoldStore } from '../modules/holds/holdStore.js';
import type { HoldsService } from '../modules/holds/holds.service.js';
import { sweepDueHolds } from '../modules/holds/sweeper.js';
import type { OrderJobs, OrdersService } from '../modules/orders/orders.service.js';
import type { PaymentEvent } from '../modules/payments/provider.js';

/**
 * Two queues:
 *   orders       payment webhooks ("payment") and unpaid-order expiry ("expire")
 *   maintenance  the hold sweeper, a job scheduler that runs every 2 seconds
 *                once across all workers
 */
export const QUEUES = { orders: 'orders', maintenance: 'maintenance' } as const;

const DAY = 24 * 3600;

export class BullOrderJobs implements OrderJobs {
  constructor(private readonly queue: Queue) {}

  async processPayment(event: PaymentEvent) {
    await this.queue.add('payment', event, {
      // One job per provider event: Stripe retries deliveries, we process once.
      jobId: `payment-${event.id}`,
      attempts: 8,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 7 * DAY },
      removeOnFail: { age: 30 * DAY },
    });
  }

  async scheduleExpiry(orderId: string, at: Date) {
    await this.queue.add(
      'expire',
      { orderId },
      {
        jobId: `expire-${orderId}-${at.getTime()}`,
        // A second late, so the hold has certainly expired too.
        delay: Math.max(at.getTime() - Date.now(), 0) + 1000,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5000 },
        removeOnComplete: { age: DAY },
        removeOnFail: { age: 30 * DAY },
      },
    );
  }
}

export function createQueues(connection: Redis, prefix: string) {
  const orders = new Queue(QUEUES.orders, { connection: connection.duplicate(), prefix });
  const maintenance = new Queue(QUEUES.maintenance, { connection: connection.duplicate(), prefix });
  return {
    orders,
    maintenance,
    close: () => Promise.all([orders.close(), maintenance.close()]).then(() => undefined),
  };
}

export async function startWorkers(opts: {
  connection: Redis;
  prefix: string;
  queues: ReturnType<typeof createQueues>;
  orders: OrdersService;
  store: HoldStore;
  holds: HoldsService;
  logger: Logger;
  sweepEveryMs?: number;
}): Promise<() => Promise<void>> {
  const { logger } = opts;

  const ordersWorker = new Worker(
    QUEUES.orders,
    async (job: Job) => {
      if (job.name === 'payment') await opts.orders.handlePaymentEvent(job.data as PaymentEvent);
      else if (job.name === 'expire')
        await opts.orders.expire((job.data as { orderId: string }).orderId);
    },
    { connection: opts.connection.duplicate(), prefix: opts.prefix, concurrency: 10 },
  );

  await opts.queues.maintenance.upsertJobScheduler(
    'sweep-holds',
    { every: opts.sweepEveryMs ?? 2000 },
    { name: 'sweep-holds', opts: { removeOnComplete: true, removeOnFail: { age: DAY } } },
  );
  const maintenanceWorker = new Worker(
    QUEUES.maintenance,
    async (job: Job) => {
      if (job.name === 'sweep-holds') await sweepDueHolds(opts.store, opts.holds);
    },
    { connection: opts.connection.duplicate(), prefix: opts.prefix },
  );

  for (const worker of [ordersWorker, maintenanceWorker]) {
    worker.on('failed', (job, err) =>
      logger.error({ err, queue: worker.name, job: job?.name, jobId: job?.id }, 'Job failed'),
    );
    worker.on('error', (err) => logger.error({ err, queue: worker.name }, 'Worker error'));
  }
  logger.info('Background workers started');

  return async () => {
    await Promise.all([ordersWorker.close(), maintenanceWorker.close()]);
  };
}
