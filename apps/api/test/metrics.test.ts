import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { Metrics } from '../src/lib/metrics.js';
import { RateLimiter } from '../src/lib/rateLimit.js';
import { CheckInService } from '../src/modules/checkin/checkin.service.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { createLogger } from '../src/lib/logger.js';
import { PASSWORD, buildTestApp, signUp, testConfig } from './helpers.js';
import { TEST_PREFIX, buildServices, requireRedis, testRedis } from './redis.js';

beforeAll(requireRedis);

const TOKEN = 'metrics-token-for-tests-123';
const scrape = (app: ReturnType<typeof buildTestApp>) =>
  request(app).get('/metrics').set('Authorization', `Bearer ${TOKEN}`);

describe('/metrics', () => {
  it('is hidden without the right token, and off when no token is configured', async () => {
    const metrics = new Metrics({ defaultMetrics: false });
    const off = buildTestApp({ metrics });
    expect(
      (await request(off).get('/metrics').set('Authorization', `Bearer ${TOKEN}`)).status,
    ).toBe(404);

    const on = buildTestApp({ metrics, config: { ...testConfig, METRICS_TOKEN: TOKEN } });
    expect((await request(on).get('/metrics')).status).toBe(404);
    expect(
      (await request(on).get('/metrics').set('Authorization', 'Bearer wrong-token-value-xx'))
        .status,
    ).toBe(404);
    const ok = await scrape(on);
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toMatch(/^text\/plain/);
  });

  it('labels requests by route pattern, never by real ids', async () => {
    const metrics = new Metrics({ defaultMetrics: false });
    const app = buildTestApp({ metrics, config: { ...testConfig, METRICS_TOKEN: TOKEN } });
    const { agent } = await signUp(app, 'm@example.com');
    const orgId = (await agent.post('/api/v1/orgs').send({ name: 'Metrics Org' })).body.org.id;
    await agent.get(`/api/v1/orgs/${orgId}`);
    await agent.get(`/api/v1/orgs/${orgId}/venues`);
    await request(app).get('/no/such/route/64b7f0c2a1b2c3d4e5f60718');

    const text = (await scrape(app)).text;
    expect(text).toMatch(
      /gatepass_http_request_duration_seconds_count\{method="GET",route="\/api\/v1\/orgs\/:orgId",status="2xx"\} 1/,
    );
    expect(text).toMatch(/route="\/api\/v1\/orgs\/:id\/venues\/",status="2xx"/);
    expect(text).toMatch(/route="unmatched",status="4xx"/);
    expect(text).not.toContain(orgId);
    expect(text).not.toContain('64b7f0c2a1b2c3d4e5f60718');
  });

  it('counts rate-limit refusals by rule', async () => {
    const metrics = new Metrics({ defaultMetrics: false });
    const app = buildTestApp({
      metrics,
      config: { ...testConfig, METRICS_TOKEN: TOKEN },
      rateLimiter: new RateLimiter(testRedis(), `${TEST_PREFIX}mrl:`),
    });
    await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'x@example.com', name: 'X', password: PASSWORD });
    for (let i = 0; i < 11; i++) {
      await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'x@example.com', password: 'nope-nope' });
    }
    expect((await scrape(app)).text).toContain(
      'gatepass_rate_limited_total{rule="login-account"} 1',
    );
  });

  it('counts business outcomes and samples values at scrape time', async () => {
    const metrics = new Metrics({ defaultMetrics: false });
    const services = buildServices();
    // Same wiring as production: the services report into the metrics.
    const orders = new OrdersService({
      holds: services.holds,
      store: services.store,
      provider: services.provider,
      jobs: services.jobs,
      graceSeconds: 300,
      logger: createLogger({ level: 'silent' }),
      metrics,
    });
    services.jobs.orders = orders;
    const checkIn = new CheckInService({
      tokens: services.tokens,
      broadcaster: services.broadcaster,
      logger: createLogger({ level: 'silent' }),
      metrics,
    });
    const app = buildTestApp({
      services: { ...services, orders, checkIn },
      metrics,
      config: { ...testConfig, METRICS_TOKEN: TOKEN },
    });
    let sampled = 0;
    metrics.sampleOnScrape(() => {
      sampled++;
      metrics.queueJobs.set({ queue: 'orders', state: 'waiting' }, 7);
    });

    const { agent: owner } = await signUp(app, 'owner@example.com');
    const { agent: buyer } = await signUp(app, 'buyer@example.com');
    const orgId = (await owner.post('/api/v1/orgs').send({ name: 'Org' })).body.org.id;
    const venueId = (
      await owner.post(`/api/v1/orgs/${orgId}/venues`).send({
        name: 'Hall',
        address: { line1: '1 Road', city: 'Colombo', country: 'LK' },
        timezone: 'Asia/Colombo',
        seatMap: {
          width: 1000,
          height: 700,
          sections: [
            {
              kind: 'ga',
              id: 'pit',
              name: 'Pit',
              x: 100,
              y: 150,
              width: 200,
              height: 100,
              capacity: 50,
            },
          ],
        },
      })
    ).body.venue.id;
    const start = new Date(Date.now() + 5 * 86_400_000);
    const eventId = (
      await owner.post(`/api/v1/orgs/${orgId}/events`).send({
        venueId,
        title: 'Gig',
        category: 'music',
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 3_600_000).toISOString(),
        currency: 'USD',
        tiers: [{ id: 'pit', name: 'Pit', price: 1000, sectionIds: ['pit'] }],
      })
    ).body.event.id;
    await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`);
    await buyer.put(`/api/v1/events/${eventId}/hold/standing/pit`).send({ quantity: 1 });
    const order = (
      await buyer.post(`/api/v1/events/${eventId}/checkout`).set('Idempotency-Key', 'metrics-key-1')
    ).body.order;
    await buyer.post(`/api/v1/orders/${order.id}/simulate`).send({ outcome: 'succeed' });
    const [ticket] = (await buyer.get('/api/v1/tickets')).body.tickets;
    await owner
      .post(`/api/v1/orgs/${orgId}/events/${eventId}/check-in/scan`)
      .send({ qr: ticket.qr });
    await owner
      .post(`/api/v1/orgs/${orgId}/events/${eventId}/check-in/scan`)
      .send({ qr: ticket.qr });

    const text = (await scrape(app)).text;
    expect(text).toContain('gatepass_orders_total{outcome="paid"} 1');
    expect(text).toContain('gatepass_checkin_scans_total{result="admitted"} 1');
    expect(text).toContain('gatepass_checkin_scans_total{result="already_checked_in"} 1');
    expect(text).toContain('gatepass_queue_jobs{queue="orders",state="waiting"} 7');
    expect(sampled).toBe(1);
  });
});
