import express, { type Express } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import type { Config } from './config/env.js';
import type { Logger } from './lib/logger.js';
import type { Metrics } from './lib/metrics.js';
import type { RateLimiter } from './lib/rateLimit.js';
import { createAuthenticate, createIdentify } from './middleware/authenticate.js';
import { applyRateLimits } from './middleware/limits.js';
import { createRequireVerifiedEmail } from './middleware/requireVerifiedEmail.js';
import { AccountService, type AccountJobs } from './modules/account/account.service.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { originCheck } from './middleware/originCheck.js';
import { genRequestId } from './middleware/requestId.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { createAccessTokenSigner } from './modules/auth/tokens.js';
import { TwoFactorService } from './modules/auth/twoFactor.service.js';
import { AuditLog } from './modules/audit/audit.service.js';
import { PrivacyService } from './modules/privacy/privacy.service.js';
import { adminRouter } from './modules/admin/admin.routes.js';
import { createSecretBox } from './lib/secretBox.js';
import type { CheckInService } from './modules/checkin/checkin.service.js';
import { CatalogService } from './modules/events/catalog.service.js';
import { EventsService } from './modules/events/events.service.js';
import { ReportsService } from './modules/reports/reports.service.js';
import { catalogRouter } from './modules/events/events.routes.js';
import { holdsRouter } from './modules/holds/holds.routes.js';
import type { HoldsService } from './modules/holds/holds.service.js';
import { orgsRouter } from './modules/orgs/orgs.routes.js';
import { ordersRouter, paymentWebhook, payhereNotify } from './modules/orders/orders.routes.js';
import type { OrderJobs, OrdersService } from './modules/orders/orders.service.js';
import type { PaymentProvider } from './modules/payments/provider.js';
import { ticketsRouter } from './modules/tickets/tickets.routes.js';
import { connectWebhook } from './modules/payouts/payouts.routes.js';
import { transfersRouter } from './modules/transfers/transfers.routes.js';
import { TransfersService } from './modules/transfers/transfers.service.js';
import { walletRouter } from './modules/wallet/wallet.routes.js';
import { WalletService, type WalletConfig } from './modules/wallet/wallet.service.js';
import type { PayoutsService } from './modules/payouts/payouts.service.js';
import type { TicketsService } from './modules/tickets/tickets.service.js';
import { OrgsService } from './modules/orgs/orgs.service.js';
import { healthRouter, type HealthCheck } from './routes/health.js';

export type AppConfig = Pick<
  Config,
  | 'CORS_ORIGINS'
  | 'JWT_ACCESS_SECRET'
  | 'ACCESS_TOKEN_TTL_SECONDS'
  | 'REFRESH_TOKEN_TTL_DAYS'
  | 'COOKIE_SECURE'
  | 'TRUST_PROXY'
  | 'METRICS_TOKEN'
  | 'APP_URL'
  | 'EMAIL_VERIFICATION_REQUIRED'
> &
  Partial<Pick<Config, 'DATA_ENCRYPTION_KEY' | 'PLATFORM_ADMIN_EMAILS' | 'DEMO_MODE'>> &
  Partial<WalletConfig>;

export interface AppDependencies {
  logger: Logger;
  config: AppConfig;
  healthChecks: Record<string, HealthCheck>;
  /** Built outside the app because Socket.IO and the job workers share them. */
  holds: HoldsService;
  orders: OrdersService;
  payments: { provider: PaymentProvider; jobs: OrderJobs };
  tickets: TicketsService;
  checkIn: CheckInService;
  /** Queues account emails (verification, password reset, notices). */
  accountJobs: AccountJobs;
  /** Organizers' payout accounts (shared with checkout, which routes money to them). */
  payouts: PayoutsService;
  /** Shared rate limiter (Redis). Omitted in most tests, which then run unlimited. */
  rateLimiter?: RateLimiter;
  /** Prometheus metrics; omitted in most tests. */
  metrics?: Metrics;
}

/**
 * Builds the Express app from injected dependencies so it can be exercised
 * in tests without a listening socket.
 */
export function createApp({
  logger,
  config,
  healthChecks,
  holds,
  orders,
  payments,
  tickets,
  checkIn,
  accountJobs,
  payouts,
  rateLimiter,
  metrics,
}: AppDependencies): Express {
  const signer = createAccessTokenSigner(config.JWT_ACCESS_SECRET, config.ACCESS_TOKEN_TTL_SECONDS);
  const authenticate = createAuthenticate(signer);
  const authService = new AuthService(signer, config.REFRESH_TOKEN_TTL_DAYS, logger);
  const accountService = new AccountService({
    auth: authService,
    jobs: accountJobs,
    appUrl: config.APP_URL,
    logger,
  });
  const twoFactor = new TwoFactorService({
    auth: authService,
    box: createSecretBox({
      key: config.DATA_ENCRYPTION_KEY,
      fallbackSecret: config.JWT_ACCESS_SECRET,
    }),
    jobs: accountJobs,
    logger,
  });
  const privacy = new PrivacyService({ auth: authService, twoFactor, jobs: accountJobs, logger });
  const audit = new AuditLog(logger);
  const cookieSettings = {
    secure: config.COOKIE_SECURE,
    accessTtlSeconds: config.ACCESS_TOKEN_TTL_SECONDS,
  };

  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', config.TRUST_PROXY);

  if (metrics) {
    app.use(metrics.httpMiddleware());
    app.get('/metrics', metrics.handler(config.METRICS_TOKEN));
  }
  app.use(pinoHttp({ logger, genReqId: genRequestId }));
  app.use(helmet());
  app.use(cors({ origin: config.CORS_ORIGINS, credentials: true }));
  // Before the JSON parser: signature checks need the raw body.
  app.post('/api/v1/payments/webhook', ...paymentWebhook(payments.provider, payments.jobs, logger));
  app.post(
    '/api/v1/payments/payhere/notify',
    ...payhereNotify(payments.provider, payments.jobs, logger),
  );
  app.post(
    '/api/v1/payments/connect-webhook',
    ...connectWebhook(payments.provider, payouts, logger),
  );
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use('/health', healthRouter(healthChecks));

  const api = express.Router();
  api.use(originCheck(config.CORS_ORIGINS));
  // Who is asking (if anyone), so per-user limits can run before routing.
  api.use(createIdentify(signer));
  applyRateLimits(api, rateLimiter, (rule) => metrics?.rateLimited.inc({ rule: rule.name }));
  api.get('/', (_req, res) => {
    res.json({ name: 'GatePass API', version: 'v1' });
  });
  // Buying and creating an organization need a confirmed email address.
  api.post(
    ['/events/:eventId/checkout', '/orgs'],
    createRequireVerifiedEmail(config.EMAIL_VERIFICATION_REQUIRED),
  );
  api.use(
    '/auth',
    authRouter(authService, accountService, cookieSettings, authenticate, twoFactor, privacy, {
      platformAdminEmails: config.PLATFORM_ADMIN_EMAILS ?? [],
    }),
  );
  api.use(
    '/orgs',
    orgsRouter(new OrgsService(), authenticate, {
      checkIn,
      orders,
      reports: new ReportsService(),
      payouts,
      audit,
      mail: accountJobs,
      logger,
      events: new EventsService({
        // Cancelling an event refunds its buyers, in the background.
        onCancelled: (orgId, eventId) => payments.jobs.refundEvent(orgId, eventId),
        payoutsNotReady: (orgId, currency) => payouts.notReadyReason(orgId, currency),
      }),
    }),
  );
  api.use('/events', catalogRouter(new CatalogService()));
  api.use('/events/:eventId', holdsRouter(holds, authenticate));
  api.use(
    ordersRouter(orders, payments.provider, authenticate, config.APP_URL, {
      demo: config.DEMO_MODE ?? false,
    }),
  );
  api.use(ticketsRouter(tickets, authenticate));
  api.use(
    walletRouter(
      new WalletService({ config, tokens: tickets.tokens, appUrl: config.APP_URL }),
      authenticate,
    ),
  );
  api.use(
    transfersRouter(
      new TransfersService({ jobs: accountJobs, appUrl: config.APP_URL, logger }),
      authenticate,
    ),
  );
  api.use(
    '/admin',
    adminRouter(payouts, authenticate, {
      adminEmails: config.PLATFORM_ADMIN_EMAILS ?? [],
      audit,
      mail: accountJobs,
      logger,
    }),
  );
  app.use('/api/v1', api);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
