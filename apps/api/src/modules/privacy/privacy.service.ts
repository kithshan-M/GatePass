import { randomBytes } from 'node:crypto';
import { AppError, UnauthorizedError, validationFailed } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { hashPassword } from '../../lib/password.js';
import { accountDeletedMail } from '../account/account.emails.js';
import type { AccountJobs } from '../account/account.service.js';
import { AccountTokenModel } from '../account/accountToken.model.js';
import type { AuthService } from '../auth/auth.service.js';
import { LoginChallengeModel } from '../auth/loginChallenge.model.js';
import { SessionModel } from '../auth/session.model.js';
import type { TwoFactorService } from '../auth/twoFactor.service.js';
import { OrderModel, toOrder } from '../orders/order.model.js';
import { MembershipModel } from '../orgs/membership.model.js';
import { OrganizationModel } from '../orgs/organization.model.js';
import { OrgsService } from '../orgs/orgs.service.js';
import { TicketModel, seatLabel } from '../tickets/ticket.model.js';
import { TransferModel } from '../transfers/transfer.model.js';
import { UserModel } from '../users/user.model.js';

const ALL = { crossTenant: true } as const;
export const DELETED_NAME = 'Deleted user';

/**
 * A person's own data: a copy of all of it, and deleting the account.
 *
 * Deleting removes everything that identifies them: name, email, password,
 * two-step keys, sessions, memberships, and their name on tickets. Orders
 * stay (organizers must keep sales records for tax), but an order holds no
 * personal details, only the id of an account that no longer has any.
 */
export class PrivacyService {
  private readonly orgs = new OrgsService();

  constructor(
    private readonly deps: {
      auth: AuthService;
      twoFactor: TwoFactorService;
      jobs: AccountJobs;
      logger: Logger;
    },
  ) {}

  /** Everything GatePass holds about the account, as one JSON document. */
  async export(userId: string) {
    const user = await UserModel.findById(userId);
    if (!user || user.deletedAt) throw new UnauthorizedError();

    const [memberships, orders, tickets, sent, received, sessions] = await Promise.all([
      MembershipModel.find({ userId })
        .setOptions(ALL)
        .populate<{ orgId: { _id: unknown; name: string; slug: string } | null }>(
          'orgId',
          'name slug',
        )
        .lean(),
      OrderModel.find({ userId }).setOptions(ALL).sort({ createdAt: 1 }).lean(),
      TicketModel.find({ userId }).setOptions(ALL).sort({ createdAt: 1 }).lean(),
      TransferModel.find({ fromUserId: userId }).setOptions(ALL).sort({ createdAt: 1 }).lean(),
      TransferModel.find({ claimedBy: userId }).setOptions(ALL).sort({ createdAt: 1 }).lean(),
      SessionModel.find({ userId }).sort({ createdAt: 1 }).lean(),
    ]);

    const transfer = (t: (typeof sent)[number]) => ({
      ticketId: t.ticketId.toString(),
      status: t.status,
      toEmail: t.toEmail,
      createdAt: t.createdAt,
      claimedAt: t.claimedAt,
      cancelledAt: t.cancelledAt,
    });

    return {
      format: 'gatepass-personal-data',
      version: 1,
      exportedAt: new Date(),
      account: {
        id: user._id.toString(),
        name: user.name,
        email: user.email,
        emailVerifiedAt: user.emailVerifiedAt,
        twoFactorEnabledAt: user.twoFactorEnabledAt,
        locale: user.locale ?? null,
        createdAt: user.createdAt,
        updatedAt: user.updatedAt,
      },
      memberships: memberships.map((m) => ({
        organization: m.orgId ? { name: m.orgId.name, slug: m.orgId.slug } : null,
        role: m.role,
        joinedAt: m.createdAt,
      })),
      orders: orders.map((o) => {
        // Payment-provider internals aren't personal data and aren't useful.
        const { payment: _payment, ...order } = toOrder(o);
        return order;
      }),
      tickets: tickets.map((t) => ({
        id: t._id.toString(),
        code: t.code,
        event: t.event,
        seat: seatLabel(t),
        tierName: t.tierName,
        price: t.price,
        currency: t.currency,
        holderName: t.holderName,
        orderReference: t.orderReference,
        status: t.status,
        checkedInAt: t.checkedInAt,
        createdAt: t.createdAt,
      })),
      transfers: { sent: sent.map(transfer), received: received.map(transfer) },
      sessions: sessions.map((s) => ({
        startedAt: s.createdAt,
        expiresAt: s.expiresAt,
        endedAt: s.revokedAt,
        device: s.userAgent ?? null,
      })),
    };
  }

  /**
   * What would stop the account being deleted, and what will be lost, so
   * the page can say so before asking for the password.
   */
  async deletionCheck(userId: string) {
    const [soleOwnerOf, upcomingTickets] = await Promise.all([
      this.soleOwnerships(userId),
      TicketModel.countDocuments({
        userId,
        status: 'valid',
        checkedInAt: null,
        'event.endsAt': { $gt: new Date() },
      }).setOptions(ALL),
    ]);
    return { soleOwnerOf, upcomingTickets, canDelete: soleOwnerOf.length === 0 };
  }

  async deleteAccount(userId: string, input: { password: string; code?: string }) {
    const user = await UserModel.findById(userId);
    if (!user || user.deletedAt) throw new UnauthorizedError();
    if (!(await this.deps.auth.checkPassword(userId, input.password))) {
      throw validationFailed(
        [{ path: 'password', message: 'is incorrect' }],
        'Your password is incorrect',
      );
    }
    if (user.twoFactorEnabledAt) await this.deps.twoFactor.requireSecondFactor(userId, input.code);

    const soleOwnerOf = await this.soleOwnerships(userId);
    if (soleOwnerOf.length > 0) {
      throw new AppError(
        409,
        'SOLE_OWNER',
        `You are the only owner of ${soleOwnerOf.map((o) => o.name).join(', ')}. Make someone else an owner first.`,
        { soleOwnerOf },
      );
    }
    const { email, name } = user;

    // Sign-in first: nothing can start a new session or use a link from here on.
    await Promise.all([
      SessionModel.deleteMany({ userId }),
      AccountTokenModel.deleteMany({ userId }),
      LoginChallengeModel.deleteMany({ userId }),
    ]);

    // Leave every organization (keeping each one's owner count right).
    const memberships = await MembershipModel.find({ userId }).setOptions(ALL).lean();
    for (const m of memberships) {
      await this.orgs.removeMember({ userId, orgId: m.orgId.toString(), role: m.role }, userId);
    }

    // Their name off their tickets, and their address off transfers.
    const anonymousEmail = `deleted-${user._id.toString()}@deleted.invalid`;
    await Promise.all([
      TicketModel.updateMany({ userId }, { $set: { holderName: DELETED_NAME } }).setOptions(ALL),
      TransferModel.updateMany(
        { fromUserId: userId, status: 'pending' },
        { $set: { status: 'cancelled', cancelledAt: new Date() } },
      ).setOptions(ALL),
      TransferModel.updateMany(
        { toEmail: email },
        { $set: { toEmail: anonymousEmail } },
      ).setOptions(ALL),
    ]);

    // The account itself stays as an empty record, so orders still point somewhere.
    await UserModel.updateOne(
      { _id: user._id },
      {
        $set: {
          email: anonymousEmail,
          name: DELETED_NAME,
          // A password nobody knows: the account can never be signed in to.
          passwordHash: await hashPassword(randomBytes(32).toString('base64url')),
          emailVerifiedAt: null,
          locale: null,
          twoFactorEnabledAt: null,
          twoFactorSecret: null,
          twoFactorPendingSecret: null,
          twoFactorPendingAt: null,
          recoveryCodeHashes: [],
          deletedAt: new Date(),
        },
      },
    );

    try {
      await this.deps.jobs.sendAccountEmail(accountDeletedMail({ to: email, name }));
    } catch (err) {
      this.deps.logger.error({ err, userId }, 'Could not queue the account-deleted email');
    }
    this.deps.logger.info({ userId }, 'Account deleted');
  }

  /** Organizations where they are the only owner: deleting would leave them ownerless. */
  private async soleOwnerships(userId: string) {
    const owned = await MembershipModel.find({ userId, role: 'owner' }).setOptions(ALL).lean();
    if (owned.length === 0) return [];
    const result: { id: string; name: string }[] = [];
    for (const m of owned) {
      const owners = await MembershipModel.countDocuments({ orgId: m.orgId, role: 'owner' });
      if (owners <= 1) {
        const org = await OrganizationModel.findById(m.orgId).select({ name: 1 }).lean();
        if (org) result.push({ id: m.orgId.toString(), name: org.name });
      }
    }
    return result;
  }
}
