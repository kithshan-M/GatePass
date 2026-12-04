import { QueueEvents } from 'bullmq';
import { Redis } from 'ioredis';
import Stripe from 'stripe';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BullJobs, createQueues, startWorkers } from '../src/jobs/queues.js';
import { createLogger } from '../src/lib/logger.js';
import { OrderModel } from '../src/modules/orders/order.model.js';
import { OrdersService } from '../src/modules/orders/orders.service.js';
import { SimulatedProvider } from '../src/modules/payments/simulated.js';
import { StripeProvider } from '../src/modules/payments/stripe.js';
import { buildTestApp, signUp, testConfig } from './helpers.js';
import {
  RecordingBroadcaster,
  TEST_PREFIX,
  TEST_REDIS_URL,
  buildServices,
  requireRedis,
} from './redis.js';

beforeAll(requireRedis);

const DAY = 24 * 60 * 60 * 1000;
const inDays = (d: number, h = 0) => new Date(Date.now() + d * DAY + h * 3600_000).toISOString();

const seatMap = {
  width: 1000,
  height: 700,
  stage: { x: 350, y: 20, width: 300, height: 60 },
  sections: [
    { kind: 'seated', id: 'front', name: 'Front', x: 100, y: 150, rows: 2, seatsPerRow: 5 },
    { kind: 'ga', id: 'pit', name: 'Pit', x: 600, y: 150, width: 200, height: 100, capacity: 3 },
  ],
};

type Agent = Awaited<ReturnType<typeof signUp>>['agent'];
type Services = ReturnType<typeof buildServices>;

let services: Services;
let broadcaster: RecordingBroadcaster;
let app: ReturnType<typeof buildTestApp>;
let owner: Agent;
let alice: Agent;
let bob: Agent;
let orgId: string;
let eventId: string;
let keyCounter = 0;

const key = () => `test-key-${++keyCounter}-${Date.now()}`;
const ev = (path = '') => `/api/v1/events/${eventId}${path}`;

async function publish(
  tiers: unknown[] = [
    { id: 'front', name: 'Front', price: 5000, sectionIds: ['front'] },
    { id: 'pit', name: 'Pit', price: 2000, sectionIds: ['pit'] },
  ],
) {
  const venueId = (
    await owner.post(`/api/v1/orgs/${orgId}/venues`).send({
      name: `Hall ${++keyCounter}`,
      address: { line1: '1 Galle Face', city: 'Colombo', country: 'LK' },
      timezone: 'Asia/Colombo',
      seatMap,
    })
  ).body.venue.id;
  const created = await owner.post(`/api/v1/orgs/${orgId}/events`).send({
    venueId,
    title: 'Jazz Night',
    category: 'music',
    startsAt: inDays(10),
    endsAt: inDays(10, 3),
    currency: 'USD',
    tiers,
  });
  const id: string = created.body.event.id;
  expect((await owner.post(`/api/v1/orgs/${orgId}/events/${id}/publish`)).status).toBe(200);
  return id;
}

async function checkout(agent: Agent, idempotencyKey = key()) {
  return agent.post(ev('/checkout')).set('Idempotency-Key', idempotencyKey).send();
}

async function holdAndCheckout(agent: Agent, seatIds: string[], pit = 0) {
  if (seatIds.length)
    expect((await agent.post(ev('/hold/seats')).send({ seatIds })).status).toBe(200);
  if (pit)
    expect((await agent.put(ev('/hold/standing/pit')).send({ quantity: pit })).status).toBe(200);
  const res = await checkout(agent);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.order as { id: string; [k: string]: unknown };
}

const pay = (agent: Agent, orderId: string, outcome: 'succeed' | 'decline' = 'succeed') =>
  agent.post(`/api/v1/orders/${orderId}/simulate`).send({ outcome });

beforeEach(async () => {
  broadcaster = new RecordingBroadcaster();
  services = buildServices({ broadcaster });
  app = buildTestApp({ services });
  owner = (await signUp(app, 'owner@example.com')).agent;
  alice = (await signUp(app, 'alice@example.com')).agent;
  bob = (await signUp(app, 'bob@example.com')).agent;
  orgId = (await owner.post('/api/v1/orgs').send({ name: 'Jazz Fest' })).body.org.id;
  eventId = await publish();
});

describe('checkout', () => {
  it('turns the hold into a priced order awaiting payment', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1', 'front/A-2'], 1);
    expect(order).toMatchObject({
      status: 'pending_payment',
      reference: expect.stringMatching(/^GP-[2-9A-HJ-NP-Z]{8}$/),
      ticketCount: 3,
      total: 12000,
      currency: 'USD',
      event: { title: 'Jazz Night', venue: expect.stringContaining('Colombo') },
      payment: { provider: 'simulated', clientSecret: expect.stringMatching(/^sim_pi_/) },
      items: [
        expect.objectContaining({
          kind: 'seat',
          seatId: 'front/A-1',
          price: 5000,
          tierName: 'Front',
        }),
        expect.objectContaining({ kind: 'seat', seatId: 'front/A-2' }),
        expect.objectContaining({
          kind: 'standing',
          sectionId: 'pit',
          quantity: 1,
          unitPrice: 2000,
        }),
      ],
    });
    expect(services.jobs.expiries).toEqual([
      { orderId: order.id, at: new Date(order.expiresAt as string) },
    ]);
  });

  it('gives the hold one extra grace period when checkout starts', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    // The hold had ~600s left; checkout guarantees at least the 300s grace, so it stays ~600s.
    const left = Date.parse(order.expiresAt as string) - Date.now();
    expect(left).toBeGreaterThan(290_000);
    expect(Date.parse((await alice.get(ev('/hold'))).body.hold.expiresAt)).toBe(
      Date.parse(order.expiresAt as string),
    );
  });

  it('returns the same order when retried with the same key, even concurrently', async () => {
    await alice.post(ev('/hold/seats')).send({ seatIds: ['front/A-1'] });
    const k = key();
    const [a, b] = await Promise.all([checkout(alice, k), checkout(alice, k)]);
    expect(a.body.order.id).toBe(b.body.order.id);
    expect((await checkout(alice, k)).body.order.id).toBe(a.body.order.id);
    expect(await OrderModel.countDocuments({ orgId })).toBe(1);
  });

  it('requires an idempotency key, a non-empty hold and an event on sale', async () => {
    expect((await alice.post(ev('/checkout')).send()).status).toBe(400);
    const empty = await checkout(alice);
    expect(empty.status).toBe(409);
    expect(empty.body.error.code).toBe('EMPTY_HOLD');
    expect((await request(app).post(ev('/checkout')).set('Idempotency-Key', key())).status).toBe(
      401,
    );

    await alice.post(ev('/hold/seats')).send({ seatIds: ['front/A-1'] });
    await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/cancel`).send({ reason: 'Storm' });
    expect((await checkout(alice)).body.error.code).toBe('NOT_ON_SALE');
  });

  it('replaces an unpaid order when the buyer checks out again', async () => {
    const first = await holdAndCheckout(alice, ['front/A-1']);
    await alice.post(ev('/hold/seats')).send({ seatIds: ['front/A-2'] });
    const second = (await checkout(alice)).body.order;
    expect(second.ticketCount).toBe(2);
    expect((await alice.get(`/api/v1/orders/${first.id}`)).body.order.status).toBe('cancelled');
  });

  it('completes free orders without a payment', async () => {
    eventId = await publish([{ id: 'free', name: 'Free', price: 0, sectionIds: ['front', 'pit'] }]);
    const order = await holdAndCheckout(alice, ['front/A-1']);
    expect(order).toMatchObject({ status: 'paid', total: 0, payment: { provider: 'none' } });
    expect((await request(app).get(ev('/seats'))).body.seats.sold).toEqual(['front/A-1']);
  });
});

describe('payment', () => {
  it('sells the seats when payment succeeds and tells every viewer', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1', 'front/A-2'], 2);
    broadcaster.changes.length = 0;

    const paid = await pay(alice, order.id);
    expect(paid.body.order).toMatchObject({ status: 'paid', paidAt: expect.any(String) });
    expect(paid.body.order.payment).not.toHaveProperty('clientSecret');

    const seats = (await request(app).get(ev('/seats'))).body.seats;
    expect(seats).toEqual({ held: [], sold: ['front/A-1', 'front/A-2'], ga: { pit: 1 } });
    expect(broadcaster.changes).toEqual([
      {
        eventId,
        change: { held: [], released: [], sold: ['front/A-1', 'front/A-2'], ga: { pit: 1 } },
      },
    ]);
    // The buyer's hold is used up.
    expect((await alice.get(ev('/hold'))).body.hold.ticketCount).toBe(0);
    // Nobody can hold a sold seat.
    const taken = await bob.post(ev('/hold/seats')).send({ seatIds: ['front/A-1'] });
    expect(taken.body.error.code).toBe('SEATS_UNAVAILABLE');
  });

  it('keeps the order open after a declined card so the buyer can retry', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    const declined = await pay(alice, order.id, 'decline');
    expect(declined.body.order).toMatchObject({
      status: 'pending_payment',
      payment: { lastError: 'Your card was declined (simulated).' },
    });
    expect((await pay(alice, order.id)).body.order.status).toBe('paid');
  });

  it('processes a repeated success only once', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    await pay(alice, order.id);
    const doc = await OrderModel.findOne({ orgId, _id: order.id }).lean();
    await services.orders.handlePaymentEvent({
      id: 'dup',
      type: 'succeeded',
      intentId: doc!.payment.intentId!,
    });
    await services.orders.finalize(order.id);
    expect((await alice.get(`/api/v1/orders/${order.id}`)).body.order.status).toBe('paid');
    expect((await request(app).get(ev('/seats'))).body.seats.sold).toEqual(['front/A-1']);
  });

  it('completes a late payment if the seats are still free', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    await alice.delete(ev('/hold')); // as if the hold expired
    expect((await pay(alice, order.id)).body.order.status).toBe('paid');
  });

  it('refunds a late payment when someone else got the seats', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    await alice.delete(ev('/hold')); // as if the hold expired...
    await bob.post(ev('/hold/seats')).send({ seatIds: ['front/A-1'] }); // ...and Bob took the seat

    const res = await pay(alice, order.id);
    expect(res.body.order).toMatchObject({
      status: 'failed',
      failureReason: 'seats_unavailable',
      refundedAt: expect.any(String),
    });
    const doc = await OrderModel.findOne({ orgId, _id: order.id }).lean();
    expect(await (services.provider as SimulatedProvider).isRefunded(doc!.payment.intentId!)).toBe(
      true,
    );
    // Bob still holds his seat; nothing was sold.
    expect((await request(app).get(ev('/seats'))).body.seats).toMatchObject({
      held: ['front/A-1'],
      sold: [],
    });
  });

  it('refunds when the event was cancelled before payment completed', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/cancel`).send({ reason: 'Storm' });
    expect((await pay(alice, order.id)).body.order).toMatchObject({
      status: 'failed',
      failureReason: 'event_cancelled',
    });
  });

  it('confirms payment by asking the provider when no webhook arrived', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    const doc = await OrderModel.findOne({ orgId, _id: order.id }).lean();
    // The payment succeeds at the provider, but nobody tells us.
    await (services.provider as SimulatedProvider).simulate(doc!.payment.intentId!, 'succeed');
    expect((await alice.get(`/api/v1/orders/${order.id}`)).body.order.status).toBe('paid');
  });
});

describe('cancelling and expiry', () => {
  it('lets the buyer abandon an unpaid order, but not a paid one', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    const res = await alice.post(`/api/v1/orders/${order.id}/cancel`);
    expect(res.body.order.status).toBe('cancelled');
    // The seats stay held, so the buyer can check out again.
    expect((await alice.get(ev('/hold'))).body.hold.ticketCount).toBe(1);
    expect((await pay(alice, order.id)).status).toBe(409);

    const paid = await holdAndCheckout(alice, []);
    await pay(alice, paid.id);
    expect((await alice.post(`/api/v1/orders/${paid.id}/cancel`)).body.error.code).toBe(
      'ORDER_NOT_PENDING',
    );
  });

  it('expires unpaid orders and cancels their payment', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    await OrderModel.updateOne(
      { orgId, _id: order.id },
      { $set: { expiresAt: new Date(Date.now() - 1000) } },
    );
    await services.orders.expire(order.id);
    expect((await alice.get(`/api/v1/orders/${order.id}`)).body.order.status).toBe('expired');
    // The payment can no longer be completed.
    expect((await pay(alice, order.id)).status).toBe(409);
  });

  it('reschedules an expiry job that fires early', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    services.jobs.expiries.length = 0;
    await services.orders.expire(order.id);
    expect((await alice.get(`/api/v1/orders/${order.id}`)).body.order.status).toBe(
      'pending_payment',
    );
    expect(services.jobs.expiries).toHaveLength(1);
  });
});

describe('order access', () => {
  it('lists your own orders and hides other people’s', async () => {
    const order = await holdAndCheckout(alice, ['front/A-1']);
    expect(
      (await alice.get('/api/v1/orders')).body.orders.map((o: { id: string }) => o.id),
    ).toEqual([order.id]);
    expect((await bob.get('/api/v1/orders')).body.orders).toEqual([]);
    expect((await bob.get(`/api/v1/orders/${order.id}`)).status).toBe(404);
    expect((await pay(bob, order.id)).status).toBe(404);
  });

  it('tells the browser which payment provider to load', async () => {
    expect((await request(app).get('/api/v1/payments/config')).body).toEqual({
      provider: 'simulated',
      publishableKey: null,
    });
  });

  it('says when the site is a demo, so every page can show it', async () => {
    const demo = buildTestApp({ config: { ...testConfig, DEMO_MODE: true } });
    expect((await request(demo).get('/api/v1/payments/config')).body).toEqual({
      provider: 'simulated',
      publishableKey: null,
      demo: true,
    });
  });
});

describe('Stripe webhooks', () => {
  const secret = 'whsec_test_secret';
  const stripe = new StripeProvider('sk_test_dummy', 'pk_test_dummy', secret);
  const signed = (payload: string) => Stripe.webhooks.generateTestHeaderString({ payload, secret });
  const body = (type: string, intentId = 'pi_123') =>
    JSON.stringify({
      id: `evt_${Math.random().toString(36).slice(2)}`,
      object: 'event',
      type,
      data: {
        object: {
          id: intentId,
          object: 'payment_intent',
          last_payment_error: { message: 'Card declined' },
        },
      },
    });

  it('verifies the signature and queues the event', async () => {
    const s = buildServices({ provider: stripe });
    const stripeApp = buildTestApp({ services: s });
    const payload = body('payment_intent.succeeded');
    const res = await request(stripeApp)
      .post('/api/v1/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signed(payload))
      .send(payload);
    expect(res.status).toBe(200);
    expect(s.jobs.payments).toEqual([
      { id: JSON.parse(payload).id, type: 'succeeded', intentId: 'pi_123' },
    ]);
  });

  it('rejects bad signatures and ignores unrelated events', async () => {
    const s = buildServices({ provider: stripe });
    const stripeApp = buildTestApp({ services: s });
    const payload = body('payment_intent.succeeded');
    const forged = await request(stripeApp)
      .post('/api/v1/payments/webhook')
      .set('Content-Type', 'application/json')
      // Always change the first signature character (to '0', or '1' if it already was '0').
      .set(
        'Stripe-Signature',
        signed(payload).replace(/v1=(\w)/, (_m, c: string) => `v1=${c === '0' ? '1' : '0'}`),
      )
      .send(payload);
    expect(forged.status).toBe(400);

    const other = body('customer.created');
    const ignored = await request(stripeApp)
      .post('/api/v1/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signed(other))
      .send(other);
    expect(ignored.status).toBe(200);
    expect(s.jobs.payments).toEqual([]);
  });

  it('maps payment failures', () => {
    const payload = body('payment_intent.payment_failed');
    expect(stripe.parseWebhook(Buffer.from(payload), signed(payload))).toMatchObject({
      type: 'failed',
      intentId: 'pi_123',
      failureMessage: 'Card declined',
    });
  });

  it('is not available with simulated payments', async () => {
    expect((await request(app).post('/api/v1/payments/webhook').send('{}')).status).toBe(404);
  });
});

describe('BullMQ jobs', () => {
  let connection: Redis;
  afterAll(() => connection?.disconnect());

  it('processes payment events through the real queue and worker', async () => {
    connection = new Redis(TEST_REDIS_URL, { maxRetriesPerRequest: null });
    const prefix = `${TEST_PREFIX}bull`;
    const queues = createQueues(connection, prefix);
    const jobs = new BullJobs(queues);
    const orders = new OrdersService({
      holds: services.holds,
      store: services.store,
      provider: services.provider,
      jobs,
      graceSeconds: 300,
      logger: createLogger({ level: 'silent' }),
    });
    const stop = await startWorkers({
      connection,
      prefix,
      queues,
      jobs,
      orders,
      tickets: services.tickets,
      store: services.store,
      holds: services.holds,
      mailer: services.mailer,
      logger: createLogger({ level: 'silent' }),
      sweepEveryMs: 60_000,
    });
    const events = new QueueEvents('orders', { connection: connection.duplicate(), prefix });
    const notificationEvents = new QueueEvents('notifications', {
      connection: connection.duplicate(),
      prefix,
    });
    /** Jobs are added asynchronously by other jobs; wait for one to appear, then finish. */
    async function finished(queue: typeof queues.orders, id: string, on: QueueEvents) {
      for (let i = 0; i < 50; i++) {
        const job = await queue.getJob(id);
        if (job) return job.waitUntilFinished(on, 10_000);
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error(`Job ${id} never appeared`);
    }

    try {
      const order = await holdAndCheckout(alice, ['front/A-1']);
      const doc = await OrderModel.findOne({ orgId, _id: order.id }).lean();
      const intentId = doc!.payment.intentId!;
      await (services.provider as SimulatedProvider).simulate(intentId, 'succeed');

      const event = { id: 'evt_bull_1', type: 'succeeded' as const, intentId };
      await jobs.processPayment(event);
      await jobs.processPayment(event); // a duplicate delivery is deduplicated by job id
      await finished(queues.orders, 'payment-evt_bull_1', events);
      expect((await OrderModel.findOne({ orgId, _id: order.id }).lean())!.status).toBe('paid');

      // Paying queues ticket issuing, which queues the email: the whole chain runs.
      await finished(queues.orders, `tickets-${order.id}`, events);
      await finished(queues.notifications, `email-${order.id}`, notificationEvents);
      const paid = await OrderModel.findOne({ orgId, _id: order.id }).lean();
      expect(paid!.ticketsIssuedAt).toBeTruthy();
      expect(paid!.ticketsEmailedAt).toBeTruthy();
      const ticketMails = services.mailer.sent.filter((m) => m.subject.startsWith('Your tickets'));
      expect(ticketMails.map((m) => m.to)).toEqual(['alice@example.com']);
      expect(await queues.orders.getJobCounts('waiting', 'active')).toEqual({
        waiting: 0,
        active: 0,
      });
    } finally {
      await stop();
      await Promise.all([events.close(), notificationEvents.close()]);
      await queues.close();
    }
  });
});
