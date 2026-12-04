import type { RequestHandler } from 'express';
import { AppError, UnauthorizedError } from '../lib/errors.js';
import { UserModel } from '../modules/users/user.model.js';

/** True when the user is listed in PLATFORM_ADMIN_EMAILS and has confirmed that address. */
export async function isPlatformAdmin(userId: string, emails: readonly string[]) {
  if (emails.length === 0) return false;
  const user = await UserModel.findById(userId)
    .select({ email: 1, emailVerifiedAt: 1, deletedAt: 1 })
    .lean();
  return Boolean(user && !user.deletedAt && user.emailVerifiedAt && emails.includes(user.email));
}

/**
 * GatePass's own staff, who see every organization's balance and bank
 * details to pay them. Runs after `authenticate`. Anyone else gets 404, so
 * the admin area can't be discovered.
 */
export function requirePlatformAdmin(emails: readonly string[]): RequestHandler {
  return async (req, _res, next) => {
    if (!req.auth) throw new UnauthorizedError();
    if (!(await isPlatformAdmin(req.auth.userId, emails))) {
      throw new AppError(404, 'NOT_FOUND', 'Not found');
    }
    next();
  };
}
