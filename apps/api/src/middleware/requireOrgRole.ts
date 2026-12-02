import type { RequestHandler } from 'express';
import { ForbiddenError, NotFoundError, UnauthorizedError } from '../lib/errors.js';
import { objectId } from '../lib/validation.js';
import { MembershipModel } from '../modules/orgs/membership.model.js';
import { roleAtLeast, type Role } from '../modules/orgs/roles.js';

/**
 * Resolves the tenant for routes under `/orgs/:orgId` and enforces a minimum
 * role. Runs after `authenticate`. Sets `req.tenant`, which downstream code
 * uses as the only source of `orgId` for tenant-scoped queries.
 *
 * Non-members get 404 rather than 403 so org ids cannot be probed.
 * Membership is read on every request, so role changes apply immediately.
 */
/**
 * Checks the role already resolved by `requireOrgRole`, for routers mounted
 * below an org that need a higher role on some routes.
 */
export function minRole(minimum: Role): RequestHandler {
  return (req, _res, next) => {
    if (!req.tenant) throw new UnauthorizedError();
    if (!roleAtLeast(req.tenant.role, minimum)) {
      throw new ForbiddenError(`Requires the ${minimum} role or higher`);
    }
    next();
  };
}

export function requireOrgRole(minimum: Role): RequestHandler {
  return async (req, _res, next) => {
    if (!req.auth) throw new UnauthorizedError();
    const parsed = objectId.safeParse(req.params.orgId);
    if (!parsed.success) throw new NotFoundError('Organization not found');

    const membership = await MembershipModel.findOne({
      orgId: parsed.data,
      userId: req.auth.userId,
    }).lean();
    if (!membership) throw new NotFoundError('Organization not found');
    if (!roleAtLeast(membership.role, minimum)) {
      throw new ForbiddenError(`Requires the ${minimum} role or higher`);
    }

    req.tenant = { orgId: parsed.data, role: membership.role };
    next();
  };
}
