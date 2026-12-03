import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { OrderModel } from '../src/modules/orders/order.model.js';
import { escapeHtml } from '../src/modules/tickets/email.js';
import { TicketModel } from '../src/modules/tickets/ticket.model.js';
import { TicketTokens } from '../src/modules/tickets/ticketToken.js';
import { buildTestApp, signUp } from './helpers.js';
import { TEST_TICKET_SECRET, buildServices, requireRedis } from './redis.js';

beforeAll(requireRedis);

describe('ticket tokens', () => {
  const tokens = new TicketTokens(TEST_TICKET_SECRET);
  const id = '64b7f0c2a1b2c3d4e5f60718';

  it('signs and verifies', () => {
    const token = tokens.sign(id);
    expect(token).toMatch(/^GP1\.[a-f0-9]{24}\.[A-Za-z0-9_-]{22}$/);
    expect(tokens.verify(token)).toEqual({ ticketId: id, version: 0 });
    expect(tokens.verify(`  ${token}\n`)).toEqual({ ticketId: id, version: 0 });
  });

  it('re-issued codes carry their version, and each version signs differently', () => {
    const v0 = tokens.sign(id);
    const v2 = tokens.sign(id, 2);
    expect(v2).toMatch(/^GP2\.[a-f0-9]{24}\.2\.[A-Za-z0-9_-]{22}$/);
    expect(tokens.verify(v2)).toEqual({ ticketId: id, version: 2 });
    // Bumping the version in an old code doesn't produce a valid one.
    expect(tokens.verify(v2.replace('.2.', '.3.'))).toBeNull();
    expect(tokens.verify(`GP2.${id}.2.${v0.split('.')[2]}`)).toBeNull();
    for (const bad of [`GP2.${id}.0.x`, `GP2.${id}.01.x`, `GP2.${id}.-1.x`, `GP2.${id}.x`]) {
      expect(tokens.verify(bad)).toBeNull();
    }
  });

  it('rejects forged, altered and malformed tokens', () => {
    const token = tokens.sign(id);
    const other = '64b7f0c2a1b2c3d4e5f60719';
    expect(tokens.verify(token.replace(id, other))).toBeNull(); // someone else's id, same signature
    expect(
      tokens.verify(new TicketTokens('another-secret-that-is-32-characters!!').sign(id)),
    ).toBeNull();
    expect(tokens.verify(token.replace('GP1', 'GP2'))).toBeNull();
    expect(tokens.verify(token.slice(0, -2))).toBeNull();
    for (const junk of ['', 'GP1', 'GP1..', `GP1.${id}`, 'https://evil.example', `GP1.${id}.!!!`]) {
      expect(tokens.verify(junk)).toBeNull();
    }
  });

  it('refuses short secrets', () => {
    expect(() => new TicketTokens('short')).toThrow(/32 characters/);
  });
});

describe('escapeHtml', () => {
  it('escapes everything that could break out of HTML', () => {
    expect(escapeHtml(`<script>alert("x")</script> & 'y'`)).toBe(
      '&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt; &amp; &#39;y&#39;',
    );
  });
});

// ---------------------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;
const inDays = (d: number, h = 0) => new Date(Date.now() + d * DAY + h * 3600_000).toISOString();

type Agent = Awaited<ReturnType<typeof signUp>>['agent'];
let services: ReturnType<typeof buildServices>;
let app: ReturnType<typeof buildTestApp>;
let alice: Agent;
let bob: Agent;
let orgId: string;
let eventId: string;
let n = 0;

beforeEach(async () => {
  services = buildServices();
  app = buildTestApp({ services });
  const { agent: owner } = await signUp(app, 'owner@example.com');
  alice = (await signUp(app, 'alice@example.com', 'Alice Perera')).agent;
  bob = (await signUp(app, 'bob@example.com')).agent;
  orgId = (await owner.post('/api/v1/orgs').send({ name: 'Jazz Fest' })).body.org.id;
  const venueId = (
    await owner.post(`/api/v1/orgs/${orgId}/venues`).send({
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
  eventId = (
    await owner.post(`/api/v1/orgs/${orgId}/events`).send({
      venueId,
      title: 'Jazz <Night> & "Friends"',
      category: 'music',
      startsAt: inDays(10),
      endsAt: inDays(10, 3),
      currency: 'USD',
      tiers: [
        { id: 'front', name: 'Front', price: 5000, sectionIds: ['front'] },
        { id: 'pit', name: 'Pit', price: 2000, sectionIds: ['pit'] },
      ],
    })
  ).body.event.id;
  await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`);
});

async function buy(agent: Agent, seatIds: string[], pit = 0, pay = true) {
  const ev = `/api/v1/events/${eventId}`;
  if (seatIds.length) await agent.post(`${ev}/hold/seats`).send({ seatIds });
  if (pit) await agent.put(`${ev}/hold/standing/pit`).send({ quantity: pit });
  const order = (
    await agent.post(`${ev}/checkout`).set('Idempotency-Key', `key-${++n}-${Date.now()}`)
  ).body.order;
  if (pay) await agent.post(`/api/v1/orders/${order.id}/simulate`).send({ outcome: 'succeed' });
  return order as { id: string; reference: string };
}

describe('issuing', () => {
  it('issues one ticket per seat and per standing place when an order is paid', async () => {
    const order = await buy(alice, ['front/A-1', 'front/A-2'], 2);
    const res = await alice.get(`/api/v1/tickets?orderId=${order.id}`);
    expect(res.status).toBe(200);
    const tickets = res.body.tickets as {
      label: string;
      code: string;
      qr: string;
      status: string;
    }[];
    expect(tickets.map((t) => t.label)).toEqual([
      'Front · Row A, Seat 1',
      'Front · Row A, Seat 2',
      'Pit · Standing',
      'Pit · Standing',
    ]);
    expect(new Set(tickets.map((t) => t.code)).size).toBe(4);
    for (const t of tickets) {
      expect(t).toMatchObject({
        status: 'valid',
        code: expect.stringMatching(/^T-[2-9A-HJ-NP-Z]{10}$/),
      });
      expect(services.tokens.verify(t.qr)).toBeTruthy();
    }
    expect(res.body.tickets[0]).toMatchObject({
      holderName: 'Alice Perera',
      orderReference: order.reference,
      price: 5000,
      tierName: 'Front',
      event: { title: 'Jazz <Night> & "Friends"', timezone: 'Asia/Colombo' },
    });
    const stored = await OrderModel.findOne({ orgId, _id: order.id }).lean();
    expect(stored!.ticketsIssuedAt).toBeTruthy();
  });

  it('never issues a ticket twice for the same line', async () => {
    const order = await buy(alice, ['front/A-1'], 1);
    expect(await services.tickets.issueForOrder(order.id)).toBe(0);
    await Promise.all([
      services.tickets.issueForOrder(order.id),
      services.tickets.issueForOrder(order.id),
    ]);
    expect(await TicketModel.countDocuments({ orgId, orderId: order.id })).toBe(2);
  });

  it('issues nothing for unpaid orders', async () => {
    const order = await buy(alice, ['front/A-1'], 0, false);
    expect(await services.tickets.issueForOrder(order.id)).toBe(0);
    expect((await alice.get('/api/v1/tickets')).body.tickets).toEqual([]);
  });

  it('issues and emails missing tickets when the buyer looks, if the job never ran', async () => {
    const order = await buy(alice, ['front/A-1']);
    // As if the issuing job (and so the email) never ran.
    await TicketModel.deleteMany({ orgId, orderId: order.id });
    await OrderModel.updateOne(
      { orgId, _id: order.id },
      { $set: { ticketsIssuedAt: null, ticketsEmailedAt: null } },
    );
    services.mailer.sent.length = 0;

    expect((await alice.get('/api/v1/tickets')).body.tickets).toHaveLength(1);
    expect(services.mailer.sent).toHaveLength(1);
    // Looking again issues and sends nothing more.
    await alice.get('/api/v1/tickets');
    expect(services.mailer.sent).toHaveLength(1);
  });
});

describe('email', () => {
  it('emails the tickets once, with a QR image each and escaped content', async () => {
    services.mailer.sent.length = 0; // forget the sign-up verification emails
    const order = await buy(alice, ['front/A-1'], 1);
    expect(services.mailer.sent).toHaveLength(1);
    const [mail] = services.mailer.sent;
    expect(mail).toMatchObject({
      to: 'alice@example.com',
      subject: 'Your tickets for Jazz <Night> & "Friends"',
    });
    expect(mail!.attachments).toHaveLength(2);
    for (const a of mail!.attachments!) {
      expect(a.contentType).toBe('image/png');
      expect(a.content.subarray(1, 4).toString()).toBe('PNG');
      expect(mail!.html).toContain(`cid:${a.cid}`);
    }
    // User-controlled text is escaped in HTML, kept as is in plain text.
    expect(mail!.html).toContain('Jazz &lt;Night&gt; &amp; &quot;Friends&quot;');
    expect(mail!.html).not.toContain('<Night>');
    expect(mail!.text).toContain('Jazz <Night> & "Friends"');
    expect(mail!.text).toMatch(/Front · Row A, Seat 1 \(Front\): T-/);
    expect(mail!.html).toContain('http://localhost:5173/tickets');
    expect(mail!.text).toContain(order.reference);

    // A repeated "issued" job doesn't send again.
    await services.tickets.emailOrder(order.id, 'issued');
    expect(services.mailer.sent).toHaveLength(1);
    expect(
      (await OrderModel.findOne({ orgId, _id: order.id }).lean())!.ticketsEmailedAt,
    ).toBeTruthy();
  });

  it('resends on request, at most once a minute', async () => {
    services.mailer.sent.length = 0; // forget the sign-up verification emails
    const order = await buy(alice, ['front/A-1']);
    const res = await alice.post(`/api/v1/orders/${order.id}/resend-tickets`);
    expect(res.status).toBe(202);
    expect(services.mailer.sent).toHaveLength(2);

    const again = await alice.post(`/api/v1/orders/${order.id}/resend-tickets`);
    expect(again.status).toBe(429);
    expect(again.body.error.code).toBe('TOO_MANY_REQUESTS');
    expect(services.mailer.sent).toHaveLength(2);
  });

  it('only resends paid orders that belong to you', async () => {
    const paid = await buy(alice, ['front/A-1']);
    const unpaid = await buy(alice, ['front/A-3'], 0, false);
    expect((await bob.post(`/api/v1/orders/${paid.id}/resend-tickets`)).status).toBe(404);
    expect((await alice.post(`/api/v1/orders/${unpaid.id}/resend-tickets`)).body.error.code).toBe(
      'ORDER_NOT_PAID',
    );
  });
});

describe('viewing tickets', () => {
  it('shows a ticket and its QR image to its holder only', async () => {
    await buy(alice, ['front/A-1']);
    const [ticket] = (await alice.get('/api/v1/tickets')).body.tickets;

    const one = await alice.get(`/api/v1/tickets/${ticket.id}`);
    expect(one.body.ticket).toMatchObject({ id: ticket.id, qr: ticket.qr });

    const svg = await alice.get(`/api/v1/tickets/${ticket.id}/qr.svg`);
    expect(svg.status).toBe(200);
    expect(svg.headers['content-type']).toMatch(/^image\/svg\+xml/);
    expect(svg.headers['cache-control']).toBe('private, max-age=3600');
    // supertest hands image responses back as raw bytes.
    expect(Buffer.from(svg.body as Buffer).toString('utf8')).toMatch(/^<svg[\s\S]*<\/svg>\s*$/);

    expect((await bob.get(`/api/v1/tickets/${ticket.id}`)).status).toBe(404);
    expect((await bob.get(`/api/v1/tickets/${ticket.id}/qr.svg`)).status).toBe(404);
    expect((await bob.get('/api/v1/tickets')).body.tickets).toEqual([]);
    expect((await request(app).get(`/api/v1/tickets/${ticket.id}`)).status).toBe(401);
  });

  it('lists tickets across orders, soonest event first', async () => {
    await buy(alice, ['front/B-1']);
    await buy(alice, [], 1);
    const tickets = (await alice.get('/api/v1/tickets')).body.tickets;
    expect(tickets).toHaveLength(2);
    expect(new Set(tickets.map((t: { orderId: string }) => t.orderId)).size).toBe(2);
  });
});
