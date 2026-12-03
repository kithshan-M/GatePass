import { Types } from 'mongoose';
import { NotFoundError } from '../../lib/errors.js';
import { EventModel } from '../events/event.model.js';
import { eventPhase, tierCapacity } from '../events/lifecycle.js';
import {
  NET_AMOUNT,
  OrderModel,
  REFUNDED_AMOUNT,
  type OrderStatus,
} from '../orders/order.model.js';
import { TicketModel, seatLabel } from '../tickets/ticket.model.js';
import { UserModel } from '../users/user.model.js';

const id = (value: string) => new Types.ObjectId(value);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Check-ins are counted in buckets of this many minutes. */
const CHECK_IN_BUCKET_MINUTES = 15;

/**
 * Sales, revenue and attendance for organizers. Revenue counts paid orders
 * only; refunded orders are reported separately. Every aggregation starts by
 * matching the organization (the tenant guard enforces it).
 */
export class ReportsService {
  async eventReport(orgId: string, eventId: string) {
    const event = await EventModel.findOne({ orgId, _id: eventId }).lean();
    if (!event) throw new NotFoundError('Event not found');
    const tz = event.venue.timezone;
    const match = { orgId: id(orgId), eventId: id(eventId) };

    const [orderTotals, ticketGroups, salesByDay, checkIns] = await Promise.all([
      OrderModel.aggregate<{
        _id: OrderStatus;
        orders: number;
        amount: number;
        refunded: number;
        partlyRefunded: number;
        tickets: number;
      }>([
        { $match: { ...match, status: { $in: ['paid', 'refunded'] } } },
        {
          $group: {
            _id: '$status',
            orders: { $sum: 1 },
            // What the organizer keeps: totals less any refunds, partial ones included.
            amount: { $sum: NET_AMOUNT },
            refunded: { $sum: REFUNDED_AMOUNT },
            partlyRefunded: {
              $sum: { $cond: [{ $gt: [{ $ifNull: ['$refundedAmount', 0] }, 0] }, 1, 0] },
            },
            tickets: { $sum: '$ticketCount' },
          },
        },
      ]),
      TicketModel.aggregate<{
        _id: { tier: string | null; checkedIn: boolean };
        count: number;
        revenue: number;
      }>([
        { $match: { ...match, status: 'valid' } },
        {
          $group: {
            _id: { tier: '$tierName', checkedIn: { $ne: ['$checkedInAt', null] } },
            count: { $sum: 1 },
            revenue: { $sum: '$price' },
          },
        },
      ]),
      // Tickets and revenue from orders still paid, by the venue's calendar day.
      OrderModel.aggregate<{ _id: string; tickets: number; revenue: number }>([
        { $match: { ...match, status: 'paid', paidAt: { $ne: null } } },
        {
          $group: {
            _id: { $dateToString: { format: '%Y-%m-%d', date: '$paidAt', timezone: tz } },
            tickets: { $sum: '$ticketCount' },
            revenue: { $sum: NET_AMOUNT },
          },
        },
        { $sort: { _id: 1 } },
      ]),
      TicketModel.aggregate<{ _id: Date; count: number }>([
        { $match: { ...match, status: 'valid', checkedInAt: { $ne: null } } },
        {
          $group: {
            _id: {
              $dateTrunc: {
                date: '$checkedInAt',
                unit: 'minute',
                binSize: CHECK_IN_BUCKET_MINUTES,
              },
            },
            count: { $sum: 1 },
          },
        },
        { $sort: { _id: 1 } },
      ]),
    ]);

    const paid = orderTotals.find((o) => o._id === 'paid');
    const refunded = orderTotals.find((o) => o._id === 'refunded');
    const sold = ticketGroups.reduce((n, g) => n + g.count, 0);
    const checkedIn = ticketGroups.reduce((n, g) => n + (g._id.checkedIn ? g.count : 0), 0);

    const tiers = event.tiers.map((tier) => {
      const groups = ticketGroups.filter((g) => g._id.tier === tier.name);
      return {
        id: tier.id,
        name: tier.name,
        price: tier.price,
        capacity: tierCapacity(tier, event.seatMap),
        sold: groups.reduce((n, g) => n + g.count, 0),
        checkedIn: groups.reduce((n, g) => n + (g._id.checkedIn ? g.count : 0), 0),
        revenue: groups.reduce((n, g) => n + g.revenue, 0),
      };
    });

    return {
      event: {
        id: event._id.toString(),
        title: event.title,
        status: event.status,
        phase: eventPhase(event),
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        timezone: tz,
        currency: event.currency,
      },
      totals: {
        revenue: paid?.amount ?? 0,
        orders: paid?.orders ?? 0,
        ticketsSold: sold,
        capacity: event.capacity.total,
        checkedIn,
        refundedOrders: refunded?.orders ?? 0,
        /** Paid orders with some tickets refunded. */
        partlyRefundedOrders: paid?.partlyRefunded ?? 0,
        refundedAmount: (paid?.refunded ?? 0) + (refunded?.refunded ?? 0),
      },
      tiers,
      salesByDay: fillDays(
        salesByDay.map((d) => ({ date: d._id, tickets: d.tickets, revenue: d.revenue })),
      ),
      checkIns: checkIns.map((c) => ({ start: c._id, count: c.count })),
      checkInBucketMinutes: CHECK_IN_BUCKET_MINUTES,
    };
  }

  /** Every event of the organization with its headline numbers, soonest first. */
  async orgSummary(orgId: string) {
    const match = { orgId: id(orgId) };
    const [events, orders, tickets] = await Promise.all([
      EventModel.find({ orgId, status: { $ne: 'draft' } })
        .select({
          title: 1,
          status: 1,
          startsAt: 1,
          endsAt: 1,
          currency: 1,
          capacity: 1,
          venue: 1,
          salesStartAt: 1,
          salesEndAt: 1,
          publishedAt: 1,
        })
        .sort({ startsAt: 1 })
        .lean(),
      OrderModel.aggregate<{ _id: Types.ObjectId; revenue: number; orders: number }>([
        { $match: { ...match, status: 'paid' } },
        { $group: { _id: '$eventId', revenue: { $sum: NET_AMOUNT }, orders: { $sum: 1 } } },
      ]),
      TicketModel.aggregate<{ _id: Types.ObjectId; sold: number; checkedIn: number }>([
        { $match: { ...match, status: 'valid' } },
        {
          $group: {
            _id: '$eventId',
            sold: { $sum: 1 },
            checkedIn: { $sum: { $cond: [{ $ne: ['$checkedInAt', null] }, 1, 0] } },
          },
        },
      ]),
    ]);
    const ordersBy = new Map(orders.map((o) => [o._id.toString(), o]));
    const ticketsBy = new Map(tickets.map((t) => [t._id.toString(), t]));

    const rows = events.map((e) => {
      const o = ordersBy.get(e._id.toString());
      const t = ticketsBy.get(e._id.toString());
      return {
        id: e._id.toString(),
        title: e.title,
        status: e.status,
        phase: eventPhase(e as never),
        startsAt: e.startsAt,
        timezone: e.venue.timezone,
        venue: e.venue.name,
        currency: e.currency,
        capacity: e.capacity.total,
        ticketsSold: t?.sold ?? 0,
        checkedIn: t?.checkedIn ?? 0,
        orders: o?.orders ?? 0,
        revenue: o?.revenue ?? 0,
      };
    });

    // Events can sell in different currencies, which must never be added together.
    const revenueByCurrency = new Map<string, number>();
    for (const r of rows)
      revenueByCurrency.set(r.currency, (revenueByCurrency.get(r.currency) ?? 0) + r.revenue);

    return {
      totals: {
        events: rows.length,
        ticketsSold: rows.reduce((n, r) => n + r.ticketsSold, 0),
        orders: rows.reduce((n, r) => n + r.orders, 0),
        revenue: [...revenueByCurrency].map(([currency, amount]) => ({ currency, amount })),
      },
      events: rows,
    };
  }

  /** An event's orders for the organizer, newest first, filterable and searchable. */
  async eventOrders(
    orgId: string,
    eventId: string,
    query: { status?: OrderStatus; q?: string; page: number; limit: number },
  ) {
    const filter: Record<string, unknown> = {
      orgId,
      eventId,
      status: query.status ?? { $in: ['paid', 'refunded', 'pending_payment', 'failed'] },
    };
    if (query.q) {
      const q = query.q.trim();
      const users = await UserModel.find({
        $or: [
          { email: { $regex: escapeRegex(q.toLowerCase()) } },
          { name: { $regex: escapeRegex(q), $options: 'i' } },
        ],
      })
        .select({ _id: 1 })
        .limit(200)
        .lean();
      filter.$or = [{ reference: q.toUpperCase() }, { userId: { $in: users.map((u) => u._id) } }];
    }

    const [orders, total] = await Promise.all([
      OrderModel.find(filter)
        .sort({ createdAt: -1 })
        .skip((query.page - 1) * query.limit)
        .limit(query.limit)
        .lean(),
      OrderModel.countDocuments(filter),
    ]);
    const [buyers, used] = await Promise.all([
      UserModel.find({ _id: { $in: orders.map((o) => o.userId) } })
        .select({ name: 1, email: 1 })
        .lean(),
      TicketModel.aggregate<{ _id: Types.ObjectId; count: number }>([
        {
          $match: {
            orgId: id(orgId),
            orderId: { $in: orders.map((o) => o._id) },
            checkedInAt: { $ne: null },
          },
        },
        { $group: { _id: '$orderId', count: { $sum: 1 } } },
      ]),
    ]);
    const buyerBy = new Map(buyers.map((u) => [u._id.toString(), u]));
    const usedBy = new Map(used.map((u) => [u._id.toString(), u.count]));

    return {
      orders: orders.map((o) => {
        const buyer = buyerBy.get(o.userId.toString());
        return {
          id: o._id.toString(),
          reference: o.reference,
          status: o.status,
          buyer: { name: buyer?.name ?? 'Deleted user', email: buyer?.email ?? '' },
          ticketCount: o.ticketCount,
          checkedIn: usedBy.get(o._id.toString()) ?? 0,
          total: o.total,
          currency: o.currency,
          refundedAmount: o.refundedAmount ?? (o.status === 'refunded' ? o.total : 0),
          createdAt: o.createdAt,
          paidAt: o.paidAt,
          refundedAt: o.refundedAt,
          refundReason: o.refundReason ?? null,
        };
      }),
      page: query.page,
      limit: query.limit,
      total,
      totalPages: Math.ceil(total / query.limit),
    };
  }

  /** Valid tickets as CSV, for door lists and badge printing. */
  async attendeesCsv(orgId: string, eventId: string): Promise<{ filename: string; csv: string }> {
    const event = await EventModel.findOne({ orgId, _id: eventId })
      .select({ title: 1, venue: 1 })
      .lean();
    if (!event) throw new NotFoundError('Event not found');
    const tickets = await TicketModel.find({ orgId, eventId, status: 'valid' })
      .sort({ sectionId: 1, row: 1, number: 1, lineKey: 1 })
      .lean();
    const users = await UserModel.find({
      _id: { $in: [...new Set(tickets.map((t) => t.userId.toString()))] },
    })
      .select({ email: 1 })
      .lean();
    const emailBy = new Map(users.map((u) => [u._id.toString(), u.email]));
    const tz = event.venue.timezone;

    const rows = [
      ['Ticket code', 'Holder', 'Email', 'Seat', 'Tier', 'Order', 'Checked in'],
      ...tickets.map((t) => [
        t.code,
        t.holderName,
        emailBy.get(t.userId.toString()) ?? '',
        seatLabel(t),
        t.tierName ?? '',
        t.orderReference,
        t.checkedInAt ? formatInZone(t.checkedInAt, tz) : '',
      ]),
    ];
    const slug =
      event.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 40) || 'event';
    return { filename: `${slug}-attendees.csv`, csv: toCsv(rows) };
  }
}

/** Every day between the first and last sale, so the chart's gaps are real zeros. */
function fillDays(days: { date: string; tickets: number; revenue: number }[]) {
  if (days.length < 2) return days;
  const byDate = new Map(days.map((d) => [d.date, d]));
  const out: typeof days = [];
  const end = Date.parse(`${days.at(-1)!.date}T00:00:00Z`);
  for (let t = Date.parse(`${days[0]!.date}T00:00:00Z`); t <= end; t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    out.push(byDate.get(date) ?? { date, tickets: 0, revenue: 0 });
    if (out.length > 400) break; // a year of daily bars is plenty
  }
  return out;
}

function formatInZone(date: Date, timeZone: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(date)
      .map((x) => [x.type, x.value]),
  );
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/**
 * RFC 4180 CSV. Cells that a spreadsheet would run as a formula (=, +, -, @,
 * tab, carriage return) are prefixed with an apostrophe: names and event
 * titles come from users (CSV injection).
 */
export function toCsv(rows: string[][]): string {
  const cell = (value: string) => {
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  // Leading byte-order mark so Excel opens UTF-8 names correctly.
  const BOM = String.fromCharCode(0xfeff);
  return `${BOM}${rows.map((r) => r.map(cell).join(',')).join('\r\n')}\r\n`;
}
