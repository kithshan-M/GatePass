import type { RequestHandler } from 'express';
import { ForbiddenError } from '../lib/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * CSRF defence for cookie-based auth, on top of SameSite=Lax cookies:
 * state-changing requests from a browser must come from an allowed origin.
 * Requests with no Origin header (curl, server-to-server, tests) are allowed
 * because browsers always send Origin on cross-site POST/PATCH/DELETE.
 */
export function originCheck(allowedOrigins: string[]): RequestHandler {
  const allowed = new Set(allowedOrigins);
  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) return next();
    const origin = req.get('origin');
    if (origin && !allowed.has(origin)) {
      return next(new ForbiddenError('Cross-origin request blocked'));
    }
    next();
  };
}
