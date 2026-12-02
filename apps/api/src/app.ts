import express, { type Express } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Logger } from './lib/logger.js';
import { genRequestId } from './middleware/requestId.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { healthRouter, type HealthCheck } from './routes/health.js';

export interface AppDependencies {
  logger: Logger;
  corsOrigins: string[];
  healthChecks: Record<string, HealthCheck>;
}

/**
 * Builds the Express app from injected dependencies so it can be exercised
 * in tests without real databases or a listening socket.
 */
export function createApp(deps: AppDependencies): Express {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(pinoHttp({ logger: deps.logger, genReqId: genRequestId }));
  app.use(helmet());
  app.use(cors({ origin: deps.corsOrigins, credentials: true }));
  app.use(express.json({ limit: '100kb' }));

  app.use('/health', healthRouter(deps.healthChecks));

  const api = express.Router();
  api.get('/', (_req, res) => {
    res.json({ name: 'GatePass API', version: 'v1' });
  });
  app.use('/api/v1', api);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
