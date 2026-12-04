import type { Redis } from 'ioredis';
import type { Request, RequestHandler } from 'express';
import { AppError } from './errors.js';

/**
 * Sliding-window rate limiting in Redis, so limits hold across every API
 * instance. Each key is a sorted set of request timestamps; one atomic script
 * drops entries older than the window, counts, and records the new request
 * only if it is allowed.
 */
const SLIDING_WINDOW = `
local key, now, window, limit, member = KEYS[1], tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, '-inf', now - window)
local count = redis.call('ZCARD', key)
if count >= limit then
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  return { 0, count, tonumber(oldest[2]) + window - now }
end
redis.call('ZADD', key, now, member)
redis.call('PEXPIRE', key, window)
return { 1, count + 1, 0 }
`;

export interface RateLimitRule {
  /** Short name, part of the Redis key and the metrics label, e.g. "login-ip". */
  name: string;
  limit: number;
  windowMs: number;
  /** What to count against. Return null to skip this rule for the request. */
  key: (req: Request) => string | null;
}

export class RateLimiter {
  private seq = 0;

  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'gp:rl:',
  ) {
    if (!('rateLimitHit' in this.redis)) {
      this.redis.defineCommand('rateLimitHit', { numberOfKeys: 1, lua: SLIDING_WINDOW });
    }
  }

  /** Counts a hit. Returns whether it is allowed and, if not, how long to wait. */
  async hit(rule: Pick<RateLimitRule, 'name' | 'limit' | 'windowMs'>, key: string) {
    const now = Date.now();
    const member = `${now}-${process.pid}-${this.seq++}`;
    const [allowed, count, retryMs] = (await (
      this.redis as unknown as {
        rateLimitHit: (...a: (string | number)[]) => Promise<[number, number, number]>;
      }
    ).rateLimitHit(
      `${this.prefix}${rule.name}:${key}`,
      now,
      rule.windowMs,
      rule.limit,
      member,
    )) as [number, number, number];
    return { allowed: allowed === 1, remaining: Math.max(rule.limit - count, 0), retryMs };
  }

  /**
   * Middleware enforcing every rule. Fails open if Redis is unreachable: an
   * outage of the limiter shouldn't take the whole API down with it.
   */
  middleware(rules: RateLimitRule[], onLimited?: (rule: RateLimitRule) => void): RequestHandler {
    return async (req, res, next) => {
      for (const rule of rules) {
        const key = rule.key(req);
        if (key === null) continue;
        let result;
        try {
          result = await this.hit(rule, key);
        } catch (err) {
          req.log?.warn({ err, rule: rule.name }, 'Rate limiter unavailable; allowing request');
          continue;
        }
        res.setHeader('RateLimit-Limit', rule.limit);
        res.setHeader('RateLimit-Remaining', result.remaining);
        if (!result.allowed) {
          const seconds = Math.max(1, Math.ceil(result.retryMs / 1000));
          res.setHeader('Retry-After', seconds);
          onLimited?.(rule);
          throw new AppError(
            429,
            'TOO_MANY_REQUESTS',
            `Too many requests. Try again in ${waitText(seconds)}.`,
            { retryAfterSeconds: seconds },
          );
        }
      }
      next();
    };
  }
}

/** "1 second", "45 seconds", "1 minute", "15 minutes". */
export function waitText(seconds: number): string {
  if (seconds < 60) return `${seconds} second${seconds === 1 ? '' : 's'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minute${minutes === 1 ? '' : 's'}`;
}

/** The client's address. Behind a proxy this relies on Express's `trust proxy` setting. */
export const byIp = (req: Request) => req.ip ?? 'unknown';
/** The signed-in user, when there is one. */
export const byUser = (req: Request) => req.auth?.userId ?? null;
/** The email a sign-in attempt targets, normalized. */
export const byEmail = (req: Request) => {
  const email = (req.body as { email?: unknown } | undefined)?.email;
  return typeof email === 'string' ? email.trim().toLowerCase().slice(0, 254) : null;
};
