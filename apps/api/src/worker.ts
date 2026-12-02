import { Emitter } from '@socket.io/redis-emitter';
import { createServices } from './bootstrap.js';
import { loadConfig } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { createRedis } from './lib/redis.js';
import { RedisEmitterBroadcaster } from './realtime/socket.js';

/**
 * Standalone background worker: processes payment webhooks, expires unpaid
 * orders and sweeps expired seat holds, with no HTTP server. Run it to scale
 * jobs separately from the API (set RUN_WORKERS=false on API instances).
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({
    level: config.LOG_LEVEL,
    pretty: config.NODE_ENV === 'development',
  });

  // Seat changes from jobs reach viewers through the API instances' Redis adapter.
  const emitterRedis = createRedis(config.REDIS_URL, logger);
  await emitterRedis.connect();
  const broadcaster = new RedisEmitterBroadcaster(new Emitter(emitterRedis));

  const services = await createServices(config, logger, broadcaster);
  const stopWorkers = await services.startWorkers();
  logger.info('GatePass worker running');

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'Worker shutting down');
    setTimeout(() => process.exit(1), 10_000).unref();
    await stopWorkers();
    await Promise.allSettled([services.close(), emitterRedis.quit()]);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  console.error('GatePass worker failed to start:', err);
  process.exit(1);
});
