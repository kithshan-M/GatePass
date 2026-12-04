import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { EventModel } from '../src/modules/events/event.model.js';
import type { SimulatedProvider } from '../src/modules/payments/simulated.js';
import { TicketModel } from '../src/modules/tickets/ticket.model.js';
import { qrFingerprint } from '../src/modules/tickets/ticketToken.js';
import { TransferModel } from '../src/modules/transfers/transfer.model.js';
import { ScanModel } from '../src/modules/checkin/scan.model.js';
import { buildTestApp, signUp } from './helpers.js';
import { buildServices, requireRedis } from './redis.js';

beforeAll(requireRedis);

type Agent = Awaited<ReturnType<typeof signUp>>['agent'];
const DAY = 86_400_000;

/** A published event, a buyer holding two paid tickets, and the organizer. */
async function setup() {
  const services = buildServices();
  const app = buildTestApp({ services });
  const { agent: owner } = await signUp(app, 'owner@example.com', 'Olive');
  const orgId: string = (await owner.post('/api/v1/orgs').send({ name: 'Door Co' })).body.org.id;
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
  const eventId: string = (
    await owner.post(`/api/v1/orgs/${orgId}/events`).send({
      venueId,
      title: 'Door Night',
      category: 'music',
      startsAt: start.toISOString(),
      endsAt: new Date(start.getTime() + 3 * 3_600_000).toISOString(),
      currency: 'USD',
      tiers: [{ id: 'front', name: 'Front', price: 5000, sectionIds: ['front'] }],
    })
  ).body.event.id;
  await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`);

  const { agent: buyer } = await signUp(app, 'bea@example.com', 'Bea');
  await buyer
    .post(`/api/v1/events/${eventId}/hold/seats`)
    .send({ seatIds: ['front/A-1', 'front/A-2'] });
  const order = (
    await buyer.post(`/api/v1/events/${eventId}/checkout`).set('Idempotency-Key', 'door-key-0001')
  ).body.order;
  const stored = await (
    await import('../src/modules/orders/order.model.js')
  ).OrderModel.findOne({
    orgId,
    _id: order.id,
  }).lean();
  const provider = services.provider as SimulatedProvider;
  await services.orders.handlePaymentEvent(
    (await provider.simulate(stored!.payment.intentId!, 'succeed'))!,
  );
  const tickets = (await buyer.get('/api/v1/tickets')).body.tickets as {
    id: string;
    qr: string;
    code: string;
  }[];
  return { services, app, owner, buyer, orgId, eventId, tickets };
}

const mailsTo = (services: ReturnType<typeof buildServices>, to: string) =>
  services.mailer.sent.filter((m) => m.to === to);
function claimToken(services: ReturnType<typeof buildServices>, to: string) {
  // The newest email with a claim link (sign-up emails may have arrived since).
  const match = mailsTo(services, to)
    .map((m) => m.text.match(/claim-ticket#token=([A-Za-z0-9_-]+)/))
    .filter(Boolean)
    .at(-1);
  if (!match) throw new Error(`no transfer email to ${to}`);
  return match[1]!;
}
const scan = (owner: Agent, orgId: string, eventId: string, body: object) =>
  owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/check-in/scan`).send(body);

describe('ticket transfers', () => {
  it('move the ticket to the recipient with a new code; the old one stops working', async () => {
    const { services, app, owner, buyer, orgId, eventId, tickets } = await setup();
    const [ticket] = tickets;

    const sent = await buyer
      .post(`/api/v1/tickets/${ticket!.id}/transfer`)
      .send({ email: 'Cal@Example.com' });
    expect(sent.status).toBe(201);
    expect(sent.body.transfer.toEmail).toBe('cal@example.com');
    expect((await buyer.get(`/api/v1/tickets/${ticket!.id}/transfer`)).body.transfer).toBeTruthy();
    const mail = mailsTo(services, 'cal@example.com').at(-1)!;
    expect(mail.subject).toBe('Bea sent you a ticket to Door Night');

    // Anyone with the link can see what's on offer; only the recipient can take it.
    const token = claimToken(services, 'cal@example.com');
    const preview = (await request(app).post('/api/v1/transfers/preview').send({ token })).body;
    expect(preview.transfer).toMatchObject({ fromName: 'Bea', toEmail: 'c***@example.com' });

    const { agent: stranger } = await signUp(app, 'dan@example.com', 'Dan');
    const wrong = await stranger.post('/api/v1/transfers/claim').send({ token });
    expect(wrong.status).toBe(403);
    expect(wrong.body.error.code).toBe('WRONG_ACCOUNT');

    const { agent: cal } = await signUp(app, 'cal@example.com', 'Cal');
    const claimed = await cal.post('/api/v1/transfers/claim').send({ token });
    expect(claimed.status).toBe(200);

    // It's Cal's now, under Cal's name, with a new QR code and manual code.
    const calTickets = (await cal.get('/api/v1/tickets')).body.tickets;
    expect(calTickets).toHaveLength(1);
    const moved = calTickets[0];
    expect(moved).toMatchObject({ id: ticket!.id, holderName: 'Cal' });
    expect(moved.qr).not.toBe(ticket!.qr);
    expect(moved.code).not.toBe(ticket!.code);
    expect((await buyer.get('/api/v1/tickets')).body.tickets).toHaveLength(1);
    expect(mailsTo(services, 'bea@example.com').at(-1)!.subject).toBe(
      'Cal claimed your ticket to Door Night',
    );

    // Bea's old QR and code no longer get in; Cal's do.
    const old = await scan(owner, orgId, eventId, { qr: ticket!.qr });
    expect(old.body).toMatchObject({ result: 'void' });
    expect(old.body.message).toMatch(/transferred/);
    expect((await scan(owner, orgId, eventId, { code: ticket!.code })).body.result).toBe(
      'not_found',
    );
    expect((await scan(owner, orgId, eventId, { qr: moved.qr })).body.result).toBe('admitted');

    // The link worked once.
    expect((await cal.post('/api/v1/transfers/claim').send({ token })).status).toBe(400);
  });

  it('can be cancelled before it is claimed', async () => {
    const { services, app, buyer, tickets } = await setup();
    await buyer
      .post(`/api/v1/tickets/${tickets[0]!.id}/transfer`)
      .send({ email: 'cal@example.com' });
    const token = claimToken(services, 'cal@example.com');
    // Only one transfer at a time.
    const second = await buyer
      .post(`/api/v1/tickets/${tickets[0]!.id}/transfer`)
      .send({ email: 'dan@example.com' });
    expect(second.status).toBe(409);

    expect((await buyer.delete(`/api/v1/tickets/${tickets[0]!.id}/transfer`)).status).toBe(204);
    const { agent: cal } = await signUp(app, 'cal@example.com', 'Cal');
    expect((await cal.post('/api/v1/transfers/claim').send({ token })).body.error.code).toBe(
      'INVALID_LINK',
    );
  });

  it("refuses used tickets, your own address, other people's tickets, and started events", async () => {
    const { app, owner, buyer, orgId, eventId, tickets } = await setup();
    const send = (agent: Agent, id: string, email: string) =>
      agent.post(`/api/v1/tickets/${id}/transfer`).send({ email });

    expect((await send(buyer, tickets[0]!.id, 'bea@example.com')).status).toBe(422);
    const { agent: other } = await signUp(app, 'eve@example.com', 'Eve');
    expect((await send(other, tickets[0]!.id, 'x@example.com')).status).toBe(404);

    await scan(owner, orgId, eventId, { qr: tickets[0]!.qr });
    const used = await send(buyer, tickets[0]!.id, 'cal@example.com');
    expect(used.body.error.code).toBe('TRANSFER_NOT_ALLOWED');

    await TicketModel.updateMany(
      { orgId },
      { $set: { 'event.startsAt': new Date(Date.now() - 1000) } },
    );
    const late = await send(buyer, tickets[1]!.id, 'cal@example.com');
    expect(late.body.error.message).toMatch(/before the event starts/);
    expect(await TransferModel.countDocuments({ orgId })).toBe(0);
  });
});

describe('offline check-in', () => {
  it('downloads a door list with fingerprints, never codes that can be forged', async () => {
    const { owner, orgId, eventId, tickets } = await setup();
    const res = await owner.get(`/api/v1/orgs/${orgId}/events/${eventId}/check-in/door-list`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.body.event).toMatchObject({ id: eventId, title: 'Door Night' });
    const entry = res.body.tickets.find((t: { id: string }) => t.id === tickets[0]!.id);
    expect(entry).toMatchObject({ code: tickets[0]!.code, holderName: 'Bea', checkedInAt: null });
    expect(entry.fingerprint).toBe(qrFingerprint(tickets[0]!.qr));
    expect(JSON.stringify(res.body)).not.toContain(tickets[0]!.qr);
  });

  it('applies offline scans once, at the time they happened, and flags conflicts', async () => {
    const { owner, orgId, eventId, tickets } = await setup();
    const [a, b] = tickets;
    const sync = (scans: object[]) =>
      owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/check-in/sync`).send({ scans });
    const at = new Date(Date.now() - 20 * 60_000);
    const scanA = {
      clientId: randomUUID(),
      ticketId: a!.id,
      scannedAt: at.toISOString(),
      admitted: true,
      fingerprint: qrFingerprint(a!.qr),
    };

    const first = await sync([scanA]);
    expect(first.status).toBe(200);
    expect(first.body.results[0]).toMatchObject({ result: 'admitted', conflict: false });
    expect(first.body.stats).toEqual({ total: 2, checkedIn: 1 });
    const stored = await TicketModel.findOne({ orgId, _id: a!.id }).lean();
    expect(stored!.checkedInAt).toEqual(at);

    // The same batch again (a retry) changes nothing and reports the same.
    const again = await sync([scanA]);
    expect(again.body.results[0]).toMatchObject({ result: 'admitted', conflict: false });
    expect(again.body.stats.checkedIn).toBe(1);

    // Another device let the same ticket in while offline: a conflict to look into.
    const dup = await sync([{ ...scanA, clientId: randomUUID() }]);
    expect(dup.body.results[0]).toMatchObject({ result: 'already_checked_in', conflict: true });
    expect(dup.body.results[0].message).toMatch(/may have been copied/);

    // A refused scan (device said no) isn't a conflict.
    const refused = await sync([{ ...scanA, clientId: randomUUID(), admitted: false }]);
    expect(refused.body.results[0]).toMatchObject({ conflict: false });

    // Typed codes have no fingerprint.
    const typed = await sync([
      {
        clientId: randomUUID(),
        ticketId: b!.id,
        scannedAt: new Date().toISOString(),
        admitted: true,
      },
    ]);
    expect(typed.body.results[0].result).toBe('admitted');
  });

  it('a retried sync whose record was lost still counts as the admission, not a conflict', async () => {
    const { owner, orgId, eventId, tickets } = await setup();
    const scanA = {
      clientId: randomUUID(),
      ticketId: tickets[0]!.id,
      scannedAt: new Date().toISOString(),
      admitted: true,
    };
    const sync = () =>
      owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/check-in/sync`).send({ scans: [scanA] });
    await sync();
    // As if the server crashed after admitting the ticket but before saving the scan.
    await ScanModel.deleteMany({ orgId, clientId: scanA.clientId });
    const retried = await sync();
    expect(retried.body.results[0]).toMatchObject({ result: 'admitted', conflict: false });
  });

  it('refuses a code from before a transfer, even when the device accepted it', async () => {
    const { services, app, owner, buyer, orgId, eventId, tickets } = await setup();
    const oldFingerprint = qrFingerprint(tickets[0]!.qr);
    await buyer
      .post(`/api/v1/tickets/${tickets[0]!.id}/transfer`)
      .send({ email: 'cal@example.com' });
    const { agent: cal } = await signUp(app, 'cal@example.com', 'Cal');
    await cal
      .post('/api/v1/transfers/claim')
      .send({ token: claimToken(services, 'cal@example.com') });

    const res = await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/check-in/sync`).send({
      scans: [
        {
          clientId: randomUUID(),
          ticketId: tickets[0]!.id,
          scannedAt: new Date().toISOString(),
          admitted: true,
          fingerprint: oldFingerprint,
        },
      ],
    });
    expect(res.body.results[0]).toMatchObject({ result: 'void', conflict: true });
    expect(
      (await TicketModel.findOne({ orgId, _id: tickets[0]!.id }).lean())!.checkedInAt,
    ).toBeNull();
  });

  it('is for staff of the organization, and validates scans', async () => {
    const { app, owner, orgId, eventId } = await setup();
    const { agent: outsider } = await signUp(app, 'out@example.com', 'Out');
    const url = `/api/v1/orgs/${orgId}/events/${eventId}/check-in`;
    // Organizations you don't belong to are hidden, not just forbidden.
    expect((await outsider.get(`${url}/door-list`)).status).toBe(404);
    const bad = await owner
      .post(`${url}/sync`)
      .send({ scans: [{ clientId: 'x', ticketId: 'nope' }] });
    expect(bad.status).toBe(422);
    await EventModel.updateOne({ _id: eventId }, { $set: { status: 'cancelled' } }).setOptions({
      crossTenant: true,
    });
    expect((await owner.get(`${url}/door-list`)).status).toBe(409);
  });
});
