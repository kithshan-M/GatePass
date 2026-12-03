import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { EventModel } from '../src/modules/events/event.model.js';
import { OrderModel } from '../src/modules/orders/order.model.js';
import { priceOrder } from '../src/modules/orders/pricing.js';
import type { SimulatedProvider } from '../src/modules/payments/simulated.js';
import { PromoCodeModel } from '../src/modules/promos/promo.model.js';
import { TicketModel } from '../src/modules/tickets/ticket.model.js';
import { buildTestApp, signUp } from './helpers.js';
import { buildServices, requireRedis } from './redis.js';

beforeAll(requireRedis);

type Agent = Awaited<ReturnType<typeof signUp>>['agent'];
const DAY = 86_400_000;

async function setup(event: Record<string, unknown> = {}, { publish = true } = {}) {
  const services = buildServices();
  const app = buildTestApp({ services });
  const { agent: owner } = await signUp(app, 'owner@example.com', 'Olive');
  const orgId: string = (await owner.post('/api/v1/orgs').send({ name: 'Selling Co' })).body.org.id;
  const venueId: string = (
    await owner.post(`/api/v1/orgs/${orgId}/venues`).send({
      name: 'Hall',
      address: { line1: '1 Road', city: 'Austin', country: 'US' },
      timezone: 'America/Chicago',
      seatMap: {
        width: 1000,
        height: 700,
        sections: [
          { kind: 'seated', id: 'front', name: 'Front', x: 100, y: 150, rows: 2, seatsPerRow: 5 },
        ],
      },
    })
  ).body.venue.id;
  const start = new Date(Date.now() + 10 * DAY);
  const created = await owner.post(`/api/v1/orgs/${orgId}/events`).send({
    venueId,
    title: 'Selling Night',
    category: 'music',
    startsAt: start.toISOString(),
    endsAt: new Date(start.getTime() + 3 * 3_600_000).toISOString(),
    currency: 'USD',
    tiers: [{ id: 'front', name: 'Front', price: 5000, sectionIds: ['front'] }],
    ...event,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const eventId: string = created.body.event.id;
  if (publish) {
    const published = await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`);
    expect(published.status, JSON.stringify(published.body)).toBe(200);
  }
  return { services, app, owner, orgId, eventId };
}

let buyers = 0;
async function holdSeats(app: ReturnType<typeof buildTestApp>, eventId: string, seats: string[]) {
  const { agent } = await signUp(app, `buyer${++buyers}@example.com`, 'Bea');
  const res = await agent.post(`/api/v1/events/${eventId}/hold/seats`).send({ seatIds: seats });
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return { agent, hold: res.body.hold ?? res.body };
}

const checkout = (agent: Agent, eventId: string, body: object = {}) =>
  agent
    .post(`/api/v1/events/${eventId}/checkout`)
    .set('Idempotency-Key', `key-${Math.random().toString(36).slice(2, 12)}`)
    .send(body);

async function pay(services: ReturnType<typeof buildServices>, orderId: string) {
  const order = await OrderModel.findOne({ _id: orderId }).setOptions({ crossTenant: true }).lean();
  const provider = services.provider as SimulatedProvider;
  await services.orders.handlePaymentEvent(
    (await provider.simulate(order!.payment.intentId!, 'succeed'))!,
  );
}

describe('early-bird prices', () => {
  it('charge the early price until the cutoff, then the regular one', async () => {
    const cutoff = new Date(Date.now() + 2 * DAY);
    const { app, eventId } = await setup({
      tiers: [
        {
          id: 'front',
          name: 'Front',
          price: 5000,
          sectionIds: ['front'],
          earlyBird: { price: 3500, endsAt: cutoff.toISOString() },
        },
      ],
    });
    const publicEvent = (await request(app).get(`/api/v1/events/${eventId}`)).body.event;
    expect(publicEvent.tiers[0]).toMatchObject({ price: 5000, currentPrice: 3500 });
    expect(publicEvent.priceRange).toEqual({ min: 3500, max: 3500 });

    const { agent, hold } = await holdSeats(app, eventId, ['front/A-1']);
    expect(hold.seats[0].tier).toMatchObject({ price: 3500, regularPrice: 5000 });
    expect(hold.subtotal).toBe(3500);

    // Time passes the cutoff.
    await EventModel.updateOne(
      { _id: eventId },
      { $set: { 'tiers.0.earlyBird.endsAt': new Date(Date.now() - 1000) } },
    ).setOptions({ crossTenant: true });
    const later = (await agent.get(`/api/v1/events/${eventId}/hold`)).body;
    expect((later.hold ?? later).subtotal).toBe(5000);
  });

  it('must be cheaper than the regular price and end before the event', async () => {
    const { orgId, owner, eventId } = await setup({}, { publish: false });
    const pricier = await owner.patch(`/api/v1/orgs/${orgId}/events/${eventId}`).send({
      tiers: [
        {
          id: 'front',
          name: 'Front',
          price: 5000,
          sectionIds: ['front'],
          earlyBird: { price: 6000, endsAt: new Date(Date.now() + DAY).toISOString() },
        },
      ],
    });
    expect(pricier.status).toBe(422);

    await owner.patch(`/api/v1/orgs/${orgId}/events/${eventId}`).send({
      tiers: [
        {
          id: 'front',
          name: 'Front',
          price: 5000,
          sectionIds: ['front'],
          earlyBird: { price: 4000, endsAt: new Date(Date.now() + 30 * DAY).toISOString() },
        },
      ],
    });
    const event = (await owner.get(`/api/v1/orgs/${orgId}/events/${eventId}`)).body.event;
    expect(event.publishIssues).toContain(
      'The "Front" tier\'s early-bird price must end before the event starts.',
    );
  });
});

describe('booking fees and tax', () => {
  const extras = { bookingFee: 250, tax: { name: 'VAT', rateBps: 1500, inclusive: false } };

  it('are quoted before paying and charged exactly', async () => {
    const { app, services, eventId } = await setup(extras);
    const { agent } = await holdSeats(app, eventId, ['front/A-1', 'front/A-2']);

    const expected = priceOrder({
      lines: [
        { lineKey: 'seat:front/A-1', price: 5000 },
        { lineKey: 'seat:front/A-2', price: 5000 },
      ],
      ...extras,
    });
    const quote = (await agent.get(`/api/v1/events/${eventId}/quote`)).body.quote;
    expect(quote.pricing).toMatchObject({ subtotal: 10000, fees: 500, tax: 1575, taxName: 'VAT' });
    expect(quote.total).toBe(expected.total);
    expect(quote.total).toBe(12075);

    const order = (await checkout(agent, eventId)).body.order;
    expect(order).toMatchObject({ total: 12075, pricing: { fees: 500, tax: 1575 } });
    const provider = services.provider as SimulatedProvider;
    const stored = await OrderModel.findOne({ _id: order.id })
      .setOptions({ crossTenant: true })
      .lean();
    expect((await provider.inspect(stored!.payment.intentId!)).amount).toBe('12075');
  });

  it('are shown to buyers and locked once published', async () => {
    const { app, owner, orgId, eventId } = await setup(extras);
    const publicEvent = (await request(app).get(`/api/v1/events/${eventId}`)).body.event;
    expect(publicEvent).toMatchObject({ bookingFee: 250, tax: { name: 'VAT', rateBps: 1500 } });
    const res = await owner
      .patch(`/api/v1/orgs/${orgId}/events/${eventId}`)
      .send({ bookingFee: 0 });
    expect(res.status).toBe(409);
  });
});

describe('promo codes', () => {
  const percent10 = { code: 'early10', kind: 'percent', percentBps: 1000 };

  it('are managed by admins: unique codes, valid values, own events only', async () => {
    const { app, owner, orgId, eventId } = await setup();
    const create = (body: object, agent: Agent = owner) =>
      agent.post(`/api/v1/orgs/${orgId}/promo-codes`).send(body);

    const made = await create({ ...percent10, eventIds: [eventId] });
    expect(made.status).toBe(201);
    expect(made.body.promoCode).toMatchObject({ code: 'EARLY10', usedCount: 0, active: true });
    expect((await create(percent10)).status).toBe(422); // same code
    expect((await create({ code: 'FIVE', kind: 'amount', amount: 500 })).status).toBe(422); // no currency
    expect(
      (await create({ code: 'BOTH', kind: 'percent', percentBps: 1000, amount: 5 })).status,
    ).toBe(422);
    expect(
      (await create({ ...percent10, code: 'OTHER', eventIds: ['64b7f0c2a1b2c3d4e5f60718'] }))
        .status,
    ).toBe(422);

    const { agent: staff } = await signUp(app, 'staff@example.com', 'Sam');
    await owner
      .post(`/api/v1/orgs/${orgId}/members`)
      .send({ email: 'staff@example.com', role: 'staff' });
    expect((await create({ ...percent10, code: 'STAFF' }, staff)).status).toBe(403);
    expect((await staff.get(`/api/v1/orgs/${orgId}/promo-codes`)).status).toBe(403);

    const list = (await owner.get(`/api/v1/orgs/${orgId}/promo-codes`)).body.promoCodes;
    expect(list.map((p: { code: string }) => p.code)).toEqual(['EARLY10']);
  });

  it('discount the tickets at checkout, and explain codes that do not work', async () => {
    const { app, owner, orgId, eventId } = await setup({ bookingFee: 100 });
    const past = new Date(Date.now() - DAY).toISOString();
    await owner.post(`/api/v1/orgs/${orgId}/promo-codes`).send(percent10);
    await owner.post(`/api/v1/orgs/${orgId}/promo-codes`).send({
      code: 'OLD',
      kind: 'percent',
      percentBps: 5000,
      endsAt: past,
      startsAt: new Date(Date.now() - 2 * DAY).toISOString(),
    });
    await owner
      .post(`/api/v1/orgs/${orgId}/promo-codes`)
      .send({ code: 'LKR500', kind: 'amount', amount: 50000, currency: 'LKR' });
    await owner
      .post(`/api/v1/orgs/${orgId}/promo-codes`)
      .send({ code: 'OFF', kind: 'percent', percentBps: 1000, active: false });

    const { agent } = await holdSeats(app, eventId, ['front/A-1']);
    const quote = (code: string) =>
      agent.get(`/api/v1/events/${eventId}/quote`).query({ promoCode: code });

    const good = (await quote('early10')).body.quote;
    expect(good.pricing).toMatchObject({ subtotal: 5000, discount: 500, fees: 100 });
    expect(good.total).toBe(4600);
    expect(good.promo).toMatchObject({ code: 'EARLY10' });

    const messages = {
      NOPE: "That promo code isn't valid",
      OFF: "That promo code isn't valid",
      OLD: 'That promo code has expired',
      LKR500: "That promo code doesn't apply to this event",
    };
    for (const [code, message] of Object.entries(messages)) {
      const res = await quote(code);
      expect(res.status, code).toBe(422);
      expect(res.body.error.message).toBe(message);
      expect(res.body.error.details.fieldErrors.promoCode).toBeDefined();
    }

    const order = (await checkout(agent, eventId, { promoCode: 'EARLY10' })).body.order;
    expect(order).toMatchObject({ total: 4600, promoCode: 'EARLY10' });
    expect((await PromoCodeModel.findOne({ orgId, code: 'EARLY10' }).lean())!.usedCount).toBe(1);
  });

  it('respect their use limit, and give uses back when orders end unpaid', async () => {
    const { app, services, owner, orgId, eventId } = await setup();
    await owner
      .post(`/api/v1/orgs/${orgId}/promo-codes`)
      .send({ code: 'ONCE', kind: 'percent', percentBps: 2000, maxUses: 1 });
    const used = async () =>
      (await PromoCodeModel.findOne({ orgId, code: 'ONCE' }).lean())!.usedCount;

    const first = await holdSeats(app, eventId, ['front/A-1']);
    const firstOrder = (await checkout(first.agent, eventId, { promoCode: 'ONCE' })).body.order;
    expect(await used()).toBe(1);

    const second = await holdSeats(app, eventId, ['front/A-2']);
    const refused = await checkout(second.agent, eventId, { promoCode: 'ONCE' });
    expect(refused.status).toBe(422);
    expect(refused.body.error.message).toBe('That promo code has been used up');

    // The first buyer gives up: the use comes back, once.
    expect((await first.agent.post(`/api/v1/orders/${firstOrder.id}/cancel`)).status).toBe(200);
    await first.agent.post(`/api/v1/orders/${firstOrder.id}/cancel`);
    expect(await used()).toBe(0);

    const ok = (await checkout(second.agent, eventId, { promoCode: 'ONCE' })).body.order;
    await pay(services, ok.id);
    expect(await used()).toBe(1);
  });

  it('a full discount makes the order free: no payment at all', async () => {
    const { app, owner, orgId, eventId } = await setup();
    await owner
      .post(`/api/v1/orgs/${orgId}/promo-codes`)
      .send({ code: 'COMP', kind: 'percent', percentBps: 10_000 });
    const { agent } = await holdSeats(app, eventId, ['front/A-1']);
    const order = (await checkout(agent, eventId, { promoCode: 'COMP' })).body.order;
    expect(order).toMatchObject({ status: 'paid', total: 0, payment: { provider: 'none' } });
  });

  it('can only be deleted while unused', async () => {
    const { app, services, owner, orgId, eventId } = await setup();
    const id = (
      await owner.post(`/api/v1/orgs/${orgId}/promo-codes`).send({ ...percent10, maxUses: 5 })
    ).body.promoCode.id;
    const { agent } = await holdSeats(app, eventId, ['front/A-1']);
    await pay(services, (await checkout(agent, eventId, { promoCode: 'EARLY10' })).body.order.id);

    expect((await owner.delete(`/api/v1/orgs/${orgId}/promo-codes/${id}`)).status).toBe(409);
    const lower = await owner.patch(`/api/v1/orgs/${orgId}/promo-codes/${id}`).send({ maxUses: 0 });
    expect(lower.status).toBe(422);
    const off = await owner
      .patch(`/api/v1/orgs/${orgId}/promo-codes/${id}`)
      .send({ active: false });
    expect(off.body.promoCode.active).toBe(false);
  });
});

describe('partial refunds', () => {
  it("return each ticket's share, void it, and put it back on sale", async () => {
    const { app, services, owner, orgId, eventId } = await setup({
      bookingFee: 250,
      tax: { name: 'VAT', rateBps: 1500, inclusive: false },
    });
    await owner.post(`/api/v1/orgs/${orgId}/promo-codes`).send(percent10Off());
    const { agent } = await holdSeats(app, eventId, ['front/A-1', 'front/A-2', 'front/A-3']);
    const order = (await checkout(agent, eventId, { promoCode: 'TENOFF' })).body.order;
    await pay(services, order.id);

    const detail = (await owner.get(`/api/v1/orgs/${orgId}/orders/${order.id}`)).body;
    expect(detail.tickets).toHaveLength(3);
    const shares = detail.tickets.map((t: { amount: number }) => t.amount);
    expect(shares.reduce((a: number, b: number) => a + b, 0)).toBe(order.total);
    const [first, second, third] = detail.tickets as {
      id: string;
      amount: number;
      label: string;
    }[];

    const partial = await owner
      .post(`/api/v1/orgs/${orgId}/orders/${order.id}/refund`)
      .send({ reason: 'Friend cannot come', ticketIds: [first!.id] });
    expect(partial.status).toBe(200);
    expect(partial.body.order).toMatchObject({ status: 'paid', refundedAmount: first!.amount });
    expect(partial.body.order.refunds).toHaveLength(1);

    const stored = await OrderModel.findOne({ orgId, _id: order.id }).lean();
    const provider = services.provider as SimulatedProvider;
    expect((await provider.inspect(stored!.payment.intentId!)).refundedAmount).toBe(
      String(first!.amount),
    );
    expect((await TicketModel.findOne({ orgId, _id: first!.id }).lean())!.status).toBe('void');
    expect((await TicketModel.findOne({ orgId, _id: second!.id }).lean())!.status).toBe('valid');

    // The seat is back on sale.
    const { seats } = (await request(app).get(`/api/v1/events/${eventId}/seats`)).body;
    expect(seats.sold).not.toContain('front/A-1');
    expect(seats.sold).toContain('front/A-2');

    const email = services.mailer.sent.at(-1)!;
    expect(email.subject).toBe('Partial refund for Selling Night');
    expect(email.text).toContain('Your other tickets still work.');

    // Refunding the same ticket again is refused.
    const again = await owner
      .post(`/api/v1/orgs/${orgId}/orders/${order.id}/refund`)
      .send({ reason: 'x', ticketIds: [first!.id] });
    expect(again.status).toBe(422);

    // Refunding the rest completes the refund, to the cent.
    const rest = await owner
      .post(`/api/v1/orgs/${orgId}/orders/${order.id}/refund`)
      .send({ reason: 'Event moved' });
    expect(rest.body.order).toMatchObject({ status: 'refunded', refundedAmount: order.total });
    expect(rest.body.order.refunds.map((r: { amount: number }) => r.amount)).toEqual([
      first!.amount,
      second!.amount + third!.amount,
    ]);
  });

  it('refuse tickets already used at the door', async () => {
    const { app, services, owner, orgId, eventId } = await setup();
    const { agent } = await holdSeats(app, eventId, ['front/A-1', 'front/A-2']);
    const order = (await checkout(agent, eventId)).body.order;
    await pay(services, order.id);
    const [ticket] = (await agent.get('/api/v1/tickets')).body.tickets;
    await owner
      .post(`/api/v1/orgs/${orgId}/events/${eventId}/check-in/scan`)
      .send({ qr: ticket.qr });

    const res = await owner
      .post(`/api/v1/orgs/${orgId}/orders/${order.id}/refund`)
      .send({ reason: 'x', ticketIds: [ticket.id] });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('TICKETS_USED');
  });

  it('count in reports and earnings', async () => {
    const { app, services, owner, orgId, eventId } = await setup();
    const { agent } = await holdSeats(app, eventId, ['front/A-1', 'front/A-2']);
    const order = (await checkout(agent, eventId)).body.order;
    await pay(services, order.id);
    const [ticket] = (await owner.get(`/api/v1/orgs/${orgId}/orders/${order.id}`)).body.tickets;
    await owner
      .post(`/api/v1/orgs/${orgId}/orders/${order.id}/refund`)
      .send({ reason: 'x', ticketIds: [ticket.id] });

    const report = (await owner.get(`/api/v1/orgs/${orgId}/events/${eventId}/report`)).body;
    expect(report.totals).toMatchObject({
      revenue: 5000,
      refundedAmount: 5000,
      partlyRefundedOrders: 1,
      ticketsSold: 1,
    });
    const [usd] = (await owner.get(`/api/v1/orgs/${orgId}/payouts`)).body.earnings;
    expect(usd).toMatchObject({ gross: 10000, refunded: 5000, net: 5000 });
  });
});

function percent10Off() {
  return { code: 'TENOFF', kind: 'percent', percentBps: 1000 };
}
