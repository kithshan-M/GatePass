import { createServer } from 'node:http';
import { createApp } from './app.js';
import { loadConfig } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { connectMongo, disconnectMongo, pingMongo } from './lib/mongo.js';
import { createRedis, pingRedis } from './lib/redis.js';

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

  const app = createApp({
    logger,
    corsOrigins: config.CORS_ORIGINS,
    healthChecks: {
      mongo: pingMongo,
      redis: () => pingRedis(redis),
    },
  });

  const server = createServer(app);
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

    await new Promise<void>((resolve) => server.close(() => resolve()));
    await Promise.allSettled([disconnectMongo(), redis.quit()]);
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
