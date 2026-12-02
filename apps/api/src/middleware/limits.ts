import type { RequestHandler, Router } from 'express';
import { RateLimiter, byEmail, byIp, byUser, type RateLimitRule } from '../lib/rateLimit.js';

const MINUTE = 60_000;

/**
 * Every rate limit in one place. Limits are generous for real use and tight
 * where abuse is cheap for an attacker and costly for us:
 *   - sign-in: per address and per targeted account (password guessing)
 *   - registration: per address (account spam)
 *   - holds and checkout: per user (seat squatting, payment-intent spam)
 */
export const RULES = {
  global: { name: 'global-ip', limit: 1200, windowMs: MINUTE, key: byIp },
  loginIp: { name: 'login-ip', limit: 30, windowMs: 15 * MINUTE, key: byIp },
  loginAccount: { name: 'login-account', limit: 10, windowMs: 15 * MINUTE, key: byEmail },
  register: { name: 'register-ip', limit: 10, windowMs: 60 * MINUTE, key: byIp },
  refresh: { name: 'refresh-ip', limit: 120, windowMs: 15 * MINUTE, key: byIp },
  catalog: { name: 'catalog-ip', limit: 300, windowMs: MINUTE, key: byIp },
  holds: { name: 'holds-user', limit: 120, windowMs: MINUTE, key: byUser },
  checkout: { name: 'checkout-user', limit: 20, windowMs: MINUTE, key: byUser },
  payments: { name: 'payments-user', limit: 30, windowMs: MINUTE, key: byUser },
  scan: { name: 'scan-user', limit: 600, windowMs: MINUTE, key: byUser },
} satisfies Record<string, RateLimitRule>;

/**
 * Mounts the limits on the API router, ahead of the routes they protect.
 * Without a limiter (most tests) nothing is mounted.
 */
export function applyRateLimits(
  api: Router,
  limiter: RateLimiter | undefined,
  onLimited?: (rule: RateLimitRule) => void,
) {
  if (!limiter) return;
  const limit = (...rules: RateLimitRule[]): RequestHandler => limiter.middleware(rules, onLimited);

  api.use(limit(RULES.global));
  api.post('/auth/login', limit(RULES.loginIp, RULES.loginAccount));
  api.post('/auth/register', limit(RULES.register));
  api.post('/auth/refresh', limit(RULES.refresh));
  api.get(['/events', '/events/:eventId/seats'], limit(RULES.catalog));
  api.use('/events/:eventId/hold', limit(RULES.holds));
  api.post('/events/:eventId/checkout', limit(RULES.checkout));
  api.post('/orders/:orderId/simulate', limit(RULES.payments));
  api.post('/orgs/:orgId/events/:eventId/check-in/scan', limit(RULES.scan));
}
