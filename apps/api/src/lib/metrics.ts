import type { RequestHandler } from 'express';
import { Counter, Gauge, Histogram, Registry, collectDefaultMetrics } from 'prom-client';

/**
 * Prometheus metrics, exposed at GET /metrics (bearer token: METRICS_TOKEN).
 *
 * Label values are always bounded: routes are the matched route patterns
 * (e.g. "/api/v1/events/:eventId/hold/seats"), never raw URLs, so a scan of
 * random URLs can't explode the number of series.
 */
export class Metrics {
  readonly registry = new Registry();

  readonly httpDuration = new Histogram({
    name: 'gatepass_http_request_duration_seconds',
    help: 'HTTP request duration by route pattern, method and status class',
    labelNames: ['method', 'route', 'status'] as const,
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
    registers: [this.registry],
  });

  readonly rateLimited = new Counter({
    name: 'gatepass_rate_limited_total',
    help: 'Requests refused by a rate limit, by rule',
    labelNames: ['rule'] as const,
    registers: [this.registry],
  });

  readonly orders = new Counter({
    name: 'gatepass_orders_total',
    help: 'Order outcomes: paid, refunded, expired, cancelled, failed',
    labelNames: ['outcome'] as const,
    registers: [this.registry],
  });

  readonly checkIns = new Counter({
    name: 'gatepass_checkin_scans_total',
    help: 'Door scans by result',
    labelNames: ['result'] as const,
    registers: [this.registry],
  });

  readonly queueJobs = new Gauge({
    name: 'gatepass_queue_jobs',
    help: 'Background jobs by queue and state (sampled at scrape time)',
    labelNames: ['queue', 'state'] as const,
    registers: [this.registry],
  });

  readonly socketClients = new Gauge({
    name: 'gatepass_socket_clients',
    help: 'Connected Socket.IO clients on this instance',
    registers: [this.registry],
  });

  private readonly samplers: (() => Promise<void> | void)[] = [];

  constructor(opts: { defaultMetrics?: boolean } = {}) {
    if (opts.defaultMetrics ?? true)
      collectDefaultMetrics({ register: this.registry, prefix: 'gatepass_' });
  }

  /** Runs on every scrape, for values that are cheaper to read than to track. */
  sampleOnScrape(fn: () => Promise<void> | void) {
    this.samplers.push(fn);
  }

  /** Times every request, labelled by the route pattern that handled it. */
  httpMiddleware(): RequestHandler {
    return (req, res, next) => {
      const stop = this.httpDuration.startTimer();
      res.on('finish', () => {
        // The mount path (baseUrl) holds real ids, e.g. /orgs/6b10…/events: fold
        // them to ":id" so each route is one series, not one per organization.
        const route = req.route?.path
          ? `${req.baseUrl.replace(/\/[a-f0-9]{24}(?=\/|$)/g, '/:id')}${typeof req.route.path === 'string' ? req.route.path : ''}`
          : 'unmatched';
        stop({ method: req.method, route, status: `${Math.floor(res.statusCode / 100)}xx` });
      });
      next();
    };
  }

  /** GET /metrics. Disabled (404) without a token; constant-time token check. */
  handler(token: string | undefined): RequestHandler {
    return async (req, res) => {
      const given = req.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
      if (!token || !safeEqual(given, token)) {
        res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Not found' } });
        return;
      }
      await Promise.allSettled(this.samplers.map((s) => s()));
      res.type(this.registry.contentType).send(await this.registry.metrics());
    };
  }
}

function safeEqual(a: string, b: string): boolean {
  let diff = a.length ^ b.length;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}
