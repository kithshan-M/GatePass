import type { RequestHandler, Router } from 'express';
import { RateLimiter, byEmail, byIp, byUser, type RateLimitRule } from '../lib/rateLimit.js';

const MINUTE = 60_000;

/**
 * Every rate limit in one place. Limits are generous for real use and tight
 * where abuse is cheap for an attacker and costly for us:
 *   - sign-in: per address and per targeted account (password guessing)
 *   - registration: per address (account spam)
 *   - holds and checkout: per user (seat squatting, payment-intent spam)
 *   - account emails: per address and per account (inbox flooding)
 *   - password and email changes: per user (they check the password, so a
 *     stolen session must not become a way to guess it)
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
  forgotIp: { name: 'forgot-ip', limit: 10, windowMs: 60 * MINUTE, key: byIp },
  forgotAccount: { name: 'forgot-account', limit: 3, windowMs: 60 * MINUTE, key: byEmail },
  accountLinks: { name: 'account-link-ip', limit: 30, windowMs: 15 * MINUTE, key: byIp },
  verifyResend: { name: 'verify-resend-user', limit: 5, windowMs: 60 * MINUTE, key: byUser },
  accountChange: { name: 'account-change-user', limit: 10, windowMs: 15 * MINUTE, key: byUser },
  payoutLinks: { name: 'payout-links-user', limit: 20, windowMs: 15 * MINUTE, key: byUser },
  // Each quote can test a promo code: enough to try a few, not to guess them.
  quote: { name: 'quote-user', limit: 60, windowMs: 15 * MINUTE, key: byUser },
  // Each sends an email to an address the sender chooses.
  transfers: { name: 'transfers-user', limit: 10, windowMs: 60 * MINUTE, key: byUser },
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
  api.post('/auth/password/forgot', limit(RULES.forgotIp, RULES.forgotAccount));
  api.post(
    ['/auth/password/reset', '/auth/email/verify', '/auth/email/change/confirm'],
    limit(RULES.accountLinks),
  );
  api.post('/auth/email/verify/resend', limit(RULES.verifyResend));
  api.post(['/auth/password/change', '/auth/email/change'], limit(RULES.accountChange));
  // Each one calls Stripe.
  api.post(
    ['/orgs/:orgId/payouts/onboarding', '/orgs/:orgId/payouts/dashboard'],
    limit(RULES.payoutLinks),
  );
  api.get(['/events', '/events/:eventId/seats'], limit(RULES.catalog));
  api.use('/events/:eventId/hold', limit(RULES.holds));
  api.post('/events/:eventId/checkout', limit(RULES.checkout));
  api.get('/events/:eventId/quote', limit(RULES.quote));
  api.post('/tickets/:ticketId/transfer', limit(RULES.transfers));
  api.post(['/transfers/preview', '/transfers/claim'], limit(RULES.accountLinks));
  api.post('/orders/:orderId/simulate', limit(RULES.payments));
  api.post('/orgs/:orgId/events/:eventId/check-in/scan', limit(RULES.scan));
  // A sync carries up to 500 scans; door lists are large: both stay generous.
  api.post('/orgs/:orgId/events/:eventId/check-in/sync', limit(RULES.scan));
}
