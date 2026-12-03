import { createApp, type AppConfig, type AppDependencies } from '../src/app.js';
import { createLogger } from '../src/lib/logger.js';
import { UserModel } from '../src/modules/users/user.model.js';
import { buildServices } from './redis.js';

export const testConfig: AppConfig = {
  CORS_ORIGINS: ['http://localhost:5173'],
  JWT_ACCESS_SECRET: 'test-secret-that-is-at-least-32-characters-long',
  ACCESS_TOKEN_TTL_SECONDS: 900,
  REFRESH_TOKEN_TTL_DAYS: 7,
  COOKIE_SECURE: false,
  TRUST_PROXY: 1,
  APP_URL: 'http://localhost:5173',
  EMAIL_VERIFICATION_REQUIRED: true,
};

/**
 * Pass `services` (from buildServices) to share holds/orders with the test;
 * otherwise fresh ones are built. Redis connects lazily, only for tests that use it.
 */
export function buildTestApp(
  overrides: Partial<AppDependencies> & { services?: ReturnType<typeof buildServices> } = {},
) {
  const { services = buildServices(), ...rest } = overrides;
  return createApp({
    logger: createLogger({ level: 'silent' }),
    config: testConfig,
    healthChecks: { mongo: async () => {}, redis: async () => {} },
    holds: services.holds,
    orders: services.orders,
    payments: { provider: services.provider, jobs: services.jobs },
    tickets: services.tickets,
    checkIn: services.checkIn,
    accountJobs: services.jobs,
    payouts: services.payouts,
    ...rest,
  });
}

import request from 'supertest';
import type { Express } from 'express';

export const PASSWORD = 'correct-horse-battery';

/**
 * Registers a user and returns a cookie-carrying agent signed in as them.
 * The email counts as verified (as if they clicked the link) unless
 * `verified: false`, so tests about other features can buy and create orgs.
 */
export async function signUp(
  app: Express,
  email: string,
  name = email.split('@')[0]!,
  { verified = true }: { verified?: boolean } = {},
) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/register').send({ email, name, password: PASSWORD });
  if (res.status !== 201)
    throw new Error(`signUp failed: ${res.status} ${JSON.stringify(res.body)}`);
  if (verified) {
    await UserModel.updateOne({ email }, { $set: { emailVerifiedAt: new Date() } });
  }
  return { agent, user: res.body.user as { id: string; email: string; name: string } };
}

/** Reads a Set-Cookie header into { name: { value, attributes } }. */
export function parseSetCookie(header: string | string[] | undefined) {
  const list = Array.isArray(header) ? header : header ? [header] : [];
  return Object.fromEntries(
    list.map((cookie) => {
      const [pair = '', ...attrs] = cookie.split(';').map((part) => part.trim());
      const eq = pair.indexOf('=');
      return [
        pair.slice(0, eq),
        { value: pair.slice(eq + 1), attrs: attrs.map((a) => a.toLowerCase()) },
      ];
    }),
  );
}
