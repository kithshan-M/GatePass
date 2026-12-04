import type { Config } from './config/env.js';
import { BullJobs, createQueues, startWorkers } from './jobs/queues.js';
import type { Logger } from './lib/logger.js';
import type { Metrics } from './lib/metrics.js';
import { createMailer } from './lib/mailer.js';
import { connectMongo, disconnectMongo } from './lib/mongo.js';
import { createRedis } from './lib/redis.js';
import { CheckInService, type CheckInBroadcaster } from './modules/checkin/checkin.service.js';
import { HoldStore } from './modules/holds/holdStore.js';
import { HoldsService, type SeatBroadcaster } from './modules/holds/holds.service.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { createPaymentProvider } from './modules/payments/index.js';
import { TicketTokens } from './modules/tickets/ticketToken.js';
import { TicketsService } from './modules/tickets/tickets.service.js';
import { PayoutsService } from './modules/payouts/payouts.service.js';
import { LedgerService } from './modules/payouts/ledger.service.js';
import { createSecretBox } from './lib/secretBox.js';
import { backfillEmailVerification } from './modules/users/user.model.js';

/** BullMQ keys live under this prefix, next to the app's own "gp:" keys. */
const QUEUE_PREFIX = 'gp:bull';

/**
 * Connects to MongoDB and Redis and builds the services shared by the API
 * server (server.ts) and the standalone job worker (worker.ts).
 */
export async function createServices(
  config: Config,
  logger: Logger,
  broadcaster: SeatBroadcaster & CheckInBroadcaster,
  metrics?: Metrics,
) {
  const redis = createRedis(config.REDIS_URL, logger);
  await Promise.all([
    connectMongo(config.MONGO_URI, logger).catch((err: unknown) => {
      throw new Error('Failed to connect to MongoDB', { cause: err });
    }),
    redis.connect().catch((err: unknown) => {
      throw new Error('Failed to connect to Redis', { cause: err });
    }),
  ]);

  const grandfathered = await backfillEmailVerification();
  if (grandfathered > 0) {
    logger.info({ users: grandfathered }, 'Existing accounts marked as verified');
  }

  const mailer = createMailer({ smtpUrl: config.SMTP_URL, from: config.MAIL_FROM, logger });
  const store = new HoldStore(redis);
  const holds = new HoldsService(store, broadcaster, {
    ttlSeconds: config.HOLD_TTL_SECONDS,
    logger,
  });
  const provider = createPaymentProvider(config, redis, logger);
  const payouts = new PayoutsService({
    provider,
    appUrl: config.APP_URL,
    feeBps: config.PLATFORM_FEE_BPS,
    // Real money needs somewhere to go; simulated payments leave it optional.
    required: provider.name !== 'simulated',
    logger,
    ledger: new LedgerService({
      box: createSecretBox({
        key: config.DATA_ENCRYPTION_KEY,
        fallbackSecret: config.JWT_ACCESS_SECRET,
      }),
      payoutDelayDays: config.PAYOUT_DELAY_DAYS,
      logger,
    }),
  });
  const queues = createQueues(redis, QUEUE_PREFIX);
  const jobs = new BullJobs(queues);
  const orders = new OrdersService({
    holds,
    store,
    provider,
    jobs,
    graceSeconds: config.CHECKOUT_GRACE_SECONDS,
    metrics,
    logger,
    payouts,
  });
  const tokens = new TicketTokens(config.TICKET_SIGNING_SECRET);
  const tickets = new TicketsService({
    tokens,
    mailer,
    jobs,
    redis,
    appUrl: config.APP_URL,
    logger,
  });
  logger.info({ provider: provider.name }, 'Payment provider ready');

  const checkIn = new CheckInService({ tokens, broadcaster, logger, metrics });

  return {
    redis,
    queues,
    payouts,
    checkIn,
    store,
    holds,
    provider,
    jobs,
    orders,
    tickets,
    startWorkers: () =>
      startWorkers({
        connection: redis,
        prefix: QUEUE_PREFIX,
        queues,
        jobs,
        orders,
        tickets,
        store,
        holds,
        mailer,
        logger,
      }),
    close: async () => {
      await queues.close();
      await Promise.allSettled([disconnectMongo(), redis.quit()]);
    },
  };
}
