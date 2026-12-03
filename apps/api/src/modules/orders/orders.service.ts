import type { Types } from 'mongoose';
import { AppError, NotFoundError } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import type { Metrics } from '../../lib/metrics.js';
import { isDuplicateKeyError } from '../../lib/mongoErrors.js';
import { EventModel } from '../events/event.model.js';
import type { HoldStore } from '../holds/holdStore.js';
import type { HoldsService } from '../holds/holds.service.js';
import type { PaymentEvent, PaymentProvider } from '../payments/provider.js';
import { SimulatedProvider } from '../payments/simulated.js';
import { TicketModel } from '../tickets/ticket.model.js';
import { platformFee } from '../payments/payouts.js';
import type { PayoutsService } from '../payouts/payouts.service.js';
import {
  OrderModel,
  newReference,
  toOrder,
  type Order,
  type OrderItem,
  type OrderStatus,
} from './order.model.js';

/** Background work the orders service hands off (BullMQ in production). */
export interface OrderJobs {
  /** Process a verified payment webhook. Deduplicated by event id. */
  processPayment(event: PaymentEvent): Promise<void>;
  /** Expire the order at `at` if it is still unpaid. */
  scheduleExpiry(orderId: string, at: Date): Promise<void>;
  /** Issue tickets for a paid order (then email them). Deduplicated per order. */
  issueTickets(orderId: string): Promise<void>;
  /** Refund every paid order of a cancelled event (and cancel unpaid ones). */
  refundEvent(orgId: string, eventId: string): Promise<void>;
  /** Tell the buyer their order was refunded. */
  emailRefund(orderId: string): Promise<void>;
}

/** A refund claim older than this is considered abandoned (the process died mid-refund). */
const REFUND_CLAIM_TIMEOUT_MS = 5 * 60 * 1000;

type StoredOrder = Order & { _id: Types.ObjectId };

export const FAILURE_MESSAGES: Record<string, string> = {
  seats_unavailable:
    'Some of your seats were taken before your payment completed. Your payment has been refunded.',
  event_cancelled:
    'The event was cancelled before your payment completed. Your payment has been refunded.',
  payment_setup_failed: 'We could not start the payment. Please try again.',
};

export class OrdersService {
  constructor(
    private readonly deps: {
      holds: HoldsService;
      store: HoldStore;
      provider: PaymentProvider;
      jobs: OrderJobs;
      graceSeconds: number;
      logger: Logger;
      metrics?: Pick<Metrics, 'orders'>;
      /**
       * Where organizers are paid. Without it (some tests) orders aren't
       * routed to anyone and payouts are never required.
       */
      payouts?: Pick<PayoutsService, 'destination' | 'required' | 'feeBps'>;
    },
  ) {}

  /**
   * Turns the shopper's current hold into an order awaiting payment.
   * Retrying with the same idempotency key returns the same order.
   */
  async checkout(eventId: string, userId: string, idempotencyKey: string) {
    const existing = await this.findByKey(userId, idempotencyKey);
    if (existing) return toOrder(existing);

    const { holds, store, provider } = this.deps;
    const event = await EventModel.findOne({
      _id: eventId,
      status: { $in: ['published', 'cancelled'] },
    })
      .setOptions({ crossTenant: true })
      .lean();
    if (!event) throw new NotFoundError('Event not found');
    await holds.assertOnSale(eventId);

    const hold = await holds.myHold(eventId, userId);
    if (hold.ticketCount === 0) throw new AppError(409, 'EMPTY_HOLD', 'Pick some seats first');

    // Paid orders go to the organizer's payout account, which must be ready
    // whenever real money moves.
    const payouts = this.deps.payouts;
    const destination =
      hold.subtotal > 0 && payouts ? await payouts.destination(event.orgId.toString()) : null;
    if (hold.subtotal > 0 && !destination && payouts?.required) {
      throw new AppError(
        409,
        'PAYOUTS_NOT_READY',
        "This organizer can't take payments right now. Please try again later.",
      );
    }
    const fee = destination ? platformFee(hold.subtotal, payouts!.feeBps) : 0;

    // Starting a new checkout replaces any unpaid one for the same event.
    const pending = await OrderModel.find({
      orgId: event.orgId,
      userId,
      eventId,
      status: 'pending_payment',
    }).lean();
    for (const old of pending) await this.cancelUnpaid(old, 'cancelled');

    const expiresAt = await store.extendOnce(eventId, userId, this.deps.graceSeconds * 1000);
    if (!expiresAt)
      throw new AppError(409, 'EMPTY_HOLD', 'Your seats were released. Please pick them again.');

    const items: OrderItem[] = [
      ...hold.seats.map((s) => ({
        kind: 'seat' as const,
        seatId: s.id,
        sectionId: s.id.split('/')[0]!,
        section: s.section,
        row: s.row,
        number: s.number,
        tierId: s.tier?.id ?? null,
        tierName: s.tier?.name ?? null,
        price: s.price,
      })),
      ...hold.standing.map((s) => ({
        kind: 'standing' as const,
        sectionId: s.sectionId,
        section: s.section,
        quantity: s.quantity,
        tierId: s.tier?.id ?? null,
        tierName: s.tier?.name ?? null,
        unitPrice: s.unitPrice,
        price: s.price,
      })),
    ];

    let created;
    try {
      created = await OrderModel.create({
        orgId: event.orgId,
        eventId,
        userId,
        reference: newReference(),
        items,
        ticketCount: hold.ticketCount,
        total: hold.subtotal,
        currency: event.currency,
        event: {
          title: event.title,
          startsAt: event.startsAt,
          venue: `${event.venue.name}, ${event.venue.city}`,
          timezone: event.venue.timezone,
        },
        payment: {
          provider: hold.subtotal === 0 ? 'none' : provider.name,
          ...(destination && { destination, platformFee: fee }),
        },
        idempotencyKey,
        expiresAt: new Date(expiresAt),
      });
    } catch (err) {
      // A concurrent retry with the same key won the race.
      if (isDuplicateKeyError(err)) {
        const winner = await this.findByKey(userId, idempotencyKey);
        if (winner) return toOrder(winner);
      }
      throw err;
    }

    const orderId = created._id.toString();
    if (created.total === 0) {
      await this.finalize(orderId);
      return toOrder(await this.load(orderId));
    }

    let order: StoredOrder | null;
    try {
      const intent = await provider.createIntent({
        amount: created.total,
        currency: created.currency,
        orderId,
        description: `${event.title} (${created.reference})`,
        idempotencyKey: `order-${orderId}`,
        ...(destination && { transfer: { destination, applicationFee: fee } }),
      });
      order = await OrderModel.findOneAndUpdate(
        { orgId: event.orgId, _id: created._id },
        { $set: { 'payment.intentId': intent.id, 'payment.clientSecret': intent.clientSecret } },
        { returnDocument: 'after' },
      ).lean();
    } catch (err) {
      this.deps.logger.error({ err, orderId }, 'Creating payment intent failed');
      await OrderModel.updateOne(
        { orgId: event.orgId, _id: created._id, status: 'pending_payment' },
        { $set: { status: 'failed', failureReason: 'payment_setup_failed' } },
      );
      throw new AppError(502, 'PAYMENT_SETUP_FAILED', FAILURE_MESSAGES.payment_setup_failed!);
    }
    if (!order) throw new Error(`Order ${orderId} disappeared during checkout`);

    await this.deps.jobs.scheduleExpiry(orderId, order.expiresAt);
    return toOrder(order);
  }

  /**
   * The buyer's order. While payment is pending this also asks the provider
   * directly, so a delayed or missed webhook can't leave a paid order stuck.
   */
  async get(orderId: string, userId: string) {
    let order = await this.load(orderId, userId);
    if (order.status === 'pending_payment' && order.payment.intentId) {
      const status = await this.deps.provider.getStatus(order.payment.intentId);
      if (status === 'succeeded') {
        await this.finalize(orderId);
        order = await this.load(orderId, userId);
      }
    }
    return toOrder(order);
  }

  async listMine(userId: string) {
    const orders = await OrderModel.find({ userId })
      .setOptions({ crossTenant: true })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    return orders.map(toOrder);
  }

  async cancel(orderId: string, userId: string) {
    const order = await this.load(orderId, userId);
    if (order.status !== 'pending_payment') {
      throw new AppError(
        409,
        'ORDER_NOT_PENDING',
        `This order is already ${order.status.replace('_', ' ')}`,
      );
    }
    await this.cancelUnpaid(order, 'cancelled');
    return toOrder(await this.load(orderId, userId));
  }

  /** Development only: pay or decline with the simulated provider. */
  async simulate(orderId: string, userId: string, outcome: 'succeed' | 'decline') {
    const { provider } = this.deps;
    if (!(provider instanceof SimulatedProvider)) throw new NotFoundError();
    const order = await this.load(orderId, userId);
    if (order.status !== 'pending_payment' || !order.payment.intentId) {
      throw new AppError(409, 'ORDER_NOT_PENDING', 'This order is not awaiting payment');
    }
    const event = await provider.simulate(order.payment.intentId, outcome);
    if (event) await this.handlePaymentEvent(event);
    return toOrder(await this.load(orderId, userId));
  }

  /** Runs for every verified payment webhook (via the job queue). */
  async handlePaymentEvent(event: PaymentEvent) {
    const order = await OrderModel.findOne({ 'payment.intentId': event.intentId })
      .setOptions({ crossTenant: true })
      .lean();
    if (!order) {
      this.deps.logger.warn({ intentId: event.intentId }, 'Payment event for an unknown order');
      return;
    }
    if (event.type === 'succeeded') {
      await this.finalize(order._id.toString());
    } else if (order.status === 'pending_payment') {
      // The buyer can try again (another card) until the order expires.
      await OrderModel.updateOne(
        { orgId: order.orgId, _id: order._id, status: 'pending_payment' },
        { $set: { 'payment.lastError': event.failureMessage ?? 'The payment failed' } },
      );
    }
  }

  /**
   * Payment succeeded: sell the seats, or refund if that is impossible.
   * Idempotent; safe to run again for the same order.
   */
  async finalize(orderId: string): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const order = await this.load(orderId);
      if (order.status === 'paid' || order.status === 'failed') return;

      const event = await EventModel.findOne({ _id: order.eventId })
        .setOptions({ crossTenant: true })
        .select({ status: 1 })
        .lean();
      if (!event || event.status === 'cancelled') {
        await this.fail(order, 'event_cancelled');
        return;
      }

      const result = await this.deps.holds.commitOrder(
        order.eventId.toString(),
        order.userId.toString(),
        orderId,
        {
          seatIds: order.items.flatMap((i) => (i.kind === 'seat' ? [i.seatId] : [])),
          standing: order.items.flatMap((i) =>
            i.kind === 'standing' ? [{ sectionId: i.sectionId, quantity: i.quantity }] : [],
          ),
        },
      );
      if (!result.ok) {
        this.deps.logger.warn(
          { orderId, unavailable: result.unavailable },
          'Paid order could not be fulfilled',
        );
        await this.fail(order, 'seats_unavailable');
        return;
      }

      const updated = await OrderModel.updateOne(
        { orgId: order.orgId, _id: order._id, status: order.status },
        { $set: { status: 'paid', paidAt: new Date() }, $unset: { 'payment.clientSecret': 1 } },
      );
      if (updated.modifiedCount === 1) {
        this.deps.logger.info({ orderId, reference: order.reference }, 'Order paid');
        this.deps.metrics?.orders.inc({ outcome: 'paid' });
        try {
          await this.deps.jobs.issueTickets(orderId);
        } catch (err) {
          // The order stays paid; tickets are issued when the buyer next opens them.
          this.deps.logger.error({ err, orderId }, 'Could not queue ticket issuing');
        }
        return;
      }
      // The status changed under us (e.g. expiry ran at the same moment); look again.
    }
    throw new Error(`Could not finalize order ${orderId}`);
  }

  /** Expiry job: an unpaid order at the end of its window. */
  async expire(orderId: string) {
    const order = await this.load(orderId).catch(() => null);
    if (!order || order.status !== 'pending_payment') return;
    if (Date.now() < order.expiresAt.getTime()) {
      await this.deps.jobs.scheduleExpiry(orderId, order.expiresAt);
      return;
    }
    await this.cancelUnpaid(order, 'expired');
  }

  /**
   * Refunds a paid order in full: money back through the payment provider,
   * tickets voided, seats back on sale, buyer emailed.
   *
   * Safe to retry and to run concurrently. The order is claimed first; the
   * provider refund is idempotent; and the order only becomes "refunded" once
   * the provider confirms, so a failed refund leaves it paid and retryable.
   *
   * `allowUsedTickets` is for cancelled events: organizers can't refund an
   * order whose tickets were already used, but a cancelled event refunds all.
   */
  async refund(
    orgId: string,
    orderId: string,
    reason: string,
    opts: { allowUsedTickets?: boolean } = {},
  ) {
    let order = await OrderModel.findOne({ orgId, _id: orderId }).lean();
    if (!order) throw new NotFoundError('Order not found');
    if (order.status === 'refunded') return toOrder(order);
    if (order.status !== 'paid') {
      throw new AppError(
        409,
        'ORDER_NOT_REFUNDABLE',
        `Only paid orders can be refunded; this one is ${order.status.replace('_', ' ')}`,
      );
    }
    if (!opts.allowUsedTickets) {
      const used = await TicketModel.countDocuments({ orgId, orderId, checkedInAt: { $ne: null } });
      if (used > 0) {
        throw new AppError(
          409,
          'TICKETS_USED',
          `${used} ${used === 1 ? 'ticket in this order has' : 'tickets in this order have'} already been used at the door`,
        );
      }
    }

    const now = new Date();
    const claimed = await OrderModel.updateOne(
      {
        orgId,
        _id: orderId,
        status: 'paid',
        $or: [
          { refundClaimedAt: null },
          { refundClaimedAt: { $lt: new Date(now.getTime() - REFUND_CLAIM_TIMEOUT_MS) } },
        ],
      },
      { $set: { refundClaimedAt: now } },
    );
    if (claimed.modifiedCount === 0) {
      const current = await OrderModel.findOne({ orgId, _id: orderId }).lean();
      if (current?.status === 'refunded') return toOrder(current);
      throw new AppError(409, 'REFUND_IN_PROGRESS', 'This order is already being refunded');
    }

    if (order.payment.intentId && order.total > 0) {
      try {
        await this.deps.provider.refund(order.payment.intentId, {
          // The organizer's share comes back out of their account.
          reverseTransfer: Boolean(order.payment.destination),
        });
      } catch (err) {
        await OrderModel.updateOne({ orgId, _id: orderId }, { $set: { refundClaimedAt: null } });
        this.deps.logger.error({ err, orderId }, 'Refund failed at the payment provider');
        throw new AppError(
          502,
          'REFUND_FAILED',
          'The payment provider could not process the refund. Try again.',
        );
      }
    }

    order = await OrderModel.findOneAndUpdate(
      { orgId, _id: orderId, status: 'paid' },
      {
        $set: {
          status: 'refunded',
          refundedAt: new Date(),
          refundReason: reason,
          refundClaimedAt: null,
        },
      },
      { returnDocument: 'after' },
    ).lean();
    if (!order) throw new Error(`Order ${orderId} changed during its refund`);

    await TicketModel.updateMany({ orgId, orderId }, { $set: { status: 'void' } });
    await this.deps.holds.unsellOrder(order.eventId.toString(), orderId, {
      seatIds: order.items.flatMap((i) => (i.kind === 'seat' ? [i.seatId] : [])),
      standing: order.items.flatMap((i) =>
        i.kind === 'standing' ? [{ sectionId: i.sectionId, quantity: i.quantity }] : [],
      ),
    });
    await this.deps.jobs.emailRefund(orderId).catch((err: unknown) => {
      this.deps.logger.error({ err, orderId }, 'Could not queue the refund email');
    });
    this.deps.logger.info({ orderId, reference: order.reference, reason }, 'Order refunded');
    this.deps.metrics?.orders.inc({ outcome: 'refunded' });
    return toOrder(order);
  }

  /**
   * A cancelled event: refund every paid order and cancel unpaid ones. Runs as
   * a job and is idempotent, so a retry continues where a failure stopped.
   */
  async refundEvent(orgId: string, eventId: string) {
    const event = await EventModel.findOne({ orgId, _id: eventId })
      .select({ status: 1, cancelReason: 1 })
      .lean();
    if (!event || event.status !== 'cancelled') return { refunded: 0, failed: 0 };
    const reason = `The event was cancelled${event.cancelReason ? `: ${event.cancelReason}` : ''}`;

    for (const pending of await OrderModel.find({
      orgId,
      eventId,
      status: 'pending_payment',
    }).lean()) {
      await this.cancelUnpaid(pending, 'cancelled').catch((err: unknown) =>
        this.deps.logger.error(
          { err, orderId: pending._id.toString() },
          'Could not cancel unpaid order',
        ),
      );
    }

    let refunded = 0;
    let failed = 0;
    for (const paid of await OrderModel.find({ orgId, eventId, status: 'paid' })
      .select({ _id: 1 })
      .lean()) {
      try {
        await this.refund(orgId, paid._id.toString(), reason, { allowUsedTickets: true });
        refunded++;
      } catch (err) {
        failed++;
        this.deps.logger.error(
          { err, orderId: paid._id.toString() },
          'Could not refund order of cancelled event',
        );
      }
    }
    // Throwing makes the job retry the ones that failed; the rest are already done.
    if (failed > 0) throw new Error(`${failed} orders could not be refunded yet`);
    return { refunded, failed };
  }

  private async cancelUnpaid(
    order: StoredOrder,
    status: Extract<OrderStatus, 'expired' | 'cancelled'>,
  ) {
    if (order.payment.intentId) {
      const final = await this.deps.provider.cancel(order.payment.intentId);
      if (final === 'succeeded') {
        // Paid at the last moment: complete it instead.
        await this.finalize(order._id.toString());
        return;
      }
      if (final === 'processing') {
        throw new AppError(
          409,
          'PAYMENT_PROCESSING',
          'The payment is still being processed. Try again shortly.',
        );
      }
    }
    const closed = await OrderModel.updateOne(
      { orgId: order.orgId, _id: order._id, status: 'pending_payment' },
      { $set: { status }, $unset: { 'payment.clientSecret': 1 } },
    );
    if (closed.modifiedCount === 1) this.deps.metrics?.orders.inc({ outcome: status });
  }

  private async fail(order: StoredOrder, reason: keyof typeof FAILURE_MESSAGES) {
    const updated = await OrderModel.updateOne(
      { orgId: order.orgId, _id: order._id, status: order.status },
      { $set: { status: 'failed', failureReason: reason }, $unset: { 'payment.clientSecret': 1 } },
    );
    if (updated.modifiedCount === 1) this.deps.metrics?.orders.inc({ outcome: 'failed' });
    if (updated.modifiedCount === 0 || !order.payment.intentId) return;
    // Money was taken but no tickets can be issued: give it back.
    await this.deps.provider.refund(order.payment.intentId, {
      reverseTransfer: Boolean(order.payment.destination),
    });
    await OrderModel.updateOne(
      { orgId: order.orgId, _id: order._id },
      { $set: { refundedAt: new Date() } },
    );
    this.deps.logger.warn(
      { orderId: order._id.toString(), reason },
      'Order failed and was refunded',
    );
  }

  private async findByKey(userId: string, idempotencyKey: string) {
    return OrderModel.findOne({ userId, idempotencyKey }).setOptions({ crossTenant: true }).lean();
  }

  private async load(orderId: string, userId?: string): Promise<StoredOrder> {
    const order = await OrderModel.findOne({ _id: orderId, ...(userId ? { userId } : {}) })
      .setOptions({ crossTenant: true })
      .lean();
    if (!order) throw new NotFoundError('Order not found');
    return order;
  }
}
