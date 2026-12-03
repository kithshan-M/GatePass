import { randomBytes } from 'node:crypto';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  validationFailed,
} from '../../lib/errors.js';
import { isDuplicateKeyError } from '../../lib/mongoErrors.js';
import { UserModel } from '../users/user.model.js';
import { MembershipModel } from './membership.model.js';
import { OrganizationModel, toPublicOrg } from './organization.model.js';
import type { Role } from './roles.js';

/** Who is acting, within the org resolved by `requireOrgRole`. */
export interface Actor {
  userId: string;
  orgId: string;
  role: Role;
}

export function slugify(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '');
  return base.length >= 3 ? base : `org-${base}`.replace(/-+$/, '');
}

const CHANGED = 'This membership was changed by someone else. Reload and try again.';

export class OrgsService {
  async create(userId: string, input: { name: string; slug?: string }) {
    const org = await this.insertWithUniqueSlug(userId, input);
    try {
      await MembershipModel.create({ orgId: org._id, userId, role: 'owner' });
    } catch (err) {
      // Standalone MongoDB has no multi-document transactions; compensate instead.
      await OrganizationModel.deleteOne({ _id: org._id });
      throw err;
    }
    return { org: toPublicOrg(org), role: 'owner' as const };
  }

  async get(orgId: string) {
    const org = await OrganizationModel.findById(orgId);
    if (!org) throw new NotFoundError('Organization not found');
    return toPublicOrg(org);
  }

  /**
   * Renames the organization and/or changes its two-step sign-in rule.
   * Only owners change the rule, and only once they use two-step sign-in
   * themselves (otherwise they would lock themselves out of their own role).
   * Returns the organization before and after, for the audit log.
   */
  async update(actor: Actor, input: { name?: string; requireTwoFactor?: boolean }) {
    if (input.requireTwoFactor !== undefined) {
      if (actor.role !== 'owner') {
        throw new ForbiddenError('Only owners can change the two-step sign-in rule');
      }
      if (input.requireTwoFactor) {
        const me = await UserModel.findById(actor.userId).select({ twoFactorEnabledAt: 1 }).lean();
        if (!me?.twoFactorEnabledAt) {
          throw validationFailed(
            [
              {
                path: 'requireTwoFactor',
                message: 'turn on two-step sign-in for your own account first',
              },
            ],
            'Turn on two-step sign-in for your own account first',
          );
        }
      }
    }
    const before = await OrganizationModel.findByIdAndUpdate(
      actor.orgId,
      { $set: input },
      { returnDocument: 'before' },
    );
    if (!before) throw new NotFoundError('Organization not found');
    const after = await OrganizationModel.findById(actor.orgId);
    if (!after) throw new NotFoundError('Organization not found');
    return { before: toPublicOrg(before), org: toPublicOrg(after) };
  }

  async listMembers(orgId: string) {
    const memberships = await MembershipModel.find({ orgId })
      .populate<{
        userId: { _id: unknown; email: string; name: string; twoFactorEnabledAt?: Date | null };
      }>('userId', 'email name twoFactorEnabledAt')
      .sort({ createdAt: 1 })
      .lean();
    return memberships
      .filter((m) => m.userId)
      .map((m) => ({
        user: { id: String(m.userId._id), email: m.userId.email, name: m.userId.name },
        role: m.role,
        twoFactor: m.userId.twoFactorEnabledAt != null,
        joinedAt: m.createdAt,
      }));
  }

  /** Adds an existing GatePass user. (Email invitations arrive with background jobs.) */
  async addMember(actor: Actor, input: { email: string; role: Role }) {
    if (input.role === 'owner' && actor.role !== 'owner') {
      throw new ForbiddenError('Only owners can add owners');
    }
    const user = await UserModel.findOne({ email: input.email });
    if (!user) throw new NotFoundError('No GatePass account uses that email');
    try {
      const membership = await MembershipModel.create({
        orgId: actor.orgId,
        userId: user._id,
        role: input.role,
      });
      if (input.role === 'owner') await this.gainOwner(actor.orgId);
      return {
        user: { id: user._id.toString(), email: user.email, name: user.name },
        role: membership.role,
        twoFactor: user.twoFactorEnabledAt != null,
        joinedAt: membership.createdAt,
      };
    } catch (err) {
      if (isDuplicateKeyError(err)) throw new ConflictError('That user is already a member');
      throw err;
    }
  }

  async changeRole(actor: Actor, targetUserId: string, role: Role) {
    const target = await this.findMembership(actor.orgId, targetUserId);
    if ((target.role === 'owner' || role === 'owner') && actor.role !== 'owner') {
      throw new ForbiddenError('Only owners can grant or remove the owner role');
    }
    const previousRole = target.role;
    if (previousRole === role) return { userId: targetUserId, role, previousRole };

    if (target.role === 'owner') {
      await this.loseOwner(actor.orgId, () =>
        MembershipModel.updateOne(
          { orgId: actor.orgId, _id: target._id, role: 'owner' },
          { $set: { role } },
        ).then((r) => r.modifiedCount === 1),
      );
    } else {
      const changed = await MembershipModel.updateOne(
        { orgId: actor.orgId, _id: target._id, role: target.role },
        { $set: { role } },
      );
      if (changed.modifiedCount === 0) throw new ConflictError(CHANGED);
      if (role === 'owner') await this.gainOwner(actor.orgId);
    }
    return { userId: targetUserId, role, previousRole };
  }

  /** Returns the role the member had, for the audit log. */
  async removeMember(actor: Actor, targetUserId: string): Promise<{ role: Role }> {
    const target = await this.findMembership(actor.orgId, targetUserId);
    const isSelf = targetUserId === actor.userId;
    if (!isSelf) {
      if (actor.role === 'staff') throw new ForbiddenError('Requires the admin role or higher');
      if (target.role === 'owner' && actor.role !== 'owner') {
        throw new ForbiddenError('Only owners can remove owners');
      }
    }
    if (target.role === 'owner') {
      await this.loseOwner(actor.orgId, () =>
        MembershipModel.deleteOne({ orgId: actor.orgId, _id: target._id, role: 'owner' }).then(
          (r) => r.deletedCount === 1,
        ),
      );
    } else {
      await MembershipModel.deleteOne({ orgId: actor.orgId, _id: target._id });
    }
    return { role: target.role };
  }

  private async findMembership(orgId: string, userId: string) {
    const membership = await MembershipModel.findOne({ orgId, userId });
    if (!membership) throw new NotFoundError('Member not found');
    return membership;
  }

  /**
   * Takes one owner away, keeping at least one. The counter is decremented
   * first, conditionally on more than one owner remaining (atomic in MongoDB),
   * and only then is the membership changed; if that change doesn't happen,
   * the count is restored. Concurrent demotions can't both pass.
   */
  private async loseOwner(orgId: string, change: () => Promise<boolean>) {
    await this.ensureOwnerCount(orgId);
    const reserved = await OrganizationModel.updateOne(
      { _id: orgId, ownerCount: { $gt: 1 } },
      { $inc: { ownerCount: -1 } },
    );
    if (reserved.modifiedCount === 0) {
      throw new ConflictError('An organization must keep at least one owner');
    }
    let changed = false;
    try {
      changed = await change();
    } finally {
      if (!changed) await OrganizationModel.updateOne({ _id: orgId }, { $inc: { ownerCount: 1 } });
    }
    if (!changed) throw new ConflictError(CHANGED);
  }

  private async gainOwner(orgId: string) {
    await this.ensureOwnerCount(orgId);
    await OrganizationModel.updateOne({ _id: orgId }, { $inc: { ownerCount: 1 } });
  }

  /** Organizations from before the counter existed get it filled in once. */
  private async ensureOwnerCount(orgId: string) {
    const org = await OrganizationModel.findById(orgId).select({ ownerCount: 1 }).lean();
    if (org && typeof org.ownerCount !== 'number') {
      const owners = await MembershipModel.countDocuments({ orgId, role: 'owner' });
      await OrganizationModel.updateOne(
        { _id: orgId, ownerCount: { $exists: false } },
        { $set: { ownerCount: owners } },
      );
    }
  }

  private async insertWithUniqueSlug(userId: string, input: { name: string; slug?: string }) {
    if (input.slug) {
      try {
        return await OrganizationModel.create({
          name: input.name,
          slug: input.slug,
          createdBy: userId,
          ownerCount: 1,
        });
      } catch (err) {
        if (isDuplicateKeyError(err)) throw new ConflictError('That slug is already taken');
        throw err;
      }
    }

    const base = slugify(input.name);
    for (let attempt = 0; attempt < 5; attempt++) {
      const slug = attempt === 0 ? base : `${base}-${randomBytes(2).toString('hex')}`;
      try {
        // The creator becomes the first owner.
        return await OrganizationModel.create({
          name: input.name,
          slug,
          createdBy: userId,
          ownerCount: 1,
        });
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
      }
    }
    throw new ConflictError('Could not generate a unique slug; please choose one');
  }
}
