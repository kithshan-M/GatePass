import { createHash, randomBytes } from 'node:crypto';
import { AppError, ConflictError, NotFoundError, validationFailed } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import { isDuplicateKeyError } from '../../lib/mongoErrors.js';
import type { AccountJobs } from '../account/account.service.js';
import { formatWhen } from '../tickets/email.js';
import { TicketModel, newTicketCode, seatLabel } from '../tickets/ticket.model.js';
import { UserModel } from '../users/user.model.js';
import { transferClaimedMail, transferInviteMail } from './transfer.emails.js';
import { TransferModel } from './transfer.model.js';

const WEEK = 7 * 86_400_000;
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
const invalidLink = () =>
  new AppError(
    400,
    'INVALID_LINK',
    'This transfer link is invalid, expired, or was cancelled. Ask the sender to try again.',
  );

/** "b***@example.com": enough to recognise, not enough to harvest. */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = email.split('@');
  return `${local.slice(0, 1)}***@${domain}`;
}

/**
 * Giving a ticket to someone else. Open until the event starts, for valid
 * tickets not yet used at the door. The ticket stays with the sender until
 * the recipient claims it; the sender can cancel until then.
 */
export class TransfersService {
  constructor(
    private readonly deps: {
      jobs: AccountJobs;
      /** Public web app address, for the claim link. */
      appUrl: string;
      logger: Logger;
    },
  ) {}

  /** The holder's ticket, if it can be given away right now. */
  private async transferable(userId: string, ticketId: string) {
    const ticket = await TicketModel.findOne({ _id: ticketId, userId })
      .setOptions({ crossTenant: true })
      .lean();
    if (!ticket) throw new NotFoundError('Ticket not found');
    if (ticket.status !== 'valid') throw notAllowed('This ticket is no longer valid.');
    if (ticket.checkedInAt) throw notAllowed('This ticket was already used at the door.');
    if (ticket.event.startsAt <= new Date()) {
      throw notAllowed('Tickets can only be transferred before the event starts.');
    }
    return ticket;
  }

  async start(userId: string, ticketId: string, toEmail: string) {
    const ticket = await this.transferable(userId, ticketId);
    const sender = await UserModel.findById(userId).select({ email: 1, name: 1 }).lean();
    if (!sender) throw new NotFoundError('Account not found');
    if (sender.email === toEmail) {
      throw validationFailed([
        { path: 'email', message: "is your own address: it's already yours" },
      ]);
    }

    const token = randomBytes(32).toString('base64url');
    const expiresAt = new Date(Math.min(Date.now() + WEEK, ticket.event.startsAt.getTime()));
    let transfer;
    try {
      transfer = await TransferModel.create({
        orgId: ticket.orgId,
        ticketId: ticket._id,
        eventId: ticket.eventId,
        fromUserId: userId,
        toEmail,
        tokenHash: hash(token),
        expiresAt,
      });
    } catch (err) {
      if (isDuplicateKeyError(err)) {
        throw new ConflictError('This ticket is already on its way to someone. Cancel that first.');
      }
      throw err;
    }

    const tz = ticket.event.timezone;
    await this.deps.jobs.sendAccountEmail(
      transferInviteMail({
        to: toEmail,
        fromName: sender.name,
        eventTitle: ticket.event.title,
        when: formatWhen(ticket.event.startsAt, tz),
        seat: seatLabel(ticket),
        url: `${this.deps.appUrl.replace(/\/+$/, '')}/claim-ticket#token=${token}`,
        expiresOn: formatWhen(expiresAt, tz),
      }),
    );
    this.deps.logger.info({ ticketId, transferId: transfer.id }, 'Ticket transfer started');
    return toTransfer(transfer.toObject());
  }

  /** The pending transfer of one of your tickets, if any. */
  async current(userId: string, ticketId: string) {
    const transfer = await TransferModel.findOne({
      ticketId,
      fromUserId: userId,
      status: 'pending',
      expiresAt: { $gt: new Date() },
    })
      .setOptions({ crossTenant: true })
      .lean();
    return transfer ? toTransfer(transfer) : null;
  }

  async cancel(userId: string, ticketId: string): Promise<void> {
    const cancelled = await TransferModel.updateOne(
      { ticketId, fromUserId: userId, status: 'pending' },
      { $set: { status: 'cancelled', cancelledAt: new Date() } },
    ).setOptions({ crossTenant: true });
    if (cancelled.modifiedCount === 0) throw new NotFoundError('No transfer to cancel');
  }

  /** What the claim page shows before the recipient accepts. */
  async preview(rawToken: string) {
    const transfer = await this.pending(rawToken);
    const [ticket, sender] = await Promise.all([
      TicketModel.findOne({ orgId: transfer.orgId, _id: transfer.ticketId }).lean(),
      UserModel.findById(transfer.fromUserId).select({ name: 1 }).lean(),
    ]);
    if (!ticket || ticket.status !== 'valid' || ticket.checkedInAt) throw invalidLink();
    return {
      fromName: sender?.name ?? 'Someone',
      toEmail: maskEmail(transfer.toEmail),
      expiresAt: transfer.expiresAt,
      ticket: { label: seatLabel(ticket), tierName: ticket.tierName, event: ticket.event },
    };
  }

  /**
   * Moves the ticket to the signed-in recipient, re-issuing it: a new QR code
   * (version bump) and a new manual code, so the sender's copy stops working.
   */
  async claim(userId: string, rawToken: string) {
    const transfer = await this.pending(rawToken);
    const user = await UserModel.findById(userId).lean();
    if (!user) throw new NotFoundError('Account not found');
    if (user.email !== transfer.toEmail || !user.emailVerifiedAt) {
      throw new AppError(
        403,
        'WRONG_ACCOUNT',
        `This ticket was sent to ${maskEmail(transfer.toEmail)}. Sign in with that account (and confirm its email) to claim it.`,
      );
    }
    if (transfer.fromUserId.equals(user._id)) throw invalidLink();

    // Claim the transfer first, so two clicks can't both move the ticket.
    const claimed = await TransferModel.updateOne(
      { orgId: transfer.orgId, _id: transfer._id, status: 'pending' },
      { $set: { status: 'claimed', claimedBy: user._id, claimedAt: new Date() } },
    );
    if (claimed.modifiedCount === 0) throw invalidLink();

    let ticket = null;
    for (let attempt = 0; attempt < 3 && !ticket; attempt++) {
      try {
        ticket = await TicketModel.findOneAndUpdate(
          {
            orgId: transfer.orgId,
            _id: transfer.ticketId,
            userId: transfer.fromUserId,
            status: 'valid',
            checkedInAt: null,
            'event.startsAt': { $gt: new Date() },
          },
          {
            $set: { userId: user._id, holderName: user.name, code: newTicketCode() },
            $inc: { qrVersion: 1 },
          },
          { returnDocument: 'after' },
        ).lean();
        if (!ticket) break;
      } catch (err) {
        if (!isDuplicateKeyError(err)) throw err; // a new code collided: try another
      }
    }
    if (!ticket) {
      // Refunded, used or started meanwhile: the transfer can't complete.
      await TransferModel.updateOne(
        { orgId: transfer.orgId, _id: transfer._id },
        { $set: { status: 'cancelled', cancelledAt: new Date() } },
      );
      throw notAllowed('This ticket can no longer be transferred.');
    }

    const sender = await UserModel.findById(transfer.fromUserId)
      .select({ email: 1, name: 1 })
      .lean();
    if (sender) {
      await this.deps.jobs
        .sendAccountEmail(
          transferClaimedMail({
            to: sender.email,
            name: sender.name,
            recipientName: user.name,
            eventTitle: ticket.event.title,
            seat: seatLabel(ticket),
          }),
        )
        .catch((err: unknown) =>
          this.deps.logger.error({ err }, 'Could not queue the transfer-claimed email'),
        );
    }
    this.deps.logger.info(
      { ticketId: ticket._id.toString(), transferId: transfer._id.toString() },
      'Ticket transferred',
    );
    return { ticketId: ticket._id.toString() };
  }

  private async pending(rawToken: string) {
    const transfer = await TransferModel.findOne({ tokenHash: hash(rawToken) })
      .setOptions({ crossTenant: true })
      .lean();
    if (!transfer || transfer.status !== 'pending' || transfer.expiresAt <= new Date()) {
      throw invalidLink();
    }
    return transfer;
  }
}

const notAllowed = (message: string) => new AppError(409, 'TRANSFER_NOT_ALLOWED', message);

function toTransfer(t: {
  _id: { toString(): string };
  toEmail: string;
  expiresAt: Date;
  createdAt: Date;
}) {
  return {
    id: t._id.toString(),
    toEmail: t.toEmail,
    expiresAt: t.expiresAt,
    createdAt: t.createdAt,
  };
}
