import type { RequestHandler } from 'express';
import { AppError, ForbiddenError, NotFoundError, UnauthorizedError } from '../lib/errors.js';
import { objectId } from '../lib/validation.js';
import { MembershipModel } from '../modules/orgs/membership.model.js';
import { OrganizationModel } from '../modules/orgs/organization.model.js';
import { roleAtLeast, type Role } from '../modules/orgs/roles.js';
import { UserModel } from '../modules/users/user.model.js';

export const twoFactorRequired = () =>
  new AppError(
    403,
    'TWO_FACTOR_REQUIRED',
    'This organization requires two-step sign-in for owners and admins. Turn it on in your account settings.',
  );

function refuse(tenant: NonNullable<Express.Request['tenant']>, minimum: Role): never {
  // Their real role would do: say what is missing, rather than "not allowed".
  if (tenant.restrictedFrom && roleAtLeast(tenant.restrictedFrom, minimum)) {
    throw twoFactorRequired();
  }
  throw new ForbiddenError(`Requires the ${minimum} role or higher`);
}

/**
 * Checks the role already resolved by `requireOrgRole`, for routers mounted
 * below an org that need a higher role on some routes.
 */
export function minRole(minimum: Role): RequestHandler {
  return (req, _res, next) => {
    if (!req.tenant) throw new UnauthorizedError();
    if (!roleAtLeast(req.tenant.role, minimum)) refuse(req.tenant, minimum);
    next();
  };
}

/**
 * Resolves the tenant for routes under `/orgs/:orgId` and enforces a minimum
 * role. Runs after `authenticate`. Sets `req.tenant`, which downstream code
 * uses as the only source of `orgId` for tenant-scoped queries.
 *
 * Non-members get 404 rather than 403 so org ids cannot be probed.
 * Membership is read on every request, so role changes apply immediately.
 *
 * When the organization requires two-step sign-in, an owner or admin
 * without it acts as staff (door work only) until they turn it on; routes
 * that need more answer 403 TWO_FACTOR_REQUIRED. Every role check
 * downstream, including the services', sees the reduced role.
 */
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

    let tenant: NonNullable<Express.Request['tenant']> = {
      orgId: parsed.data,
      role: membership.role,
    };
    if (roleAtLeast(membership.role, 'admin')) {
      const [org, user] = await Promise.all([
        OrganizationModel.findById(parsed.data).select({ requireTwoFactor: 1 }).lean(),
        UserModel.findById(req.auth.userId).select({ twoFactorEnabledAt: 1 }).lean(),
      ]);
      if (org?.requireTwoFactor && !user?.twoFactorEnabledAt) {
        tenant = { ...tenant, role: 'staff', restrictedFrom: membership.role };
      }
    }

    req.tenant = tenant;
    if (!roleAtLeast(tenant.role, minimum)) refuse(tenant, minimum);
    next();
  };
}
