import { randomBytes } from 'node:crypto';
import { ConflictError, ForbiddenError, NotFoundError } from '../../lib/errors.js';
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

  async update(orgId: string, input: { name?: string }) {
    const org = await OrganizationModel.findByIdAndUpdate(
      orgId,
      { $set: input },
      { returnDocument: 'after' },
    );
    if (!org) throw new NotFoundError('Organization not found');
    return toPublicOrg(org);
  }

  async listMembers(orgId: string) {
    const memberships = await MembershipModel.find({ orgId })
      .populate<{ userId: { _id: unknown; email: string; name: string } }>('userId', 'email name')
      .sort({ createdAt: 1 })
      .lean();
    return memberships
      .filter((m) => m.userId)
      .map((m) => ({
        user: { id: String(m.userId._id), email: m.userId.email, name: m.userId.name },
        role: m.role,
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
      return {
        user: { id: user._id.toString(), email: user.email, name: user.name },
        role: membership.role,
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
    if (target.role === role) return { userId: targetUserId, role };
    if (target.role === 'owner') await this.assertNotLastOwner(actor.orgId);

    target.role = role;
    await target.save();
    return { userId: targetUserId, role };
  }

  async removeMember(actor: Actor, targetUserId: string) {
    const target = await this.findMembership(actor.orgId, targetUserId);
    const isSelf = targetUserId === actor.userId;
    if (!isSelf) {
      if (actor.role === 'staff') throw new ForbiddenError('Requires the admin role or higher');
      if (target.role === 'owner' && actor.role !== 'owner') {
        throw new ForbiddenError('Only owners can remove owners');
      }
    }
    if (target.role === 'owner') await this.assertNotLastOwner(actor.orgId);
    await MembershipModel.deleteOne({ orgId: actor.orgId, _id: target._id });
  }

  private async findMembership(orgId: string, userId: string) {
    const membership = await MembershipModel.findOne({ orgId, userId });
    if (!membership) throw new NotFoundError('Member not found');
    return membership;
  }

  /**
   * Known limitation: two owners demoting each other at the same instant could
   * both pass this check. Closing that gap needs a transaction (replica set),
   * planned with the Phase 9 hardening work.
   */
  private async assertNotLastOwner(orgId: string) {
    const owners = await MembershipModel.countDocuments({ orgId, role: 'owner' });
    if (owners <= 1) {
      throw new ConflictError('An organization must keep at least one owner');
    }
  }

  private async insertWithUniqueSlug(userId: string, input: { name: string; slug?: string }) {
    if (input.slug) {
      try {
        return await OrganizationModel.create({
          name: input.name,
          slug: input.slug,
          createdBy: userId,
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
        return await OrganizationModel.create({ name: input.name, slug, createdBy: userId });
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err;
      }
    }
    throw new ConflictError('Could not generate a unique slug; please choose one');
  }
}
