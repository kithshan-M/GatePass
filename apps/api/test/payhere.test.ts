import { createHash } from 'node:crypto';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config/env.js';
import { createLogger } from '../src/lib/logger.js';
import { AuditModel } from '../src/modules/audit/audit.model.js';
import { OrderModel } from '../src/modules/orders/order.model.js';
import { OrganizationModel } from '../src/modules/orgs/organization.model.js';
import { PayHereProvider, payhereAmount } from '../src/modules/payments/payhere.js';
import { SimulatedProvider } from '../src/modules/payments/simulated.js';
import { TicketModel } from '../src/modules/tickets/ticket.model.js';
import { UserModel } from '../src/modules/users/user.model.js';
import { buildTestApp, signUp, testConfig } from './helpers.js';
import { TEST_PREFIX, buildServices, requireRedis, testRedis } from './redis.js';

/**
 * Phase 15: PayHere checkout, notifications, refunds and status checks, and
 * the ledger GatePass keeps to pay organizers by bank transfer.
 */

const MERCHANT = { id: '1211149', secret: 'MzQ5ODM2MTk0NDE3NjU3NjkyNDEyMjQ3NzA3MjkyMjI1MTk0' };
const upperMd5 = (s: string) => createHash('md5').update(s).digest('hex').toUpperCase();

/** Signs a notification the way PayHere does. */
function notification(fields: {
  orderId: string;
  amount: string;
  currency?: string;
  status: string;
  paymentId?: string;
  merchantId?: string;
}) {
  const merchantId = fields.merchantId ?? MERCHANT.id;
  const currency = fields.currency ?? 'LKR';
  return new URLSearchParams({
    merchant_id: merchantId,
    order_id: fields.orderId,
    payment_id: fields.paymentId ?? '320025071278',
    payhere_amount: fields.amount,
    payhere_currency: currency,
    status_code: fields.status,
    md5sig: upperMd5(
      merchantId +
        fields.orderId +
        fields.amount +
        currency +
        fields.status +
        upperMd5(MERCHANT.secret),
    ),
    method: 'VISA',
    status_message: fields.status === '-2' ? 'Card declined by the bank' : 'Successfully completed',
  }).toString();
}

/** Stands in for PayHere's Merchant API. */
class FakePayHere {
  calls: { method: string; url: string; body: unknown; auth: string | null }[] = [];
  /** What the Retrieval API answers, per order id. */
  payments = new Map<string, { payment_id: number; status: string; amount: number }[]>();
  refundAnswer: { status: number; msg: string; data: unknown } = {
    status: 1,
    msg: 'Successfully processed the refund',
    data: 560034010257,
  };

  fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = init?.body ? String(init.body) : undefined;
    this.calls.push({
      method: init?.method ?? 'GET',
      url,
      body: body && headers.get('content-type') === 'application/json' ? JSON.parse(body) : body,
      auth: headers.get('authorization'),
    });
    const json = (status: number, data: unknown) =>
      new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json' },
      });
    if (url.endsWith('/merchant/v1/oauth/token')) {
      return json(200, {
        access_token: 'token-1',
        token_type: 'bearer',
        expires_in: 599,
        scope: 'SANDBOX',
      });
    }
    if (url.includes('/merchant/v1/payment/search')) {
      const orderId = new URL(url).searchParams.get('order_id')!;
      const found = this.payments.get(orderId) ?? [];
      return json(200, {
        status: found.length ? 1 : -1,
        msg: found.length ? 'Payments with order_id:' + orderId : 'No payments found',
        data: found.length
          ? found.map((p) => ({
              ...p,
              order_id: orderId,
              currency: 'LKR',
              date: '2026-12-04 10:00:00',
            }))
          : null,
      });
    }
    if (url.endsWith('/merchant/v1/payment/refund')) return json(200, this.refundAnswer);
    return json(404, { error: 'not_found' });
  }) as typeof fetch;

  callsTo(path: string) {
    return this.calls.filter((c) => c.url.includes(path));
  }
}

beforeAll(requireRedis);

const DAY = 86_400_000;
const inDays = (d: number, h = 0) => new Date(Date.now() + d * DAY + h * 3_600_000).toISOString();
const ADMIN = 'admin@gatepass.example';
type Agent = Awaited<ReturnType<typeof signUp>>['agent'];

let fake: FakePayHere;
let services: ReturnType<typeof buildServices>;
let app: ReturnType<typeof buildTestApp>;
let n = 0;

beforeEach(() => {
  fake = new FakePayHere();
  const provider = new PayHereProvider(
    {
      merchantId: MERCHANT.id,
      merchantSecret: MERCHANT.secret,
      appId: '4OVxhGJEsY04JFnJxS0sBN3wu',
      appSecret: '4Ju2JlfRZ8Z4Dk1jbKk4Mw8iVkUPF4fGU8SP6Lp3uDT9',
      env: 'sandbox',
      notifyUrl: 'https://gatepass.example/api/v1/payments/payhere/notify',
    },
    {
      redis: testRedis(),
      logger: createLogger({ level: 'silent' }),
      fetch: fake.fetch,
      prefix: `${TEST_PREFIX}${++n}:`,
    },
  );
  services = buildServices({ provider, payoutsRequired: true, feeBps: 500 });
  app = buildTestApp({
    services,
    config: { ...testConfig, PLATFORM_ADMIN_EMAILS: [ADMIN] },
  });
});

const BANK = {
  bankName: 'Commercial Bank',
  branch: 'Colombo 03',
  accountName: 'Lotus Events (Pvt) Ltd',
  accountNumber: '8001 2345 6789',
};

/** An organizer with bank details and a published LKR event (Rs 2,500 a seat). */
async function setup({ currency = 'LKR', bank = true } = {}) {
  const owner = await signUp(app, 'olivia@example.com', 'Olivia Owner');
  const orgId: string = (await owner.agent.post('/api/v1/orgs').send({ name: 'Lotus Events' })).body
    .org.id;
  const org = (path = '') => `/api/v1/orgs/${orgId}${path}`;
  if (bank) {
    const res = await owner.agent.put(org('/payouts/bank-account')).send(BANK);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  }
  const venueId: string = (
    await owner.agent.post(org('/venues')).send({
      name: 'Lotus Hall',
      address: { line1: '1 Galle Face', city: 'Colombo', country: 'LK' },
      timezone: 'Asia/Colombo',
      seatMap: {
        width: 1000,
        height: 700,
        sections: [
          { kind: 'seated', id: 'front', name: 'Front', x: 100, y: 100, rows: 2, seatsPerRow: 5 },
        ],
      },
    })
  ).body.venue.id;
  const eventId: string = (
    await owner.agent.post(org('/events')).send({
      venueId,
      title: 'Kandy Nights',
      category: 'music',
      startsAt: inDays(7),
      endsAt: inDays(7, 3),
      currency,
      tiers: [{ id: 'front', name: 'Front', price: 250_000, sectionIds: ['front'] }],
    })
  ).body.event.id;
  const published = await owner.agent.post(org(`/events/${eventId}/publish`));
  return { owner, orgId, org, eventId, published };
}

async function checkout(agent: Agent, eventId: string, seats: string[]) {
  await agent.post(`/api/v1/events/${eventId}/hold/seats`).send({ seatIds: seats });
  const res = await agent
    .post(`/api/v1/events/${eventId}/checkout`)
    .set('Idempotency-Key', `ph-${++n}-${Date.now()}`);
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.order as { id: string; reference: string; total: number; payment: object };
}

const notify = (body: string) =>
  request(app)
    .post('/api/v1/payments/payhere/notify')
    .set('Content-Type', 'application/x-www-form-urlencoded')
    .send(body);

/** A buyer with a paid order for two seats (Rs 5,000). */
async function paidOrder(eventId: string, seats = ['front/A-1', 'front/A-2']) {
  const buyer = await signUp(app, `buyer${++n}@example.com`, 'Nimal Perera');
  const order = await checkout(buyer.agent, eventId, seats);
  const res = await notify(
    notification({
      orderId: order.id,
      amount: payhereAmount(order.total),
      status: '2',
      paymentId: `9${n}`,
    }),
  );
  expect(res.status).toBe(200);
  fake.payments.set(order.id, [
    { payment_id: Number(`9${n}`), status: 'RECEIVED', amount: order.total / 100 },
  ]);
  return { buyer, order };
}

// ---------------------------------------------------------------------------

describe('PayHere checkout', () => {
  it('signs the checkout form on the server, with the amount PayHere expects', async () => {
    const { eventId } = await setup();
    const buyer = await signUp(app, 'nimal@example.com', 'Nimal Perera Silva');
    const order = await checkout(buyer.agent, eventId, ['front/A-1', 'front/A-2']);
    expect(order.total).toBe(500_000);
    expect(order.payment).not.toHaveProperty('clientSecret');

    const bad = await buyer.agent
      .post(`/api/v1/orders/${order.id}/hosted-checkout`)
      .send({ phone: 'call me' });
    expect(bad.status).toBe(422);

    const res = await buyer.agent
      .post(`/api/v1/orders/${order.id}/hosted-checkout`)
      .send({ phone: '077 123 4567' });
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const { action, fields } = res.body.form;
    expect(action).toBe('https://sandbox.payhere.lk/pay/checkout');
    expect(fields).toMatchObject({
      merchant_id: MERCHANT.id,
      order_id: order.id,
      amount: '5000.00',
      currency: 'LKR',
      first_name: 'Nimal',
      last_name: 'Perera Silva',
      email: 'nimal@example.com',
      phone: '0771234567',
      country: 'Sri Lanka',
      notify_url: 'https://gatepass.example/api/v1/payments/payhere/notify',
      return_url: `http://localhost:5173/orders/${order.id}?payment=returned`,
      cancel_url: `http://localhost:5173/orders/${order.id}?payment=cancelled`,
    });
    expect(fields.items).toContain(order.reference);
    // PayHere's documented formula, computed independently.
    expect(fields.hash).toBe(
      upperMd5(MERCHANT.id + order.id + '5000.00' + 'LKR' + upperMd5(MERCHANT.secret)),
    );
    expect(JSON.stringify(res.body)).not.toContain(MERCHANT.secret);

    // Only the buyer, and only while unpaid.
    const other = await signUp(app, 'other@example.com');
    expect(
      (
        await other.agent
          .post(`/api/v1/orders/${order.id}/hosted-checkout`)
          .send({ phone: '0771234567' })
      ).status,
    ).toBe(404);
  });

  it('formats amounts with two decimals and no separators', () => {
    expect(payhereAmount(123_450)).toBe('1234.50');
    expect(payhereAmount(100)).toBe('1.00');
    expect(payhereAmount(1_000_000_00)).toBe('1000000.00');
  });

  it('only sells in currencies PayHere takes', async () => {
    const { published } = await setup({ currency: 'EUR' });
    expect(published.status).toBe(422);
    expect(JSON.stringify(published.body)).toContain(
      "Payments in EUR aren't available. Use LKR or USD.",
    );
  });

  it("won't publish paid events until the organizer adds bank details", async () => {
    const { published, owner, org, eventId } = await setup({ bank: false });
    expect(published.status).toBe(422);
    expect(JSON.stringify(published.body)).toContain('Add your bank details');
    await owner.agent.put(org('/payouts/bank-account')).send(BANK);
    expect((await owner.agent.post(org(`/events/${eventId}/publish`))).status).toBe(200);
  });
});

describe('PayHere notifications', () => {
  it('a signed success notification pays the order and issues the tickets', async () => {
    const { eventId, orgId } = await setup();
    const buyer = await signUp(app, 'nimal@example.com', 'Nimal');
    const order = await checkout(buyer.agent, eventId, ['front/A-1']);

    const res = await notify(
      notification({
        orderId: order.id,
        amount: '2500.00',
        status: '2',
        paymentId: '320025071278',
      }),
    );
    expect(res.status).toBe(200);
    expect(res.text).toBe('OK');
    const stored = await OrderModel.findOne({ orgId, _id: order.id }).lean();
    expect(stored).toMatchObject({
      status: 'paid',
      payment: { provider: 'payhere', paymentId: '320025071278' },
    });
    expect(await TicketModel.countDocuments({ orgId, orderId: order.id })).toBe(1);

    // PayHere may deliver it again: nothing changes.
    await notify(
      notification({
        orderId: order.id,
        amount: '2500.00',
        status: '2',
        paymentId: '320025071278',
      }),
    );
    expect(await TicketModel.countDocuments({ orgId, orderId: order.id })).toBe(1);
  });

  it('refuses forged or altered notifications', async () => {
    const { eventId, orgId } = await setup();
    const buyer = await signUp(app, 'nimal@example.com', 'Nimal');
    const order = await checkout(buyer.agent, eventId, ['front/A-1']);

    const forged = notification({ orderId: order.id, amount: '2500.00', status: '2' }).replace(
      /md5sig=[^&]+/,
      'md5sig=' + 'A'.repeat(32),
    );
    expect((await notify(forged)).status).toBe(400);
    // Signed, but by someone else's merchant account.
    expect(
      (
        await notify(
          notification({ orderId: order.id, amount: '2500.00', status: '2', merchantId: '999' }),
        )
      ).status,
    ).toBe(400);
    // Validly signed for a smaller amount than the order: logged, never fulfilled.
    expect(
      (await notify(notification({ orderId: order.id, amount: '25.00', status: '2' }))).status,
    ).toBe(200);
    expect((await OrderModel.findOne({ orgId, _id: order.id }).lean())!.status).toBe(
      'pending_payment',
    );
  });

  it('a declined payment leaves the order open to try again; pending is ignored', async () => {
    const { eventId, orgId } = await setup();
    const buyer = await signUp(app, 'nimal@example.com', 'Nimal');
    const order = await checkout(buyer.agent, eventId, ['front/A-1']);

    await notify(notification({ orderId: order.id, amount: '2500.00', status: '0' }));
    expect(
      (await OrderModel.findOne({ orgId, _id: order.id }).lean())!.payment.lastError,
    ).toBeUndefined();
    await notify(notification({ orderId: order.id, amount: '2500.00', status: '-2' }));
    const stored = (await OrderModel.findOne({ orgId, _id: order.id }).lean())!;
    expect(stored.status).toBe('pending_payment');
    expect(stored.payment.lastError).toBe('Card declined by the bank');
  });

  it('a chargeback marks the order for review and leaves it out of the balance', async () => {
    const { eventId, orgId, owner, org } = await setup();
    const { order } = await paidOrder(eventId);
    await notify(
      notification({ orderId: order.id, amount: '5000.00', status: '-3', paymentId: '77' }),
    );
    expect(
      (await OrderModel.findOne({ orgId, _id: order.id }).lean())!.payment.chargedBackAt,
    ).toBeInstanceOf(Date);
    expect((await owner.agent.get(org('/payouts'))).body.balances).toEqual([]);
  });
});

describe('PayHere status checks', () => {
  it('asks PayHere when the notification is late, at most every 15 seconds per order', async () => {
    const { eventId, orgId } = await setup();
    const buyer = await signUp(app, 'nimal@example.com', 'Nimal');
    const order = await checkout(buyer.agent, eventId, ['front/A-1']);

    expect((await buyer.agent.get(`/api/v1/orders/${order.id}`)).body.order.status).toBe(
      'pending_payment',
    );
    expect((await buyer.agent.get(`/api/v1/orders/${order.id}`)).body.order.status).toBe(
      'pending_payment',
    );
    expect(fake.callsTo('/payment/search')).toHaveLength(1);

    // It was paid; the notification got lost. The next look (after the pause) finds it.
    fake.payments.set(order.id, [{ payment_id: 1, status: 'RECEIVED', amount: 2500 }]);
    await testRedis().del((await testRedis().keys(`*payhere:status:${order.id}`))[0]!);
    expect((await buyer.agent.get(`/api/v1/orders/${order.id}`)).body.order.status).toBe('paid');
    expect(await TicketModel.countDocuments({ orgId, orderId: order.id })).toBe(1);

    // One access token, reused; the Merchant API is called with it.
    expect(fake.callsTo('/oauth/token')).toHaveLength(1);
    const [token] = fake.callsTo('/oauth/token');
    expect(token!.auth).toBe(
      `Basic ${Buffer.from('4OVxhGJEsY04JFnJxS0sBN3wu:4Ju2JlfRZ8Z4Dk1jbKk4Mw8iVkUPF4fGU8SP6Lp3uDT9').toString('base64')}`,
    );
    expect(token!.body).toBe('grant_type=client_credentials');
    expect(fake.callsTo('/payment/search').every((c) => c.auth === 'Bearer token-1')).toBe(true);
  });
});

describe('PayHere refunds', () => {
  it('refunds whole orders, and parts of orders by amount', async () => {
    const { eventId, owner, org } = await setup();
    const { order } = await paidOrder(eventId, ['front/A-1', 'front/A-2', 'front/A-3']);
    const { tickets } = (await owner.agent.get(org(`/orders/${order.id}`))).body;

    const partial = await owner.agent
      .post(org(`/orders/${order.id}/refund`))
      .send({ reason: 'Could not come', ticketIds: [tickets[0].id] });
    expect(partial.status, JSON.stringify(partial.body)).toBe(200);
    const [first] = fake.callsTo('/payment/refund');
    expect(first!.body).toEqual({
      payment_id: `9${n}`,
      description: 'Refund from GatePass',
      amount: '2500.00',
    });

    const rest = await owner.agent
      .post(org(`/orders/${order.id}/refund`))
      .send({ reason: 'Event moved' });
    expect(rest.body.order.status).toBe('refunded');
    const refunds = fake.callsTo('/payment/refund');
    expect(refunds).toHaveLength(2);
    expect(refunds[1]!.body).toMatchObject({ amount: '5000.00' });
  });

  it('says so when PayHere refuses, and nothing is marked refunded', async () => {
    const { eventId, owner, org, orgId } = await setup();
    const { order } = await paidOrder(eventId);
    fake.refundAnswer = { status: -1, msg: 'Error processing refund', data: null };
    const res = await owner.agent.post(org(`/orders/${order.id}/refund`)).send({ reason: 'Ill' });
    expect(res.status).toBe(502);
    expect((await OrderModel.findOne({ orgId, _id: order.id }).lean())!.status).toBe('paid');
  });

  it('a retried partial refund is sent to PayHere once', async () => {
    const { eventId } = await setup();
    const { order } = await paidOrder(eventId);
    await services.provider.refund(order.id, { amount: 1000, key: 'r1-abc' });
    await services.provider.refund(order.id, { amount: 1000, key: 'r1-abc' });
    expect(fake.callsTo('/payment/refund')).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------

describe('organizer balances and payouts', () => {
  it('keeps the platform fee, holds money until after the event, and records payouts', async () => {
    const { eventId, orgId, owner, org } = await setup();
    // A second owner, who is told about payouts too.
    const partner = await signUp(app, 'priya@example.com', 'Priya Partner');
    await owner.agent.post(org('/members')).send({ email: 'priya@example.com', role: 'owner' });
    const { order } = await paidOrder(eventId);
    expect((await OrderModel.findOne({ orgId, _id: order.id }).lean())!.payment.platformFee).toBe(
      25_000,
    );

    let view = (await owner.agent.get(org('/payouts'))).body;
    expect(view).toMatchObject({
      mode: 'ledger',
      provider: 'payhere',
      feeBps: 500,
      payoutDelayDays: 3,
    });
    // Rs 5,000 less 5%: owed, but not payable until 3 days after the event starts.
    expect(view.balances).toEqual([
      { currency: 'LKR', available: 0, pending: 475_000, paidOut: 0 },
    ]);

    const admin = await signUp(app, ADMIN, 'Ada Admin');
    const pay = (body: object) =>
      admin.agent.post(`/api/v1/admin/orgs/${orgId}/payouts`).send(body);
    expect((await pay({ currency: 'LKR', amount: 100_000, reference: 'TT-001' })).status).toBe(422);

    // The event happened four days ago.
    await OrderModel.updateOne(
      { orgId, _id: order.id },
      { $set: { 'event.startsAt': new Date(Date.now() - 4 * DAY) } },
    );
    view = (await owner.agent.get(org('/payouts'))).body;
    expect(view.balances).toEqual([
      { currency: 'LKR', available: 475_000, pending: 0, paidOut: 0 },
    ]);

    expect((await pay({ currency: 'LKR', amount: 475_001, reference: 'TT-001' })).status).toBe(422);
    const made = await pay({ currency: 'LKR', amount: 400_000, reference: 'CBC-TT-20261204-001' });
    expect(made.status, JSON.stringify(made.body)).toBe(201);

    view = (await owner.agent.get(org('/payouts'))).body;
    expect(view.balances).toEqual([
      { currency: 'LKR', available: 75_000, pending: 0, paidOut: 400_000 },
    ]);
    expect(view.payouts).toEqual([
      expect.objectContaining({
        currency: 'LKR',
        amount: 400_000,
        reference: 'CBC-TT-20261204-001',
      }),
    ]);

    // Both owners are told, and the organization's audit log shows it.
    for (const to of ['olivia@example.com', 'priya@example.com']) {
      const mail = services.mailer.sent.filter((m) => m.to === to).at(-1)!;
      expect(mail.subject).toBe('GatePass paid LKR 4,000.00 to Lotus Events');
      expect(mail.text).toContain('account ending 6789');
    }
    const audit = (await partner.agent.get(org('/audit?action=payout.recorded'))).body.entries;
    expect(audit[0]).toMatchObject({
      actor: { name: 'Ada Admin' },
      details: {
        amount: 400_000,
        currency: 'LKR',
        reference: 'CBC-TT-20261204-001',
        last4: '6789',
      },
    });

    // A refund after the payout comes out of what's left.
    const { tickets } = (await owner.agent.get(org(`/orders/${order.id}`))).body;
    await owner.agent
      .post(org(`/orders/${order.id}/refund`))
      .send({ reason: 'Ill', ticketIds: [tickets[0].id] });
    view = (await owner.agent.get(org('/payouts'))).body;
    expect(view.balances[0]).toMatchObject({ available: 75_000 - 237_500 });
  });

  it('admins see every organization owed money, with the full account number', async () => {
    const { eventId, orgId, owner, org } = await setup();
    await paidOrder(eventId);
    const admin = await signUp(app, ADMIN, 'Ada Admin');
    const res = await admin.agent.get('/api/v1/admin/payouts');
    expect(res.status).toBe(200);
    expect(res.body.organizations).toEqual([
      {
        org: { id: orgId, name: 'Lotus Events', slug: expect.any(String) },
        bankAccount: expect.objectContaining({
          accountNumber: '800123456789',
          bankName: 'Commercial Bank',
        }),
        balances: [{ currency: 'LKR', available: 0, pending: 475_000, paidOut: 0 }],
      },
    ]);
    // Organizers see only the last digits.
    const own = await owner.agent.get(org('/payouts'));
    expect(own.body.bankAccount).toMatchObject({
      last4: '6789',
      accountName: 'Lotus Events (Pvt) Ltd',
    });
    expect(JSON.stringify(own.body)).not.toContain('800123456789');
    // Stored encrypted.
    const stored = (await OrganizationModel.findById(orgId).lean())!.bankAccount!;
    expect(stored.accountNumberSealed).not.toContain('800123456789');
  });

  it('is hidden from everyone else, and needs a confirmed admin address', async () => {
    const { owner } = await setup();
    expect((await owner.agent.get('/api/v1/admin/payouts')).status).toBe(404);
    expect((await owner.agent.get('/api/v1/auth/me')).body.platformAdmin).toBe(false);
    const admin = await signUp(app, ADMIN, 'Ada Admin', { verified: false });
    expect((await admin.agent.get('/api/v1/admin/payouts')).status).toBe(404);
    expect((await admin.agent.get('/api/v1/auth/me')).body.platformAdmin).toBe(false);
    await UserModel.updateOne({ email: ADMIN }, { $set: { emailVerifiedAt: new Date() } });
    expect((await admin.agent.get('/api/v1/auth/me')).body.platformAdmin).toBe(true);
  });
});

describe('bank details', () => {
  it('only owners change them; every owner is told, and it is audited', async () => {
    const { owner, org, orgId } = await setup();
    const admin = await signUp(app, 'adam@example.com', 'Adam Admin');
    await owner.agent.post(org('/members')).send({ email: 'adam@example.com', role: 'admin' });
    expect((await admin.agent.put(org('/payouts/bank-account')).send(BANK)).status).toBe(403);
    expect(
      (await owner.agent.put(org('/payouts/bank-account')).send({ ...BANK, accountNumber: '12ab' }))
        .status,
    ).toBe(422);

    const res = await owner.agent
      .put(org('/payouts/bank-account'))
      .send({ ...BANK, bankName: 'Sampath Bank', accountNumber: '1029-3847-5610' });
    expect(res.body.bankAccount).toMatchObject({ bankName: 'Sampath Bank', last4: '5610' });
    const mail = services.mailer.sent.filter((m) => m.to === 'olivia@example.com').at(-1)!;
    expect(mail.subject).toBe('Bank details for Lotus Events were changed');
    expect(mail.text).toContain('from the account ending 6789 to the account ending 5610');
    const entry = await AuditModel.findOne({ orgId, action: 'payout.bank_account_changed' })
      .sort({ _id: -1 })
      .lean();
    expect(entry!.details).toEqual({
      last4: '5610',
      previousLast4: '6789',
      bankName: 'Sampath Bank',
    });
  });

  it('only apply when GatePass collects payments', async () => {
    const simulated = buildServices({});
    const simApp = buildTestApp({ services: simulated });
    expect(simulated.provider).toBeInstanceOf(SimulatedProvider);
    const owner = await signUp(simApp, 'sim@example.com');
    const orgId = (await owner.agent.post('/api/v1/orgs').send({ name: 'Sim Org' })).body.org.id;
    const res = await owner.agent.put(`/api/v1/orgs/${orgId}/payouts/bank-account`).send(BANK);
    expect(res.status).toBe(409);
  });
});

describe('configuration', () => {
  const base = { JWT_ACCESS_SECRET: 'x'.repeat(32), TICKET_SIGNING_SECRET: 't'.repeat(32) };
  const payhere = {
    PAYHERE_MERCHANT_ID: '1211149',
    PAYHERE_MERCHANT_SECRET: 'secret',
    PAYHERE_APP_ID: 'app',
    PAYHERE_APP_SECRET: 'app-secret',
    PAYHERE_ENV: 'sandbox',
    PLATFORM_ADMIN_EMAILS: 'Ada@GatePass.example, ops@gatepass.example',
  };

  it('picks PayHere when its merchant ID is set, and needs all of its settings', () => {
    const config = loadConfig({ ...base, ...payhere });
    expect(config.PAYMENT_PROVIDER).toBe('payhere');
    expect(config.PLATFORM_ADMIN_EMAILS).toEqual(['ada@gatepass.example', 'ops@gatepass.example']);
    expect(config.PAYOUT_DELAY_DAYS).toBe(3);
    expect(() => loadConfig({ ...base, ...payhere, PAYHERE_APP_SECRET: '' })).toThrow(
      /PAYHERE_APP_SECRET/,
    );
    expect(() => loadConfig({ ...base, ...payhere, PLATFORM_ADMIN_EMAILS: '' })).toThrow(
      /PLATFORM_ADMIN_EMAILS/,
    );
    expect(() => loadConfig({ ...base, PAYMENT_PROVIDER: 'payhere' })).toThrow(
      /PAYHERE_MERCHANT_ID/,
    );
  });
});
