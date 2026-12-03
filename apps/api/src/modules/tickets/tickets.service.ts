import type { Redis } from 'ioredis';
import QRCode from 'qrcode';
import type { Types } from 'mongoose';
import { AppError, NotFoundError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { Mailer } from '../../lib/mailer.js';
import { isDuplicateKeyError } from '../../lib/mongoErrors.js';
import { EventModel } from '../events/event.model.js';
import { OrderModel, type Order } from '../orders/order.model.js';
import { UserModel } from '../users/user.model.js';
import { renderRefundEmail, renderTicketsEmail } from './email.js';
import { TicketModel, newTicketCode, toTicket, type Ticket } from './ticket.model.js';
import type { TicketTokens } from './ticketToken.js';

export interface TicketJobs {
  /** Email an order's tickets. 'issued' sends once; 'resend' always sends. */
  emailTickets(orderId: string, reason: 'issued' | 'resend'): Promise<void>;
}

type StoredOrder = Order & { _id: Types.ObjectId };
type StoredTicket = Ticket & { _id: Types.ObjectId };

/** One admission derived from an order item. */
type TicketLine = Pick<
  Ticket,
  'lineKey' | 'kind' | 'seatId' | 'sectionId' | 'section' | 'row' | 'number' | 'tierName' | 'price'
>;

/** How often a buyer may ask for their tickets to be emailed again. */
const RESEND_COOLDOWN_SECONDS = 60;

export class TicketsService {
  constructor(
    private readonly deps: {
      tokens: TicketTokens;
      mailer: Mailer;
      jobs: TicketJobs;
      redis: Redis;
      appUrl: string;
      logger: Logger;
      keyPrefix?: string;
    },
  ) {}

  /** Signs ticket QR codes; wallet passes carry the same codes. */
  get tokens(): TicketTokens {
    return this.deps.tokens;
  }

  /**
   * Creates the tickets for a paid order. Idempotent: a unique index on
   * (order, line) means a retry or a concurrent run never duplicates a ticket.
   * Returns how many tickets were created by this call.
   */
  async issueForOrder(orderId: string): Promise<number> {
    const order = await OrderModel.findOne({ _id: orderId })
      .setOptions({ crossTenant: true })
      .lean();
    if (!order || order.status !== 'paid') return 0;

    const [user, event] = await Promise.all([
      UserModel.findById(order.userId).select({ name: 1 }).lean(),
      EventModel.findOne({ _id: order.eventId })
        .setOptions({ crossTenant: true })
        .select({ endsAt: 1 })
        .lean(),
    ]);

    // Tickets refunded before they were issued are never issued.
    const refunded = new Set((order.refunds ?? []).flatMap((r) => r.lineKeys));
    const lines = this.lines(order).filter((l) => !refunded.has(l.lineKey));
    const existing = new Set(
      (
        await TicketModel.find({ orgId: order.orgId, orderId: order._id })
          .select({ lineKey: 1 })
          .lean()
      ).map((t) => t.lineKey),
    );
    const missing = lines.filter((l) => !existing.has(l.lineKey));

    let created = 0;
    for (const line of missing) {
      // Retry only on the (astronomically unlikely) code collision.
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          await TicketModel.create({
            ...line,
            orgId: order.orgId,
            eventId: order.eventId,
            orderId: order._id,
            userId: order.userId,
            code: newTicketCode(),
            currency: order.currency,
            holderName: user?.name ?? 'Ticket holder',
            orderReference: order.reference,
            event: { ...order.event, endsAt: event?.endsAt ?? order.event.startsAt },
          });
          created++;
          break;
        } catch (err) {
          if (!isDuplicateKeyError(err)) throw err;
          // Someone else issued this line concurrently: done.
          if ((err.keyValue as Record<string, unknown> | undefined)?.lineKey !== undefined) break;
        }
      }
    }

    await OrderModel.updateOne(
      { orgId: order.orgId, _id: order._id, ticketsIssuedAt: null },
      { $set: { ticketsIssuedAt: new Date() } },
    );
    if (created > 0) this.deps.logger.info({ orderId, created }, 'Tickets issued');
    return created;
  }

  /**
   * The buyer's tickets, soonest event first. Also issues tickets for any of
   * their paid orders still waiting for the background job.
   */
  async listMine(userId: string, filter: { orderId?: string } = {}) {
    const due = await OrderModel.find({
      userId,
      status: 'paid',
      ticketsIssuedAt: null,
      ...(filter.orderId ? { _id: filter.orderId } : {}),
    })
      .setOptions({ crossTenant: true })
      .select({ _id: 1 })
      .lean();
    for (const order of due) {
      const orderId = order._id.toString();
      if ((await this.issueForOrder(orderId)) > 0) {
        // The job that would have emailed them didn't run either. Sent at most once per order.
        await this.deps.jobs.emailTickets(orderId, 'issued').catch((err: unknown) => {
          this.deps.logger.error({ err, orderId }, 'Could not queue the tickets email');
        });
      }
    }

    const tickets = await TicketModel.find({
      userId,
      ...(filter.orderId ? { orderId: filter.orderId } : {}),
    })
      .setOptions({ crossTenant: true })
      .sort({ 'event.startsAt': 1, orderId: 1, lineKey: 1 })
      .lean();
    return tickets.map((t) => this.out(t));
  }

  async getMine(ticketId: string, userId: string) {
    return this.out(await this.loadMine(ticketId, userId));
  }

  async qrSvg(ticketId: string, userId: string): Promise<string> {
    const ticket = await this.loadMine(ticketId, userId);
    return QRCode.toString(this.deps.tokens.sign(ticket._id.toString(), ticket.qrVersion ?? 0), {
      type: 'svg',
      margin: 1,
      errorCorrectionLevel: 'M',
    });
  }

  /** Runs as a job. 'issued' sends at most once per order; 'resend' always sends. */
  async emailOrder(orderId: string, reason: 'issued' | 'resend') {
    const order = await OrderModel.findOne({ _id: orderId })
      .setOptions({ crossTenant: true })
      .lean();
    if (!order || order.status !== 'paid') return;
    if (reason === 'issued' && order.ticketsEmailedAt) return;

    const tickets = await TicketModel.find({
      orgId: order.orgId,
      orderId: order._id,
      // Tickets the buyer transferred to someone else aren't theirs to receive.
      userId: order.userId,
      status: 'valid',
    })
      .sort({ lineKey: 1 })
      .lean();
    if (tickets.length === 0) return;
    const user = await UserModel.findById(order.userId).select({ email: 1, name: 1 }).lean();
    if (!user) return;

    const mail = await renderTicketsEmail({
      to: user.email,
      holderName: user.name,
      orderReference: order.reference,
      event: tickets[0]!.event,
      tickets: tickets.map((t) => ({
        id: t._id.toString(),
        qr: this.deps.tokens.sign(t._id.toString(), t.qrVersion ?? 0),
        code: t.code,
        kind: t.kind,
        section: t.section,
        row: t.row,
        number: t.number,
        tierName: t.tierName,
      })),
      ticketsUrl: `${this.deps.appUrl.replace(/\/$/, '')}/tickets`,
    });
    await this.deps.mailer.send(mail);
    await OrderModel.updateOne(
      { orgId: order.orgId, _id: order._id, ticketsEmailedAt: null },
      { $set: { ticketsEmailedAt: new Date() } },
    );
    this.deps.logger.info({ orderId, reason, tickets: tickets.length }, 'Tickets emailed');
  }

  /** Runs as a job after a refund. The job id makes it send once per order. */
  async emailRefund(orderId: string, refundId?: string) {
    const order = await OrderModel.findOne({ _id: orderId })
      .setOptions({ crossTenant: true })
      .lean();
    if (!order) return;
    // Older jobs name no refund: that was always the whole order.
    const refund = refundId ? order.refunds?.find((r) => r.id === refundId) : undefined;
    if (refundId ? !refund : order.status !== 'refunded') return;
    const partial = refund !== undefined && refund.lineKeys.length < order.ticketCount;
    const user = await UserModel.findById(order.userId).select({ email: 1, name: 1 }).lean();
    if (!user) return;
    await this.deps.mailer.send(
      renderRefundEmail({
        to: user.email,
        holderName: user.name,
        orderReference: order.reference,
        eventTitle: order.event.title,
        amount: refund?.amount ?? order.total,
        currency: order.currency,
        reason: refund?.reason ?? order.refundReason ?? 'Refunded by the organizer',
        ...(partial && { ticketsRefunded: refund.lineKeys.length }),
        ordersUrl: `${this.deps.appUrl.replace(/\/$/, '')}/orders/${orderId}`,
      }),
    );
    this.deps.logger.info({ orderId }, 'Refund email sent');
  }

  /** The buyer asks for the email again. Limited to once a minute per order. */
  async resend(orderId: string, userId: string) {
    const order = await OrderModel.findOne({ _id: orderId, userId })
      .setOptions({ crossTenant: true })
      .lean();
    if (!order) throw new NotFoundError('Order not found');
    if (order.status !== 'paid')
      throw new AppError(409, 'ORDER_NOT_PAID', 'This order has no tickets');

    const key = `${this.deps.keyPrefix ?? 'gp:'}resend:${orderId}`;
    const allowed = await this.deps.redis.set(key, '1', 'EX', RESEND_COOLDOWN_SECONDS, 'NX');
    if (!allowed) {
      throw new AppError(
        429,
        'TOO_MANY_REQUESTS',
        'We just sent your tickets. Please wait a minute before asking again.',
      );
    }
    await this.issueForOrder(orderId);
    await this.deps.jobs.emailTickets(orderId, 'resend');
  }

  private lines(order: StoredOrder): TicketLine[] {
    return order.items.flatMap((item): TicketLine[] =>
      item.kind === 'seat'
        ? [
            {
              lineKey: `seat:${item.seatId}`,
              kind: 'seat' as const,
              seatId: item.seatId,
              sectionId: item.sectionId,
              section: item.section,
              row: item.row,
              number: item.number,
              tierName: item.tierName,
              price: item.price,
            },
          ]
        : Array.from({ length: item.quantity }, (_, i) => ({
            lineKey: `standing:${item.sectionId}:${i + 1}`,
            kind: 'standing' as const,
            seatId: null,
            sectionId: item.sectionId,
            section: item.section,
            row: null,
            number: null,
            tierName: item.tierName,
            price: item.unitPrice,
          })),
    );
  }

  private async loadMine(ticketId: string, userId: string): Promise<StoredTicket> {
    const ticket = await TicketModel.findOne({ _id: ticketId, userId })
      .setOptions({ crossTenant: true })
      .lean();
    if (!ticket) throw new NotFoundError('Ticket not found');
    return ticket;
  }

  private out(t: StoredTicket) {
    return toTicket(t, this.deps.tokens.sign(t._id.toString(), t.qrVersion ?? 0));
  }
}
