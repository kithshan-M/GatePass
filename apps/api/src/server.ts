import { createServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { connectMongo, disconnectMongo, pingMongo } from './lib/mongo.js';
import { createRedis, pingRedis } from './lib/redis.js';
import { HoldStore } from './modules/holds/holdStore.js';
import { HoldsService } from './modules/holds/holds.service.js';
import { startHoldSweeper } from './modules/holds/sweeper.js';
import { SocketBroadcaster, attachRealtime } from './realtime/socket.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({
    level: config.LOG_LEVEL,
    pretty: config.NODE_ENV === 'development',
  });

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
  const broadcaster = new SocketBroadcaster();
  const holds = new HoldsService(store, broadcaster, {
    ttlSeconds: config.HOLD_TTL_SECONDS,
    logger,
  });

  const app = createApp({
    logger,
    config,
    healthChecks: {
      mongo: pingMongo,
      redis: () => pingRedis(redis),
    },
    holds,
  });

  const server = createServer(app);

  // The Redis adapter relays broadcasts between API instances, so a viewer
  // connected to any instance sees seat changes made through any other.
  const pub = redis.duplicate();
  const sub = redis.duplicate();
  await Promise.all([pub.connect(), sub.connect()]);
  const io = attachRealtime(server, {
    holds,
    corsOrigins: config.CORS_ORIGINS,
    logger,
    adapter: createAdapter(pub, sub),
  });
  broadcaster.attach(io);
  const stopSweeper = startHoldSweeper({ store, holds, logger });

  server.listen(config.PORT, () => {
    logger.info({ port: config.PORT, env: config.NODE_ENV }, 'GatePass API listening');
  });

  let shuttingDown = false;
  const shutdown = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Shutting down');

    const forceExit = setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 10_000);
    forceExit.unref();

    stopSweeper();
    // Closes socket connections and the HTTP server.
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await Promise.allSettled([disconnectMongo(), redis.quit(), pub.quit(), sub.quit()]);
    logger.info('Shutdown complete');
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'Unhandled promise rejection');
    void shutdown('unhandledRejection');
  });
}

main().catch((err: unknown) => {
  console.error('GatePass API failed to start:', err);
  process.exit(1);
});
