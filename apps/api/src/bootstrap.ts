import type { Config } from './config/env.js';
import { createQueues, BullOrderJobs, startWorkers } from './jobs/queues.js';
import type { Logger } from './lib/logger.js';
import { connectMongo, disconnectMongo } from './lib/mongo.js';
import { createRedis } from './lib/redis.js';
import { HoldStore } from './modules/holds/holdStore.js';
import { HoldsService, type SeatBroadcaster } from './modules/holds/holds.service.js';
import { OrdersService } from './modules/orders/orders.service.js';
import { createPaymentProvider } from './modules/payments/index.js';

/** BullMQ keys live under this prefix, next to the app's own "gp:" keys. */
const QUEUE_PREFIX = 'gp:bull';

/**
 * Connects to MongoDB and Redis and builds the services shared by the API
 * server (server.ts) and the standalone job worker (worker.ts).
 */
export async function createServices(config: Config, logger: Logger, broadcaster: SeatBroadcaster) {
  const redis = createRedis(config.REDIS_URL, logger);
  await Promise.all([
    connectMongo(config.MONGO_URI, logger).catch((err: unknown) => {
      throw new Error('Failed to connect to MongoDB', { cause: err });
    }),
    redis.connect().catch((err: unknown) => {
      throw new Error('Failed to connect to Redis', { cause: err });
    }),
  ]);

  const store = new HoldStore(redis);
  const holds = new HoldsService(store, broadcaster, {
    ttlSeconds: config.HOLD_TTL_SECONDS,
    logger,
  });
  const provider = createPaymentProvider(config, redis);
  const queues = createQueues(redis, QUEUE_PREFIX);
  const jobs = new BullOrderJobs(queues.orders);
  const orders = new OrdersService({
    holds,
    store,
    provider,
    jobs,
    graceSeconds: config.CHECKOUT_GRACE_SECONDS,
    logger,
  });
  logger.info({ provider: provider.name }, 'Payment provider ready');

  return {
    redis,
    store,
    holds,
    provider,
    jobs,
    orders,
    startWorkers: () =>
      startWorkers({
        connection: redis,
        prefix: QUEUE_PREFIX,
        queues,
        orders,
        store,
        holds,
        logger,
      }),
    close: async () => {
      await queues.close();
      await Promise.allSettled([disconnectMongo(), redis.quit()]);
    },
  };
}
