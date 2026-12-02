import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Types } from 'mongoose';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/lib/logger.js';
import { createAccessTokenSigner } from '../src/modules/auth/tokens.js';
import { normalizeCode } from '../src/modules/checkin/checkin.service.js';
import { ScanModel } from '../src/modules/checkin/scan.model.js';
import { TicketModel } from '../src/modules/tickets/ticket.model.js';
import { SocketBroadcaster, attachRealtime } from '../src/realtime/socket.js';
import { PASSWORD, buildTestApp, parseSetCookie, signUp, testConfig } from './helpers.js';
import { RecordingBroadcaster, buildServices, requireRedis } from './redis.js';

beforeAll(requireRedis);

describe('normalizeCode', () => {
  it('accepts the ways people type codes', () => {
    for (const typed of [
      'T-7KQ2M9XD3P',
      't-7kq2m9xd3p',
      '7KQ2M9XD3P',
      ' t 7kq2 m9xd 3p ',
      'T7KQ2-M9XD3P',
    ]) {
      expect(normalizeCode(typed)).toBe('T-7KQ2M9XD3P');
    }
  });

  it('rejects anything that cannot be a code', () => {
    for (const junk of ['', 'T-', 'T-7KQ2M9XD3', 'T-7KQ2M9XD3PX', 'T-0KQ2M9XD3P', 'hello world!']) {
      expect(normalizeCode(junk)).toBeNull();
    }
  });
});

// ---------------------------------------------------------------------------

const DAY = 24 * 60 * 60 * 1000;
const inDays = (d: number, h = 0) => new Date(Date.now() + d * DAY + h * 3600_000).toISOString();
type Agent = Awaited<ReturnType<typeof signUp>>['agent'];
type Services = ReturnType<typeof buildServices>;

let n = 0;

async function setUp(services: Services) {
  const app = buildTestApp({ services });
  const owner = (await signUp(app, 'owner@example.com', 'Olivia Owner')).agent;
  const staff = (await signUp(app, 'staff@example.com', 'Sam Staff')).agent;
  const alice = (await signUp(app, 'alice@example.com', 'Alice')).agent;
  const outsider = (await signUp(app, 'outsider@example.com')).agent;
  const orgId: string = (await owner.post('/api/v1/orgs').send({ name: 'Jazz Fest' })).body.org.id;
  await owner
    .post(`/api/v1/orgs/${orgId}/members`)
    .send({ email: 'staff@example.com', role: 'staff' });
  const venueId: string = (
    await owner.post(`/api/v1/orgs/${orgId}/venues`).send({
      name: 'Lotus Hall',
      address: { line1: '1 Galle Face', city: 'Colombo', country: 'LK' },
      timezone: 'Asia/Colombo',
      seatMap: {
        width: 1000,
        height: 700,
        sections: [
          { kind: 'seated', id: 'front', name: 'Front', x: 100, y: 150, rows: 2, seatsPerRow: 5 },
        ],
      },
    })
  ).body.venue.id;

  async function publishEvent(title: string) {
    const id: string = (
      await owner.post(`/api/v1/orgs/${orgId}/events`).send({
        venueId,
        title,
        category: 'music',
        startsAt: inDays(10),
        endsAt: inDays(10, 3),
        currency: 'USD',
        tiers: [{ id: 'front', name: 'Front', price: 5000, sectionIds: ['front'] }],
      })
    ).body.event.id;
    await owner.post(`/api/v1/orgs/${orgId}/events/${id}/publish`);
    return id;
  }

  /** Alice buys seats and gets their tickets' QR contents and codes. */
  async function buy(eventId: string, seatIds: string[]) {
    const ev = `/api/v1/events/${eventId}`;
    await alice.post(`${ev}/hold/seats`).send({ seatIds });
    const order = (
      await alice.post(`${ev}/checkout`).set('Idempotency-Key', `ci-${++n}-${Date.now()}`)
    ).body.order;
    await alice.post(`/api/v1/orders/${order.id}/simulate`).send({ outcome: 'succeed' });
    return (await alice.get(`/api/v1/tickets?orderId=${order.id}`)).body.tickets as {
      id: string;
      qr: string;
      code: string;
    }[];
  }

  return { app, owner, staff, alice, outsider, orgId, venueId, publishEvent, buy };
}

describe('scanning at the door', () => {
  let services: Services;
  let ctx: Awaited<ReturnType<typeof setUp>>;
  let eventId: string;
  let tickets: { id: string; qr: string; code: string }[];
  const scan = (agent: Agent, body: object, event = eventId) =>
    agent.post(`/api/v1/orgs/${ctx.orgId}/events/${event}/check-in/scan`).send(body);

  beforeEach(async () => {
    services = buildServices();
    ctx = await setUp(services);
    eventId = await ctx.publishEvent('Jazz Night');
    tickets = await ctx.buy(eventId, ['front/A-1', 'front/A-2']);
  });

  it('admits a valid QR code once, then reports who already let it in', async () => {
    const first = await scan(ctx.staff, { qr: tickets[0]!.qr });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({
      result: 'admitted',
      message: 'Admit · Front · Row A, Seat 1',
      ticket: {
        code: tickets[0]!.code,
        holderName: 'Alice',
        tierName: 'Front',
        checkedInBy: 'Sam Staff',
      },
      stats: { total: 2, checkedIn: 1 },
    });

    const again = await scan(ctx.owner, { qr: tickets[0]!.qr });
    expect(again.body).toMatchObject({
      result: 'already_checked_in',
      message: 'Already checked in',
      ticket: { checkedInBy: 'Sam Staff', checkedInAt: first.body.ticket.checkedInAt },
      stats: { total: 2, checkedIn: 1 },
    });
  });

  it('admits a ticket only once even when scanned at several doors at the same moment', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => scan(ctx.staff, { qr: tickets[1]!.qr })),
    );
    const outcomes = results.map((r) => r.body.result);
    expect(outcomes.filter((r) => r === 'admitted')).toHaveLength(1);
    expect(outcomes.filter((r) => r === 'already_checked_in')).toHaveLength(9);
  });

  it('accepts typed codes in any reasonable format', async () => {
    const typed = tickets[0]!.code.toLowerCase().replace('-', ' ');
    expect((await scan(ctx.staff, { code: typed })).body.result).toBe('admitted');
    expect((await scan(ctx.staff, { code: 'T-2222222222' })).body).toMatchObject({
      result: 'not_found',
      ticket: null,
    });
  });

  it('rejects forged and foreign QR codes without admitting anything', async () => {
    const forged = tickets[0]!.qr.replace(/\.[^.]+$/, '.AAAAAAAAAAAAAAAAAAAAAA');
    for (const qr of [forged, 'https://example.com', 'GP1.not-an-id.sig']) {
      expect((await scan(ctx.staff, { qr })).body).toMatchObject({
        result: 'invalid',
        message: 'Not a GatePass ticket',
        stats: { checkedIn: 0 },
      });
    }
    expect(await ScanModel.countDocuments({ orgId: ctx.orgId, result: 'invalid' })).toBe(3);
  });

  it("says when a ticket belongs to another of the organization's events", async () => {
    const other = await ctx.publishEvent('Blues Evening');
    const [bluesTicket] = await ctx.buy(other, ['front/B-1']);
    expect((await scan(ctx.staff, { qr: bluesTicket!.qr })).body).toMatchObject({
      result: 'wrong_event',
      message: 'This ticket is for Blues Evening',
    });
    // Still unused for its own event.
    expect((await scan(ctx.staff, { qr: bluesTicket!.qr }, other)).body.result).toBe('admitted');
  });

  it("treats another organization's ticket as not found", async () => {
    const foreign = await TicketModel.create({
      orgId: new Types.ObjectId(),
      eventId: new Types.ObjectId(),
      orderId: new Types.ObjectId(),
      userId: new Types.ObjectId(),
      lineKey: 'seat:x/A-1',
      code: 'T-ZZZZZZZZZZ',
      kind: 'seat',
      seatId: 'x/A-1',
      sectionId: 'x',
      section: 'X',
      row: 'A',
      number: 1,
      tierName: null,
      price: 0,
      currency: 'USD',
      holderName: 'Elsewhere',
      orderReference: 'GP-XXXXXXXX',
      event: {
        title: 'Secret Show',
        startsAt: new Date(),
        endsAt: new Date(),
        venue: 'X',
        timezone: 'UTC',
      },
    });
    const byQr = await scan(ctx.staff, { qr: services.tokens.sign(foreign._id.toString()) });
    const byCode = await scan(ctx.staff, { code: 'T-ZZZZZZZZZZ' });
    for (const res of [byQr, byCode]) {
      expect(res.body).toMatchObject({ result: 'not_found', ticket: null });
      expect(JSON.stringify(res.body)).not.toContain('Secret Show');
    }
  });

  it('refuses void tickets and cancelled events', async () => {
    await TicketModel.updateOne(
      { orgId: ctx.orgId, _id: tickets[0]!.id },
      { $set: { status: 'void' } },
    );
    expect((await scan(ctx.staff, { qr: tickets[0]!.qr })).body).toMatchObject({
      result: 'void',
      stats: { total: 1, checkedIn: 0 },
    });

    await ctx.owner
      .post(`/api/v1/orgs/${ctx.orgId}/events/${eventId}/cancel`)
      .send({ reason: 'Storm' });
    const res = await scan(ctx.staff, { qr: tickets[1]!.qr });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('EVENT_CANCELLED');
  });

  it('lets any member scan, only admins undo, and nobody else in', async () => {
    expect((await scan(ctx.outsider, { qr: tickets[0]!.qr })).status).toBe(404);
    expect((await scan(ctx.alice, { qr: tickets[0]!.qr })).status).toBe(404);
    expect((await scan(ctx.staff, { qr: tickets[0]!.qr })).body.result).toBe('admitted');

    const undoUrl = `/api/v1/orgs/${ctx.orgId}/events/${eventId}/check-in/${tickets[0]!.id}/undo`;
    expect((await ctx.staff.post(undoUrl)).status).toBe(403);
    const undone = await ctx.owner.post(undoUrl);
    expect(undone.body).toEqual({ stats: { total: 2, checkedIn: 0 } });
    expect((await ctx.owner.post(undoUrl)).status).toBe(404);
    // Usable again.
    expect((await scan(ctx.staff, { qr: tickets[0]!.qr })).body.result).toBe('admitted');
  });

  it('validates the request', async () => {
    expect((await scan(ctx.staff, {})).status).toBe(422);
    expect((await scan(ctx.staff, { qr: tickets[0]!.qr, code: tickets[0]!.code })).status).toBe(
      422,
    );
  });

  it('shows counts and recent scans, newest first, and broadcasts admissions', async () => {
    await scan(ctx.staff, { qr: tickets[0]!.qr });
    await scan(ctx.staff, { qr: tickets[0]!.qr });
    await scan(ctx.staff, { code: 'nonsense' });

    const res = await ctx.staff.get(`/api/v1/orgs/${ctx.orgId}/events/${eventId}/check-in`);
    expect(res.body.stats).toEqual({ total: 2, checkedIn: 1 });
    expect(res.body.recent.map((s: { result: string }) => s.result)).toEqual([
      'not_found',
      'already_checked_in',
      'admitted',
    ]);
    expect(res.body.recent[2]).toMatchObject({
      by: 'Sam Staff',
      ticket: { code: tickets[0]!.code, label: 'Front · Row A, Seat 1' },
    });

    const broadcasts = (services.broadcaster as RecordingBroadcaster).checkIns;
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0]).toMatchObject({
      eventId,
      update: { stats: { total: 2, checkedIn: 1 }, scan: { result: 'admitted', by: 'Sam Staff' } },
    });
  });
});

describe('live check-in updates (Socket.IO)', () => {
  let server: Server;
  let base: string;
  let ctx: Awaited<ReturnType<typeof setUp>>;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    const broadcaster = new SocketBroadcaster();
    const services = buildServices({ broadcaster });
    ctx = await setUp(services);
    server = createServer(ctx.app);
    const signer = createAccessTokenSigner(testConfig.JWT_ACCESS_SECRET, 900);
    broadcaster.attach(
      attachRealtime(server, {
        holds: services.holds,
        checkIn: services.checkIn,
        verifyAccessToken: (token) => signer.verify(token),
        corsOrigins: ['http://localhost:5173'],
        logger: createLogger({ level: 'silent' }),
      }),
    );
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    sockets.splice(0).forEach((s) => s.disconnect());
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  async function accessCookie(email: string) {
    const res = await request(ctx.app)
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD });
    return `gp_access=${parseSetCookie(res.headers['set-cookie']).gp_access!.value}`;
  }

  function client(cookie?: string) {
    const socket = connect(base, {
      transports: ['websocket'],
      forceNew: true,
      ...(cookie ? { extraHeaders: { cookie } } : {}),
    });
    sockets.push(socket);
    return socket;
  }

  const watch = (socket: Socket, orgId: string, eventId: string) =>
    new Promise<{ ok: boolean; error?: string; stats?: unknown }>((resolve) =>
      socket.emit('checkin:watch', { orgId, eventId }, resolve),
    );

  it('pushes admissions to signed-in staff and keeps everyone else out', async () => {
    const eventId = await ctx.publishEvent('Jazz Night');
    const [ticket] = await ctx.buy(eventId, ['front/A-1']);

    expect(await watch(client(), ctx.orgId, eventId)).toEqual({
      ok: false,
      error: 'Sign in to see check-in updates',
    });
    expect(
      await watch(client(await accessCookie('outsider@example.com')), ctx.orgId, eventId),
    ).toEqual({
      ok: false,
      error: 'Event not found',
    });

    const door2 = client(await accessCookie('staff@example.com'));
    expect(await watch(door2, ctx.orgId, eventId)).toMatchObject({
      ok: true,
      stats: { total: 1, checkedIn: 0 },
      recent: [],
    });

    const pushed = new Promise<{ stats: unknown; scan: { result: string } }>((resolve) =>
      door2.once('checkin:changed', resolve),
    );
    await ctx.staff
      .post(`/api/v1/orgs/${ctx.orgId}/events/${eventId}/check-in/scan`)
      .send({ qr: ticket!.qr });
    expect(await pushed).toMatchObject({
      eventId,
      stats: { total: 1, checkedIn: 1 },
      scan: { result: 'admitted', ticket: { code: ticket!.code } },
    });
  });
});
