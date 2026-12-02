import { Redis } from 'ioredis';
import type { Logger } from './logger.js';

export function createRedis(url: string, logger: Logger): Redis {
  const client = new Redis(url, {
    // Required by BullMQ for blocking connections; harmless for normal use.
    maxRetriesPerRequest: null,
    lazyConnect: true,
  });
  client.on('error', (err) => logger.error({ err }, 'Redis error'));
  client.on('ready', () => logger.info('Redis connected'));
  return client;
}

export async function pingRedis(client: Redis): Promise<void> {
  const reply = await client.ping();
  if (reply !== 'PONG') throw new Error(`Unexpected Redis PING reply: ${reply}`);
}
