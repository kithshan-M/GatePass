import { createServer } from 'node:http';
import { createAdapter } from '@socket.io/redis-adapter';
import { createApp } from './app.js';
import { createServices } from './bootstrap.js';
import { loadConfig } from './config/env.js';
import { createLogger } from './lib/logger.js';
import { pingMongo } from './lib/mongo.js';
import { Metrics } from './lib/metrics.js';
import { RateLimiter } from './lib/rateLimit.js';
import { pingRedis } from './lib/redis.js';
import { createAccessTokenSigner } from './modules/auth/tokens.js';
import { SocketBroadcaster, attachRealtime } from './realtime/socket.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const logger = createLogger({
    level: config.LOG_LEVEL,
    pretty: config.NODE_ENV === 'development',
  });

  const broadcaster = new SocketBroadcaster();
  const metrics = new Metrics();
  const services = await createServices(config, logger, broadcaster, metrics);
  const { redis, holds, orders, provider, jobs } = services;

  const app = createApp({
    logger,
    config,
    healthChecks: {
      mongo: pingMongo,
      redis: () => pingRedis(redis),
    },
    holds,
    orders,
    payments: { provider, jobs },
    tickets: services.tickets,
    checkIn: services.checkIn,
    accountJobs: jobs,
    payouts: services.payouts,
    rateLimiter: config.RATE_LIMITS ? new RateLimiter(redis) : undefined,
    metrics,
  });

  const server = createServer(app);

  // The Redis adapter relays broadcasts between API instances (and from the
  // standalone worker), so every viewer sees every seat change.
  const pub = redis.duplicate();
  const sub = redis.duplicate();
  await Promise.all([pub.connect(), sub.connect()]);
  // Staff sockets (check-in) authenticate with the same access-token cookie as the API.
  const signer = createAccessTokenSigner(config.JWT_ACCESS_SECRET, config.ACCESS_TOKEN_TTL_SECONDS);
  const io = attachRealtime(server, {
    holds,
    checkIn: services.checkIn,
    verifyAccessToken: (token) => signer.verify(token),
    corsOrigins: config.CORS_ORIGINS,
    logger,
    adapter: createAdapter(pub, sub),
  });
  broadcaster.attach(io);

  // Sampled on each Prometheus scrape: cheaper than tracking every change.
  metrics.sampleOnScrape(async () => {
    for (const queue of [
      services.queues.orders,
      services.queues.notifications,
      services.queues.maintenance,
    ]) {
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'failed');
      for (const [state, n] of Object.entries(counts)) {
        metrics.queueJobs.set({ queue: queue.name, state }, n);
      }
    }
  });
  metrics.sampleOnScrape(() => metrics.socketClients.set(io.engine.clientsCount));

  const stopWorkers = config.RUN_WORKERS ? await services.startWorkers() : async () => {};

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

    // Finish in-flight jobs, then stop taking requests and connections.
    await stopWorkers();
    await new Promise<void>((resolve) => io.close(() => resolve()));
    await Promise.allSettled([services.close(), pub.quit(), sub.quit()]);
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
