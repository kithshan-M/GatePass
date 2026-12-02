import { Writable } from 'node:stream';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/lib/logger.js';
import { PASSWORD, buildTestApp } from './helpers.js';

describe('health endpoints', () => {
  it('GET /health/live returns ok', async () => {
    const res = await request(buildTestApp()).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok' });
  });

  it('GET /health/ready returns 200 when all dependencies are up', async () => {
    const res = await request(buildTestApp()).get('/health/ready');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: 'ok', dependencies: { mongo: 'up', redis: 'up' } });
  });

  it('GET /health/ready returns 503 when a dependency is down', async () => {
    const app = buildTestApp({
      healthChecks: {
        mongo: async () => {},
        redis: async () => {
          throw new Error('connection refused');
        },
      },
    });
    const res = await request(app).get('/health/ready');
    expect(res.status).toBe(503);
    expect(res.body.dependencies).toEqual({ mongo: 'up', redis: 'down' });
  });
});

describe('request handling', () => {
  it('returns a JSON 404 with a request id for unknown routes', async () => {
    const res = await request(buildTestApp()).get('/api/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('propagates a well-formed incoming request id', async () => {
    const res = await request(buildTestApp()).get('/health/live').set('x-request-id', 'abc-123');
    expect(res.headers['x-request-id']).toBe('abc-123');
  });

  it('replaces a malformed incoming request id', async () => {
    const res = await request(buildTestApp())
      .get('/health/live')
      .set('x-request-id', 'bad id with spaces');
    expect(res.headers['x-request-id']).not.toBe('bad id with spaces');
  });

  it('returns 400 for malformed JSON bodies', async () => {
    const res = await request(buildTestApp())
      .post('/api/v1')
      .set('content-type', 'application/json')
      .send('{"broken":');
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BAD_REQUEST');
  });

  it('sets security headers and hides x-powered-by', async () => {
    const res = await request(buildTestApp()).get('/health/live');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });
});

describe('request logs', () => {
  it('never contain session tokens or passwords', async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        lines.push(String(chunk));
        cb();
      },
    });
    const app = buildTestApp({ logger: createLogger({ level: 'info' }, sink) });
    const agent = request.agent(app);
    await agent
      .post('/api/v1/auth/register')
      .send({ email: 'log@example.com', name: 'Log', password: PASSWORD });
    await agent.post('/api/v1/auth/refresh');
    await agent.get('/api/v1/auth/me');

    const log = lines.join('');
    expect(lines.length).toBeGreaterThanOrEqual(3);
    expect(log).toContain('[redacted]');
    expect(log).not.toMatch(/gp_access=ey/);
    expect(log).not.toMatch(/gp_refresh=[A-Za-z0-9_-]{20}/);
    expect(log).not.toContain(PASSWORD);
  });
});
