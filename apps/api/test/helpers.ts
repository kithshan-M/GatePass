import { createApp, type AppDependencies } from '../src/app.js';
import { createLogger } from '../src/lib/logger.js';

export function buildTestApp(overrides: Partial<AppDependencies> = {}) {
  return createApp({
    logger: createLogger({ level: 'silent' }),
    corsOrigins: ['http://localhost:5173'],
    healthChecks: { mongo: async () => {}, redis: async () => {} },
    ...overrides,
  });
}
