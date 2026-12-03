import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OrderModel } from '../src/modules/orders/order.model.js';
import { SimulatedProvider } from '../src/modules/payments/simulated.js';
import { toCsv } from '../src/modules/reports/reports.service.js';
import { TicketModel } from '../src/modules/tickets/ticket.model.js';
import { buildTestApp, signUp } from './helpers.js';
import { TEST_PREFIX, buildServices, requireRedis, testRedis } from './redis.js';

beforeAll(requireRedis);

/** Byte-order mark: the CSV starts with it so Excel reads UTF-8. */
const BOM = String.fromCharCode(0xfeff);

describe('toCsv', () => {
  it('quotes when needed and neutralises spreadsheet formulas', () => {
    const csv = toCsv([
      ['a', 'b,c', 'say "hi"'],
      ['=SUM(A1)', '+1', '@cmd', '-2', 'line\nbreak'],
    ]);
    expect(csv).toBe(`${BOM}a,"b,c","say ""hi"""\r\n'=SUM(A1),'+1,'@cmd,'-2,"line\nbreak"\r\n`);
  });
});

// ---------------------------------------------------------------------------

/** Refunds can be made to fail once, like a payment provider outage. */
class FlakyProvider extends SimulatedProvider {
  failNextRefund = false;
  refunds = 0;
  override async refund(intentId: string) {
    if (this.failNextRefund) {
      this.failNextRefund = false;
      throw new Error('provider down');
    }
    this.refunds++;
    await super.refund(intentId);
  }
}

const DAY = 24 * 60 * 60 * 1000;
const inDays = (d: number, h = 0) => new Date(Date.now() + d * DAY + h * 3600_000).toISOString();
type Agent = Awaited<ReturnType<typeof signUp>>['agent'];

let services: ReturnType<typeof buildServices>;
let provider: FlakyProvider;
let app: ReturnType<typeof buildTestApp>;
let owner: Agent;
let staff: Agent;
let alice: Agent;
let bob: Agent;
let outsider: Agent;
let orgId: string;
let venueId: string;
let eventId: string;
let aliceOrder: { id: string; reference: string };
let bobOrder: { id: string; reference: string };
let n = 0;

const org = (path: string) => `/api/v1/orgs/${orgId}${path}`;

async function publish(title: string, currency = 'USD') {
  const id: string = (
    await owner.post(org('/events')).send({
      venueId,
      title,
      category: 'music',
      startsAt: inDays(10),
      endsAt: inDays(10, 3),
      currency,
      tiers: [
        { id: 'front', name: 'Front', price: 5000, sectionIds: ['front'] },
        { id: 'pit', name: 'Pit', price: 2000, sectionIds: ['pit'] },
      ],
    })
  ).body.event.id;
  await owner.post(org(`/events/${id}/publish`));
  return id;
}

async function buy(agent: Agent, seatIds: string[], pit = 0, pay = true, event = eventId) {
  const ev = `/api/v1/events/${event}`;
  if (seatIds.length) await agent.post(`${ev}/hold/seats`).send({ seatIds });
  if (pit) await agent.put(`${ev}/hold/standing/pit`).send({ quantity: pit });
  const order = (
    await agent.post(`${ev}/checkout`).set('Idempotency-Key', `rp-${++n}-${Date.now()}`)
  ).body.order;
  if (pay) await agent.post(`/api/v1/orders/${order.id}/simulate`).send({ outcome: 'succeed' });
  return order as { id: string; reference: string };
}

beforeEach(async () => {
  provider = new FlakyProvider(testRedis(), TEST_PREFIX);
  services = buildServices({ provider });
  app = buildTestApp({ services });
  owner = (await signUp(app, 'owner@example.com', 'Olivia Owner')).agent;
  staff = (await signUp(app, 'staff@example.com')).agent;
  alice = (await signUp(app, 'alice@example.com', '=HYPERLINK("http://evil.example")')).agent;
  bob = (await signUp(app, 'bob@example.com', 'Bob Silva')).agent;
  outsider = (await signUp(app, 'outsider@example.com')).agent;
  orgId = (await owner.post('/api/v1/orgs').send({ name: 'Jazz Fest' })).body.org.id;
  await owner.post(org('/members')).send({ email: 'staff@example.com', role: 'staff' });
  venueId = (
    await owner.post(org('/venues')).send({
      name: 'Lotus Hall',
      address: { line1: '1 Galle Face', city: 'Colombo', country: 'LK' },
      timezone: 'Asia/Colombo',
      seatMap: {
        width: 1000,
        height: 700,
        sections: [
          { kind: 'seated', id: 'front', name: 'Front', x: 100, y: 150, rows: 2, seatsPerRow: 5 },
          {
            kind: 'ga',
            id: 'pit',
            name: 'Pit',
            x: 600,
            y: 150,
            width: 200,
            height: 100,
            capacity: 10,
          },
        ],
      },
    })
  ).body.venue.id;
  eventId = await publish('Jazz Night');
  aliceOrder = await buy(alice, ['front/A-1', 'front/A-2'], 2);
  bobOrder = await buy(bob, ['front/B-1']);
});

describe('event report', () => {
  it('adds up sales, tiers and attendance', async () => {
    const [ticket] = (await bob.get(`/api/v1/tickets?orderId=${bobOrder.id}`)).body.tickets;
    await staff.post(org(`/events/${eventId}/check-in/scan`)).send({ qr: ticket.qr });

    const res = await owner.get(org(`/events/${eventId}/report`));
    expect(res.status).toBe(200);
    expect(res.body.totals).toEqual({
      revenue: 19000,
      orders: 2,
      ticketsSold: 5,
      capacity: 20,
      checkedIn: 1,
      refundedOrders: 0,
      partlyRefundedOrders: 0,
      refundedAmount: 0,
    });
    expect(res.body.tiers).toEqual([
      {
        id: 'front',
        name: 'Front',
        price: 5000,
        capacity: 10,
        sold: 3,
        checkedIn: 1,
        revenue: 15000,
      },
      { id: 'pit', name: 'Pit', price: 2000, capacity: 10, sold: 2, checkedIn: 0, revenue: 4000 },
    ]);
    // Days are the venue's calendar days.
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Colombo' }).format(new Date());
    expect(res.body.salesByDay).toEqual([{ date: today, tickets: 5, revenue: 19000 }]);
    expect(res.body.checkIns).toEqual([{ start: expect.any(String), count: 1 }]);
    expect(res.body.event).toMatchObject({
      title: 'Jazz Night',
      currency: 'USD',
      timezone: 'Asia/Colombo',
    });
  });

  it('is for admins of the organization only', async () => {
    expect((await staff.get(org(`/events/${eventId}/report`))).status).toBe(403);
    expect((await staff.get(org('/reports'))).status).toBe(403);
    expect((await outsider.get(org(`/events/${eventId}/report`))).status).toBe(404);
    expect((await outsider.get(org(`/events/${eventId}/attendees.csv`))).status).toBe(404);
    expect((await request(app).get(org('/reports'))).status).toBe(401);
  });
});

describe('organization summary', () => {
  it('lists events with their numbers and never adds currencies together', async () => {
    const lkr = await publish('Colombo Blues', 'LKR');
    await buy(bob, [], 1, true, lkr);
    // A draft has no sales to report.
    await owner.post(org('/events')).send({
      venueId,
      title: 'Draft idea',
      category: 'music',
      startsAt: inDays(20),
      endsAt: inDays(20, 2),
      currency: 'USD',
    });

    const res = await owner.get(org('/reports'));
    expect(res.body.events.map((e: { title: string }) => e.title)).toEqual([
      'Jazz Night',
      'Colombo Blues',
    ]);
    expect(res.body.events[0]).toMatchObject({
      ticketsSold: 5,
      orders: 2,
      revenue: 19000,
      capacity: 20,
      checkedIn: 0,
    });
    expect(res.body.totals).toEqual({
      events: 2,
      ticketsSold: 6,
      orders: 3,
      revenue: [
        { currency: 'USD', amount: 19000 },
        { currency: 'LKR', amount: 2000 },
      ],
    });
  });
});

describe('order list', () => {
  it('shows buyers, and searches by email, name or reference', async () => {
    const all = await owner.get(org(`/events/${eventId}/orders`));
    expect(all.body).toMatchObject({ total: 2, page: 1, totalPages: 1 });
    expect(all.body.orders[0]).toMatchObject({
      reference: bobOrder.reference,
      status: 'paid',
      buyer: { name: 'Bob Silva', email: 'bob@example.com' },
      ticketCount: 1,
      total: 5000,
      checkedIn: 0,
    });

    const refs = async (q: string) =>
      (
        await owner.get(org(`/events/${eventId}/orders?q=${encodeURIComponent(q)}`))
      ).body.orders.map((o: { reference: string }) => o.reference);
    expect(await refs('BOB@')).toEqual([bobOrder.reference]);
    expect(await refs('silva')).toEqual([bobOrder.reference]);
    expect(await refs(aliceOrder.reference.toLowerCase())).toEqual([aliceOrder.reference]);
    expect(await refs('.*')).toEqual([]); // regex characters are literal
    expect((await owner.get(org(`/events/${eventId}/orders?status=refunded`))).body.orders).toEqual(
      [],
    );
  });
});

describe('attendee export', () => {
  it('downloads valid tickets as CSV, safe to open in a spreadsheet', async () => {
    const res = await owner.get(org(`/events/${eventId}/attendees.csv`));
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/csv/);
    expect(res.headers['content-disposition']).toBe(
      'attachment; filename="jazz-night-attendees.csv"',
    );
    expect(res.text.startsWith(BOM)).toBe(true);
    const lines = res.text.slice(1).trim().split('\r\n');
    expect(lines[0]).toBe('Ticket code,Holder,Email,Seat,Tier,Order,Checked in');
    expect(lines).toHaveLength(6);
    // Alice's name is a formula; it must arrive as plain text.
    expect(res.text).toContain(`"'=HYPERLINK(""http://evil.example"")",alice@example.com`);
    expect(res.text).not.toMatch(/(^|,)=HYPERLINK/m);
  });
});

describe('refunds', () => {
  const refund = (orderId: string, reason = 'Double booking') =>
    owner.post(org(`/orders/${orderId}/refund`)).send({ reason });

  it('refunds in full: money back, tickets void, seats on sale again, buyer told', async () => {
    const res = await refund(bobOrder.id, 'Seat has a pillar in front of it');
    expect(res.status).toBe(200);
    expect(res.body.order).toMatchObject({
      status: 'refunded',
      refundReason: 'Seat has a pillar in front of it',
      refundedAt: expect.any(String),
    });

    const stored = await OrderModel.findOne({ orgId, _id: bobOrder.id }).lean();
    expect(await provider.isRefunded(stored!.payment.intentId!)).toBe(true);
    expect(await TicketModel.countDocuments({ orgId, orderId: bobOrder.id, status: 'void' })).toBe(
      1,
    );

    // The seat can be bought again.
    expect(
      (await request(app).get(`/api/v1/events/${eventId}/seats`)).body.seats.sold,
    ).not.toContain('front/B-1');
    expect(
      (await alice.post(`/api/v1/events/${eventId}/hold/seats`).send({ seatIds: ['front/B-1'] }))
        .status,
    ).toBe(200);

    const mail = services.mailer.sent.find((m) => m.subject === 'Refund for Jazz Night');
    expect(mail).toMatchObject({ to: 'bob@example.com' });
    expect(mail!.text).toContain('$50.00');
    expect(mail!.text).toContain('Seat has a pillar in front of it');

    // The buyer sees it; the report moves it from revenue to refunds.
    expect((await bob.get(`/api/v1/orders/${bobOrder.id}`)).body.order.status).toBe('refunded');
    const report = (await owner.get(org(`/events/${eventId}/report`))).body.totals;
    expect(report).toMatchObject({
      revenue: 14000,
      orders: 1,
      ticketsSold: 4,
      refundedOrders: 1,
      refundedAmount: 5000,
    });
  });

  it('puts standing places back too, exactly once', async () => {
    await refund(aliceOrder.id);
    await refund(aliceOrder.id); // repeated: no-op
    await services.orders.refund(orgId, aliceOrder.id, 'again');
    expect((await request(app).get(`/api/v1/events/${eventId}/seats`)).body.seats.ga).toEqual({
      pit: 10,
    });
    expect(provider.refunds).toBe(1);
  });

  it('handles two refunds of the same order at once', async () => {
    const results = await Promise.all([refund(bobOrder.id), refund(bobOrder.id)]);
    expect(results.map((r) => r.status).sort()).toEqual(expect.arrayContaining([200]));
    for (const r of results) expect([200, 409]).toContain(r.status);
    expect(provider.refunds).toBe(1);
    expect((await OrderModel.findOne({ orgId, _id: bobOrder.id }).lean())!.status).toBe('refunded');
  });

  it('keeps the order paid when the provider fails, so it can be retried', async () => {
    provider.failNextRefund = true;
    const failed = await refund(bobOrder.id);
    expect(failed.status).toBe(502);
    expect(failed.body.error.code).toBe('REFUND_FAILED');
    expect(await OrderModel.findOne({ orgId, _id: bobOrder.id }).lean()).toMatchObject({
      status: 'paid',
      refundClaimedAt: null,
    });
    expect(await TicketModel.countDocuments({ orgId, orderId: bobOrder.id, status: 'valid' })).toBe(
      1,
    );

    expect((await refund(bobOrder.id)).body.order.status).toBe('refunded');
  });

  it('refuses orders whose tickets were used, unpaid orders, and non-admins', async () => {
    const [ticket] = (await bob.get(`/api/v1/tickets?orderId=${bobOrder.id}`)).body.tickets;
    await staff.post(org(`/events/${eventId}/check-in/scan`)).send({ qr: ticket.qr });
    const used = await refund(bobOrder.id);
    expect(used.status).toBe(409);
    expect(used.body.error).toMatchObject({
      code: 'TICKETS_USED',
      message: '1 ticket in this order has already been used at the door',
    });

    const unpaid = await buy(bob, ['front/B-2'], 0, false);
    expect((await refund(unpaid.id)).body.error.code).toBe('ORDER_NOT_REFUNDABLE');
    expect(
      (await staff.post(org(`/orders/${aliceOrder.id}/refund`)).send({ reason: 'x' })).status,
    ).toBe(403);
    expect((await owner.post(org(`/orders/${aliceOrder.id}/refund`)).send({})).status).toBe(422);
  });
});

describe('cancelling an event', () => {
  it('refunds every buyer, even of used tickets, and cancels unpaid orders', async () => {
    const [ticket] = (await bob.get(`/api/v1/tickets?orderId=${bobOrder.id}`)).body.tickets;
    await staff.post(org(`/events/${eventId}/check-in/scan`)).send({ qr: ticket.qr });
    const unpaid = await buy(alice, ['front/B-3'], 0, false);

    await owner.post(org(`/events/${eventId}/cancel`)).send({ reason: 'Storm warning' });
    expect(services.jobs.eventRefunds).toEqual([{ orgId, eventId }]);

    await services.orders.refundEvent(orgId, eventId);
    const statuses = Object.fromEntries(
      (await OrderModel.find({ orgId, eventId }).lean()).map((o) => [o._id.toString(), o.status]),
    );
    expect(statuses).toEqual({
      [aliceOrder.id]: 'refunded',
      [bobOrder.id]: 'refunded',
      [unpaid.id]: 'cancelled',
    });
    expect((await OrderModel.findOne({ orgId, _id: bobOrder.id }).lean())!.refundReason).toBe(
      'The event was cancelled: Storm warning',
    );
    expect(await TicketModel.countDocuments({ orgId, eventId, status: 'valid' })).toBe(0);
    expect(services.mailer.sent.filter((m) => m.subject === 'Refund for Jazz Night')).toHaveLength(
      2,
    );

    // Running the job again changes nothing.
    await services.orders.refundEvent(orgId, eventId);
    expect(provider.refunds).toBe(2);
  });
});
