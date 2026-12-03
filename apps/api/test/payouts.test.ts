import type Stripe from 'stripe';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { OrderModel } from '../src/modules/orders/order.model.js';
import { OrganizationModel } from '../src/modules/orgs/organization.model.js';
import { platformFee } from '../src/modules/payments/payouts.js';
import type { SimulatedProvider } from '../src/modules/payments/simulated.js';
import { StripeProvider } from '../src/modules/payments/stripe.js';
import { buildTestApp, signUp } from './helpers.js';
import { buildServices, requireRedis } from './redis.js';

beforeAll(requireRedis);

type Agent = Awaited<ReturnType<typeof signUp>>['agent'];

function setup(opts: Parameters<typeof buildServices>[0] = {}) {
  const services = buildServices(opts);
  const app = buildTestApp({ services });
  return { services, app };
}

/** An organization with a venue (seats + standing) and a draft event priced as given. */
async function orgWithEvent(app: ReturnType<typeof buildTestApp>, price = 5000) {
  const { agent: owner } = await signUp(app, 'owner@example.com', 'Olive');
  const orgId: string = (await owner.post('/api/v1/orgs').send({ name: 'Payout Events' })).body.org
    .id;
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
  const start = new Date(Date.now() + 10 * 86_400_000);
  const eventId: string = (
    await owner.post(`/api/v1/orgs/${orgId}/events`).send({
      venueId,
      title: 'Payout Night',
      category: 'music',
      startsAt: start.toISOString(),
      endsAt: new Date(start.getTime() + 3 * 3_600_000).toISOString(),
      currency: 'USD',
      tiers: [{ id: 'front', name: 'Front', price, sectionIds: ['front'] }],
    })
  ).body.event.id;
  return { owner, orgId, eventId };
}

async function connectSimulated(owner: Agent, orgId: string, outcome = 'complete') {
  const start = await owner
    .post(`/api/v1/orgs/${orgId}/payouts/onboarding`)
    .send({ country: 'us' });
  expect(start.status).toBe(200);
  const done = await owner
    .post(`/api/v1/orgs/${orgId}/payouts/simulated-onboarding`)
    .send({ outcome });
  expect(done.status).toBe(200);
  return done.body;
}

async function buy(
  app: ReturnType<typeof buildTestApp>,
  eventId: string,
  email = 'buyer@example.com',
) {
  const { agent } = await signUp(app, email, 'Bea');
  expect(
    (await agent.post(`/api/v1/events/${eventId}/hold/seats`).send({ seatIds: ['front/A-1'] }))
      .status,
  ).toBe(200);
  return agent
    .post(`/api/v1/events/${eventId}/checkout`)
    .set('Idempotency-Key', `key-${email.replace(/[^A-Za-z0-9]/g, '-')}`);
}

describe('setting up payouts (simulated)', () => {
  it('creates one account, sends the owner to onboarding, and reports progress', async () => {
    const { app } = setup();
    const { owner, orgId } = await orgWithEvent(app);

    const before = await owner.get(`/api/v1/orgs/${orgId}/payouts`);
    expect(before.status).toBe(200);
    expect(before.body).toMatchObject({ provider: 'simulated', required: false, account: null });

    const first = await owner
      .post(`/api/v1/orgs/${orgId}/payouts/onboarding`)
      .send({ country: 'lk' });
    expect(first.body.url).toBe(`http://localhost:5173/orgs/${orgId}/payouts/simulated-onboarding`);
    const accountId = (await OrganizationModel.findById(orgId).lean())!.payouts!.accountId;
    // Continuing later reuses the same account.
    await owner.post(`/api/v1/orgs/${orgId}/payouts/onboarding`).send({ country: 'us' });
    const org = (await OrganizationModel.findById(orgId).lean())!;
    expect(org.payouts!.accountId).toBe(accountId);
    expect(org.payouts!.country).toBe('LK');

    const pending = (await owner.get(`/api/v1/orgs/${orgId}/payouts`)).body;
    expect(pending.account).toMatchObject({
      country: 'LK',
      transfersActive: false,
      detailsSubmitted: false,
      requirementsDue: ['simulated_onboarding'],
    });

    const done = await connectSimulated(owner, orgId);
    expect(done.account).toMatchObject({ transfersActive: true, payoutsEnabled: true });
  });

  it('lets admins look, but only owners set up or open the dashboard', async () => {
    const { app } = setup();
    const { owner, orgId } = await orgWithEvent(app);
    const { agent: admin } = await signUp(app, 'admin@example.com', 'Ada');
    const { agent: staff } = await signUp(app, 'staff@example.com', 'Sam');
    await owner
      .post(`/api/v1/orgs/${orgId}/members`)
      .send({ email: 'admin@example.com', role: 'admin' });
    await owner
      .post(`/api/v1/orgs/${orgId}/members`)
      .send({ email: 'staff@example.com', role: 'staff' });

    expect((await admin.get(`/api/v1/orgs/${orgId}/payouts`)).status).toBe(200);
    expect((await staff.get(`/api/v1/orgs/${orgId}/payouts`)).status).toBe(403);
    expect(
      (await admin.post(`/api/v1/orgs/${orgId}/payouts/onboarding`).send({ country: 'US' })).status,
    ).toBe(403);
    expect((await admin.post(`/api/v1/orgs/${orgId}/payouts/dashboard`)).status).toBe(403);
  });

  it('validates the country', async () => {
    const { app } = setup();
    const { owner, orgId } = await orgWithEvent(app);
    const res = await owner
      .post(`/api/v1/orgs/${orgId}/payouts/onboarding`)
      .send({ country: 'USA' });
    expect(res.status).toBe(422);
  });
});

describe('when payouts are required (real money)', () => {
  it("won't publish a paid event until payouts are ready, and says why", async () => {
    const { app } = setup({ payoutsRequired: true });
    const { owner, orgId, eventId } = await orgWithEvent(app);

    const draft = (await owner.get(`/api/v1/orgs/${orgId}/events/${eventId}`)).body.event;
    expect(draft.publishIssues).toContain(
      'Set up payouts (Organization → Payouts) so ticket money can reach you.',
    );
    const refused = await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`);
    expect(refused.status).toBe(422);

    // Half-finished onboarding isn't enough.
    await connectSimulated(owner, orgId, 'incomplete');
    expect((await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`)).status).toBe(422);

    await connectSimulated(owner, orgId, 'complete');
    expect((await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`)).status).toBe(200);
  });

  it('publishes free events without payouts', async () => {
    const { app } = setup({ payoutsRequired: true });
    const { owner, orgId, eventId } = await orgWithEvent(app, 0);
    expect((await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`)).status).toBe(200);
  });

  it('stops selling if the account becomes restricted', async () => {
    const { app } = setup({ payoutsRequired: true });
    const { owner, orgId, eventId } = await orgWithEvent(app);
    await connectSimulated(owner, orgId);
    await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`);
    // Stripe asks for more information; the account can't receive money for now.
    await connectSimulated(owner, orgId, 'incomplete');

    const res = await buy(app, eventId);
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('PAYOUTS_NOT_READY');
  });
});

describe('money routing', () => {
  it("sends the organizer's share to their account, keeps the platform fee, and reverses both on refund", async () => {
    const { app, services } = setup({ payoutsRequired: true, feeBps: 250 });
    const { owner, orgId, eventId } = await orgWithEvent(app, 5000);
    await connectSimulated(owner, orgId);
    await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`);
    const accountId = (await OrganizationModel.findById(orgId).lean())!.payouts!.accountId;

    const checkout = await buy(app, eventId);
    expect(checkout.status).toBe(201);
    const stored = await OrderModel.findOne({ orgId, _id: checkout.body.order.id }).lean();
    expect(stored!.payment).toMatchObject({ destination: accountId, platformFee: 125 });

    const provider = services.provider as SimulatedProvider;
    const intent = await provider.inspect(stored!.payment.intentId!);
    expect(intent).toMatchObject({ destination: accountId, applicationFee: '125' });

    await services.orders.handlePaymentEvent(
      (await provider.simulate(stored!.payment.intentId!, 'succeed'))!,
    );
    const earnings = (await owner.get(`/api/v1/orgs/${orgId}/payouts`)).body.earnings;
    expect(earnings).toEqual([
      {
        currency: 'USD',
        orders: 1,
        gross: 5000,
        refunded: 0,
        fees: 125,
        net: 4875,
        withoutPayout: 0,
      },
    ]);

    const refund = await owner
      .post(`/api/v1/orgs/${orgId}/orders/${stored!._id}/refund`)
      .send({ reason: 'Band cancelled' });
    expect(refund.status).toBe(200);
    expect((await provider.inspect(stored!.payment.intentId!)).reverseTransfer).toBe('1');
    const after = (await owner.get(`/api/v1/orgs/${orgId}/payouts`)).body.earnings[0];
    expect(after).toMatchObject({ gross: 5000, refunded: 5000, fees: 0, net: 0 });
  });

  it('with simulated payments and no account, still sells (the platform holds the money)', async () => {
    const { app, services } = setup();
    const { owner, orgId, eventId } = await orgWithEvent(app, 3000);
    await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`);
    const checkout = await buy(app, eventId);
    expect(checkout.status).toBe(201);
    const stored = await OrderModel.findOne({ orgId, _id: checkout.body.order.id }).lean();
    expect(stored!.payment.destination).toBeUndefined();

    const provider = services.provider as SimulatedProvider;
    await services.orders.handlePaymentEvent(
      (await provider.simulate(stored!.payment.intentId!, 'succeed'))!,
    );
    const [usd] = (await owner.get(`/api/v1/orgs/${orgId}/payouts`)).body.earnings;
    expect(usd).toMatchObject({ gross: 3000, fees: 0, net: 3000, withoutPayout: 3000 });

    // A refund of such an order has no transfer to reverse.
    await owner.post(`/api/v1/orgs/${orgId}/orders/${stored!._id}/refund`).send({ reason: 'x' });
    expect((await provider.inspect(stored!.payment.intentId!)).reverseTransfer).toBe('0');
  });

  it('rounds the fee down', () => {
    expect(platformFee(999, 250)).toBe(24);
    expect(platformFee(5000, 0)).toBe(0);
  });
});

/** A stand-in for the Stripe client: records calls, returns plausible objects. */
function fakeStripe() {
  const account = {
    id: 'acct_123',
    details_submitted: true,
    payouts_enabled: true,
    capabilities: { transfers: 'active' },
    requirements: { currently_due: [], past_due: [], disabled_reason: null },
  };
  const client = {
    paymentIntents: {
      create: vi.fn(async (_params: object, _options?: object) => ({
        id: 'pi_1',
        client_secret: 'pi_1_secret',
      })),
    },
    refunds: { create: vi.fn(async () => ({ id: 're_1' })) },
    accounts: {
      create: vi.fn(async () => ({ id: 'acct_123' })),
      retrieve: vi.fn(async () => account),
      createLoginLink: vi.fn(async () => ({ url: 'https://connect.stripe.com/express/login' })),
    },
    accountLinks: { create: vi.fn(async () => ({ url: 'https://connect.stripe.com/setup/e/x' })) },
    balance: {
      retrieve: vi.fn(async () => ({
        available: [{ amount: 4875, currency: 'usd' }],
        pending: [{ amount: 1200, currency: 'usd' }],
      })),
    },
    payouts: {
      list: vi.fn(async () => ({
        data: [
          {
            id: 'po_1',
            amount: 4875,
            currency: 'usd',
            status: 'paid',
            arrival_date: 1_800_000_000,
          },
        ],
      })),
    },
    webhooks: {
      constructEvent: vi.fn((_body: Buffer, signature: string) => {
        if (signature !== 'good') throw new Error('bad signature');
        return { type: 'account.updated', account: 'acct_123', data: { object: account } };
      }),
    },
  };
  return { client, account };
}

function stripeProvider() {
  const fake = fakeStripe();
  const provider = new StripeProvider('sk_test_x', 'pk_test_x', 'whsec_x', {
    connectWebhookSecret: 'whsec_connect',
    client: fake.client as unknown as Stripe,
  });
  return { ...fake, provider };
}

describe('the Stripe adapter', () => {
  it('makes destination charges, with the fee only when there is one', async () => {
    const { client, provider } = stripeProvider();
    const base = {
      amount: 5000,
      currency: 'USD',
      orderId: 'o1',
      description: 'x',
      idempotencyKey: 'k',
    };
    await provider.createIntent({
      ...base,
      transfer: { destination: 'acct_123', applicationFee: 125 },
    });
    expect(client.paymentIntents.create.mock.calls[0]![0]).toMatchObject({
      amount: 5000,
      currency: 'usd',
      transfer_data: { destination: 'acct_123' },
      application_fee_amount: 125,
    });
    await provider.createIntent({
      ...base,
      transfer: { destination: 'acct_123', applicationFee: 0 },
    });
    expect(client.paymentIntents.create.mock.calls[1]![0]).not.toHaveProperty(
      'application_fee_amount',
    );
    await provider.createIntent(base);
    expect(client.paymentIntents.create.mock.calls[2]![0]).not.toHaveProperty('transfer_data');
  });

  it("refunds pull the organizer's share back and return the fee", async () => {
    const { client, provider } = stripeProvider();
    await provider.refund('pi_1', { reverseTransfer: true });
    expect(client.refunds.create).toHaveBeenLastCalledWith(
      { payment_intent: 'pi_1', reverse_transfer: true, refund_application_fee: true },
      { idempotencyKey: 'refund-pi_1' },
    );
    await provider.refund('pi_2');
    expect(client.refunds.create).toHaveBeenLastCalledWith(
      { payment_intent: 'pi_2' },
      { idempotencyKey: 'refund-pi_2' },
    );
  });

  it('creates Express accounts and reads their status', async () => {
    const { client, provider, account } = stripeProvider();
    await provider.payouts.createAccount({
      orgId: 'org1',
      orgName: 'Payout Events',
      country: 'US',
      email: 'owner@example.com',
      idempotencyKey: 'payout-account-org1-stripe',
    });
    expect(client.accounts.create).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'express',
        country: 'US',
        capabilities: { card_payments: { requested: true }, transfers: { requested: true } },
        metadata: { orgId: 'org1' },
      }),
      { idempotencyKey: 'payout-account-org1-stripe' },
    );

    account.capabilities.transfers = 'inactive';
    account.requirements = {
      currently_due: ['external_account'],
      past_due: ['individual.dob.day', 'external_account'],
      disabled_reason: 'requirements.past_due',
    } as never;
    expect(await provider.payouts.getAccount('acct_123')).toEqual({
      transfersActive: false,
      payoutsEnabled: true,
      detailsSubmitted: true,
      requirementsDue: ['individual.dob.day', 'external_account'],
      disabledReason: 'requirements.past_due',
    });
  });

  it('reads balances and payouts from the connected account', async () => {
    const { client, provider } = stripeProvider();
    expect(await provider.payouts.balance('acct_123')).toEqual({
      available: [{ amount: 4875, currency: 'USD' }],
      pending: [{ amount: 1200, currency: 'USD' }],
    });
    expect(client.balance.retrieve).toHaveBeenCalledWith({}, { stripeAccount: 'acct_123' });
    const [payout] = await provider.payouts.recentPayouts('acct_123');
    expect(payout).toMatchObject({ id: 'po_1', currency: 'USD', status: 'paid' });
    expect(payout!.arrivalDate).toEqual(new Date(1_800_000_000_000));
  });
});

describe('with Stripe', () => {
  it('refuses countries Stripe cannot pay out to, and onboards supported ones', async () => {
    const { provider, client } = stripeProvider();
    const { app } = setup({ provider, payoutsRequired: true });
    const { owner, orgId } = await orgWithEvent(app);

    const lk = await owner.post(`/api/v1/orgs/${orgId}/payouts/onboarding`).send({ country: 'LK' });
    expect(lk.status).toBe(422);
    expect(lk.body.error.details.fieldErrors.country).toBeDefined();

    const us = await owner.post(`/api/v1/orgs/${orgId}/payouts/onboarding`).send({ country: 'US' });
    expect(us.body.url).toBe('https://connect.stripe.com/setup/e/x');
    expect(client.accountLinks.create).toHaveBeenCalledWith({
      account: 'acct_123',
      type: 'account_onboarding',
      return_url: `http://localhost:5173/orgs/${orgId}/payouts?onboarding=return`,
      refresh_url: `http://localhost:5173/orgs/${orgId}/payouts?onboarding=refresh`,
    });

    const overview = (await owner.get(`/api/v1/orgs/${orgId}/payouts`)).body;
    expect(overview.account).toMatchObject({ transfersActive: true, country: 'US' });
    expect(overview.balance.available).toEqual([{ amount: 4875, currency: 'USD' }]);
    expect(overview.recentPayouts).toHaveLength(1);

    const dash = await owner.post(`/api/v1/orgs/${orgId}/payouts/dashboard`);
    expect(dash.body.url).toBe('https://connect.stripe.com/express/login');
  });

  it("an account webhook refreshes the organization's status", async () => {
    const { provider, account } = stripeProvider();
    const { app } = setup({ provider, payoutsRequired: true });
    const { owner, orgId } = await orgWithEvent(app);
    account.capabilities.transfers = 'pending';
    await owner.post(`/api/v1/orgs/${orgId}/payouts/onboarding`).send({ country: 'US' });

    account.capabilities.transfers = 'active';
    const hook = (signature: string) =>
      request(app)
        .post('/api/v1/payments/connect-webhook')
        .set('Content-Type', 'application/json')
        .set('Stripe-Signature', signature)
        .send(JSON.stringify({ id: 'evt_1' }));
    expect((await hook('forged')).status).toBe(400);
    expect((await hook('good')).status).toBe(200);
    expect((await OrganizationModel.findById(orgId).lean())!.payouts!.transfersActive).toBe(true);
  });

  it('simulated onboarding is not available', async () => {
    const { provider } = stripeProvider();
    const { app } = setup({ provider, payoutsRequired: true });
    const { owner, orgId } = await orgWithEvent(app);
    await owner.post(`/api/v1/orgs/${orgId}/payouts/onboarding`).send({ country: 'US' });
    const res = await owner
      .post(`/api/v1/orgs/${orgId}/payouts/simulated-onboarding`)
      .send({ outcome: 'complete' });
    expect(res.status).toBe(404);
  });
});
