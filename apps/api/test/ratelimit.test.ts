import express from 'express';
import { Redis } from 'ioredis';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { RateLimiter, byIp, byUser, waitText } from '../src/lib/rateLimit.js';
import { errorHandler } from '../src/middleware/errorHandler.js';
import { PASSWORD, buildTestApp } from './helpers.js';
import { TEST_PREFIX, requireRedis, testRedis } from './redis.js';

beforeAll(requireRedis);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const limiter = () => new RateLimiter(testRedis(), `${TEST_PREFIX}rl${++n}:`);

describe('waitText', () => {
  it('reads naturally', () => {
    expect([1, 45, 60, 61, 900].map(waitText)).toEqual([
      '1 second',
      '45 seconds',
      '1 minute',
      '2 minutes',
      '15 minutes',
    ]);
  });
});

describe('sliding window', () => {
  it('allows up to the limit, then frees up as old hits age out', async () => {
    const rl = limiter();
    const rule = { name: 't', limit: 3, windowMs: 300 };
    const results = [];
    for (let i = 0; i < 4; i++) results.push(await rl.hit(rule, 'k'));
    expect(results.map((r) => r.allowed)).toEqual([true, true, true, false]);
    expect(results.map((r) => r.remaining)).toEqual([2, 1, 0, 0]);
    expect(results[3]!.retryMs).toBeGreaterThan(0);
    expect(results[3]!.retryMs).toBeLessThanOrEqual(300);

    await sleep(320);
    expect((await rl.hit(rule, 'k')).allowed).toBe(true);
  });

  it('counts keys separately and holds under concurrency', async () => {
    const rl = limiter();
    const rule = { name: 't', limit: 5, windowMs: 10_000 };
    const burst = await Promise.all(Array.from({ length: 20 }, () => rl.hit(rule, 'a')));
    expect(burst.filter((r) => r.allowed)).toHaveLength(5);
    expect((await rl.hit(rule, 'b')).allowed).toBe(true);
  });
});

describe('middleware', () => {
  function appWith(rl: RateLimiter, rules: Parameters<RateLimiter['middleware']>[0]) {
    const app = express();
    app.use((req, _res, next) => {
      const user = req.get('x-test-user');
      if (user) req.auth = { userId: user };
      next();
    });
    app.get('/', rl.middleware(rules), (_req, res) => {
      res.json({ ok: true });
    });
    app.use(errorHandler);
    return app;
  }

  it('answers 429 with Retry-After and rate-limit headers', async () => {
    const app = appWith(limiter(), [{ name: 'ip', limit: 2, windowMs: 60_000, key: byIp }]);
    const first = await request(app).get('/');
    expect(first.headers['ratelimit-limit']).toBe('2');
    expect(first.headers['ratelimit-remaining']).toBe('1');
    await request(app).get('/');
    const blocked = await request(app).get('/');
    expect(blocked.status).toBe(429);
    expect(blocked.body.error).toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      details: { retryAfterSeconds: 60 },
    });
    expect(blocked.body.error.message).toBe('Too many requests. Try again in 1 minute.');
    expect(blocked.headers['retry-after']).toBe('60');
  });

  it('limits per user, and skips the rule for anonymous requests', async () => {
    const app = appWith(limiter(), [{ name: 'user', limit: 1, windowMs: 60_000, key: byUser }]);
    expect((await request(app).get('/').set('x-test-user', 'alice')).status).toBe(200);
    expect((await request(app).get('/').set('x-test-user', 'alice')).status).toBe(429);
    expect((await request(app).get('/').set('x-test-user', 'bob')).status).toBe(200);
    expect((await request(app).get('/')).status).toBe(200);
    expect((await request(app).get('/')).status).toBe(200);
  });

  it('lets requests through when Redis is down', async () => {
    const broken = new Redis('redis://127.0.0.1:1', {
      lazyConnect: true,
      maxRetriesPerRequest: 0,
      retryStrategy: () => null,
      enableOfflineQueue: false,
    });
    broken.on('error', () => {});
    const app = appWith(new RateLimiter(broken), [
      { name: 'ip', limit: 1, windowMs: 60_000, key: byIp },
    ]);
    for (let i = 0; i < 3; i++) expect((await request(app).get('/')).status).toBe(200);
    broken.disconnect();
  });
});

describe('API limits', () => {
  it('stops password guessing against one account, per account and per address', async () => {
    const app = buildTestApp({ rateLimiter: limiter() });
    await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'ada@example.com', name: 'Ada', password: PASSWORD });

    const guess = (email: string) =>
      request(app).post('/api/v1/auth/login').send({ email, password: 'wrong-password' });
    for (let i = 0; i < 10; i++) expect((await guess('ada@example.com')).status).toBe(401);

    const blocked = await guess('ADA@example.com');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBeTruthy();
    // Even the right password waits: the attacker can't tell they found it.
    const right = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'ada@example.com', password: PASSWORD });
    expect(right.status).toBe(429);
    // Other accounts are unaffected (until the per-address limit).
    expect((await guess('someone-else@example.com')).status).toBe(401);
  });

  it('limits sign-ups per address', async () => {
    const app = buildTestApp({ rateLimiter: limiter() });
    const statuses = [];
    for (let i = 0; i < 11; i++) {
      statuses.push(
        (
          await request(app)
            .post('/api/v1/auth/register')
            .send({ email: `user${i}@example.com`, name: 'U', password: PASSWORD })
        ).status,
      );
    }
    expect(statuses.slice(0, 10).every((s) => s === 201)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});
