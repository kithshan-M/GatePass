import type { RequestHandler } from 'express';
import { AppError } from '../lib/errors.js';
import { UserModel } from '../modules/users/user.model.js';

/**
 * Refuses the request (403 EMAIL_NOT_VERIFIED) when the signed-in user hasn't
 * confirmed their email address. Anonymous requests pass through, so the
 * route's own authentication still answers 401 for them.
 *
 * Used for checkout (tickets are delivered by email) and for creating an
 * organization (organizers must be reachable). Browsing and picking seats
 * stay open.
 */
export function createRequireVerifiedEmail(enabled: boolean): RequestHandler {
  return async (req, _res, next) => {
    if (!enabled || !req.auth) return next();
    const user = await UserModel.findById(req.auth.userId).select({ emailVerifiedAt: 1 }).lean();
    if (user && user.emailVerifiedAt == null) {
      throw new AppError(
        403,
        'EMAIL_NOT_VERIFIED',
        'Confirm your email address first. We sent you a link when you signed up.',
      );
    }
    next();
  };
}
