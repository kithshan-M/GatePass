import { Queue, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from '../lib/logger.js';
import type { Mail, Mailer } from '../lib/mailer.js';
import type { AccountJobs } from '../modules/account/account.service.js';
import type { HoldStore } from '../modules/holds/holdStore.js';
import type { HoldsService } from '../modules/holds/holds.service.js';
import { sweepDueHolds } from '../modules/holds/sweeper.js';
import type { OrderJobs, OrdersService } from '../modules/orders/orders.service.js';
import type { PaymentEvent } from '../modules/payments/provider.js';
import type { TicketJobs, TicketsService } from '../modules/tickets/tickets.service.js';

/**
 * Three queues:
 *   orders         payment webhooks ("payment"), unpaid-order expiry ("expire")
 *                  and ticket issuing for paid orders ("issue-tickets")
 *   notifications  emails ("email-tickets", "email-refund", "email-account"), kept
 *                  apart so a slow mail server never delays payments
 *   maintenance    the hold sweeper, a job scheduler that runs every 2 seconds
 *                  once across all workers
 */
export const QUEUES = {
  orders: 'orders',
  notifications: 'notifications',
  maintenance: 'maintenance',
} as const;

const DAY = 24 * 3600;
const retry = (attempts: number, delay: number) => ({
  attempts,
  backoff: { type: 'exponential', delay },
  removeOnComplete: { age: 7 * DAY },
  removeOnFail: { age: 30 * DAY },
});

export class BullJobs implements OrderJobs, TicketJobs, AccountJobs {
  constructor(private readonly queues: { orders: Queue; notifications: Queue }) {}

  async processPayment(event: PaymentEvent) {
    // One job per provider event: Stripe retries deliveries, we process once.
    await this.queues.orders.add('payment', event, {
      jobId: `payment-${event.id}`,
      ...retry(8, 2000),
    });
  }

  async scheduleExpiry(orderId: string, at: Date) {
    await this.queues.orders.add(
      'expire',
      { orderId },
      {
        jobId: `expire-${orderId}-${at.getTime()}`,
        // A second late, so the hold has certainly expired too.
        delay: Math.max(at.getTime() - Date.now(), 0) + 1000,
        ...retry(5, 5000),
      },
    );
  }

  async issueTickets(orderId: string) {
    await this.queues.orders.add(
      'issue-tickets',
      { orderId },
      { jobId: `tickets-${orderId}`, ...retry(8, 2000) },
    );
  }

  async emailTickets(orderId: string, reason: 'issued' | 'resend') {
    await this.queues.notifications.add(
      'email-tickets',
      { orderId, reason },
      {
        // The first email is queued once per order; each resend is its own job.
        jobId: reason === 'issued' ? `email-${orderId}` : `email-${orderId}-resend-${Date.now()}`,
        ...retry(6, 10_000),
      },
    );
  }

  async refundEvent(orgId: string, eventId: string) {
    // Many attempts: one failing refund (provider outage) retries the whole
    // job, which skips orders already refunded.
    await this.queues.orders.add(
      'refund-event',
      { orgId, eventId },
      { jobId: `refund-event-${eventId}`, ...retry(12, 30_000) },
    );
  }

  async sendAccountEmail(mail: Mail) {
    await this.queues.notifications.add('email-account', mail, {
      ...retry(6, 10_000),
      // These carry one-time links: don't keep them around once handled.
      removeOnComplete: true,
      removeOnFail: { age: DAY },
    });
  }

  async emailRefund(orderId: string, refundId?: string) {
    await this.queues.notifications.add(
      'email-refund',
      { orderId, refundId },
      {
        jobId: refundId ? `email-refund-${orderId}-${refundId}` : `email-refund-${orderId}`,
        ...retry(6, 10_000),
      },
    );
  }
}

export function createQueues(connection: Redis, prefix: string) {
  const make = (name: string) => new Queue(name, { connection: connection.duplicate(), prefix });
  const orders = make(QUEUES.orders);
  const notifications = make(QUEUES.notifications);
  const maintenance = make(QUEUES.maintenance);
  return {
    orders,
    notifications,
    maintenance,
    close: () =>
      Promise.all([orders.close(), notifications.close(), maintenance.close()]).then(
        () => undefined,
      ),
  };
}

export async function startWorkers(opts: {
  connection: Redis;
  prefix: string;
  queues: ReturnType<typeof createQueues>;
  jobs: BullJobs;
  orders: OrdersService;
  tickets: TicketsService;
  store: HoldStore;
  holds: HoldsService;
  mailer: Mailer;
  logger: Logger;
  sweepEveryMs?: number;
}): Promise<() => Promise<void>> {
  const { logger } = opts;
  const worker = (name: string, process: (job: Job) => Promise<void>, concurrency = 1) =>
    new Worker(name, process, {
      connection: opts.connection.duplicate(),
      prefix: opts.prefix,
      concurrency,
    });

  const ordersWorker = worker(
    QUEUES.orders,
    async (job) => {
      const data = job.data as { orderId: string };
      if (job.name === 'payment') await opts.orders.handlePaymentEvent(job.data as PaymentEvent);
      else if (job.name === 'expire') await opts.orders.expire(data.orderId);
      else if (job.name === 'issue-tickets') {
        await opts.tickets.issueForOrder(data.orderId);
        await opts.jobs.emailTickets(data.orderId, 'issued');
      } else if (job.name === 'refund-event') {
        const { orgId, eventId } = job.data as { orgId: string; eventId: string };
        await opts.orders.refundEvent(orgId, eventId);
      }
    },
    10,
  );

  const notificationsWorker = worker(
    QUEUES.notifications,
    async (job) => {
      const data = job.data as { orderId: string; reason: 'issued' | 'resend' };
      if (job.name === 'email-tickets') await opts.tickets.emailOrder(data.orderId, data.reason);
      else if (job.name === 'email-refund') {
        const { refundId } = job.data as { refundId?: string };
        await opts.tickets.emailRefund(data.orderId, refundId);
      } else if (job.name === 'email-account') await opts.mailer.send(job.data as Mail);
    },
    5,
  );

  await opts.queues.maintenance.upsertJobScheduler(
    'sweep-holds',
    { every: opts.sweepEveryMs ?? 2000 },
    { name: 'sweep-holds', opts: { removeOnComplete: true, removeOnFail: { age: DAY } } },
  );
  const maintenanceWorker = worker(QUEUES.maintenance, async (job) => {
    if (job.name === 'sweep-holds') await sweepDueHolds(opts.store, opts.holds);
  });

  const workers = [ordersWorker, notificationsWorker, maintenanceWorker];
  for (const w of workers) {
    w.on('failed', (job, err) =>
      logger.error({ err, queue: w.name, job: job?.name, jobId: job?.id }, 'Job failed'),
    );
    w.on('error', (err) => logger.error({ err, queue: w.name }, 'Worker error'));
  }
  logger.info('Background workers started');

  return async () => {
    await Promise.all(workers.map((w) => w.close()));
  };
}
