import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as connect, type Socket } from 'socket.io-client';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/lib/logger.js';
import { attachRealtime, SocketBroadcaster } from '../src/realtime/socket.js';
import { createAccessTokenSigner } from '../src/modules/auth/tokens.js';
import { buildTestApp, signUp, testConfig } from './helpers.js';
import {
  RecordingBroadcaster,
  TEST_PREFIX,
  buildHolds,
  buildServices,
  requireRedis,
  testRedis,
} from './redis.js';

beforeAll(requireRedis);

const EVENT = '64b7f0c2a1b2c3d4e5f60718';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('HoldStore (Redis scripts)', () => {
  const { store } = buildHolds();
  const TTL = 60_000;

  it('gives a contested seat to exactly one of many simultaneous shoppers', async () => {
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => store.holdSeats(EVENT, `user-${i}`, ['a/A-1'], TTL, 10)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok && r.reason === 'unavailable')).toHaveLength(19);
  });

  it('holds all requested seats or none', async () => {
    await store.holdSeats(EVENT, 'alice', ['a/A-1'], TTL, 10);
    const r = await store.holdSeats(EVENT, 'bob', ['a/A-1', 'a/A-2'], TTL, 10);
    expect(r).toMatchObject({ ok: false, reason: 'unavailable', unavailable: ['a/A-1'] });
    expect((await store.snapshot(EVENT)).held).toEqual(['a/A-1']);
  });

  it('treats re-holding your own seat as a no-op', async () => {
    await store.holdSeats(EVENT, 'alice', ['a/A-1'], TTL, 10);
    const again = await store.holdSeats(EVENT, 'alice', ['a/A-1', 'a/A-2'], TTL, 10);
    expect(again).toMatchObject({ ok: true, held: ['a/A-2'] });
  });

  it('enforces the per-order limit across seats and standing tickets', async () => {
    expect((await store.setGa(EVENT, 'alice', 'pit', 2, 100, TTL, 3)).ok).toBe(true);
    expect(await store.holdSeats(EVENT, 'alice', ['a/A-1', 'a/A-2'], TTL, 3)).toMatchObject({
      ok: false,
      reason: 'limit',
    });
    expect((await store.holdSeats(EVENT, 'alice', ['a/A-1'], TTL, 3)).ok).toBe(true);
  });

  it('never oversells a standing area', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => store.setGa(EVENT, `user-${i}`, 'pit', 1, 5, TTL, 10)),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(5);
    expect((await store.snapshot(EVENT)).gaHeld).toEqual({ pit: 5 });
    const failed = results.find((r) => !r.ok);
    expect(failed).toMatchObject({ reason: 'unavailable', available: 0 });
  });

  it('reports no change when the standing quantity stays the same', async () => {
    const first = await store.setGa(EVENT, 'alice', 'pit', 2, 5, TTL, 10);
    const same = await store.setGa(EVENT, 'alice', 'pit', 2, 5, TTL, 10);
    expect(same).toEqual({
      ok: true,
      expiresAt: first.ok && first.expiresAt,
      held: [],
      released: [],
      ga: {},
    });
  });

  it('lets a shopper change their standing quantity within capacity', async () => {
    await store.setGa(EVENT, 'alice', 'pit', 3, 5, TTL, 10);
    await store.setGa(EVENT, 'bob', 'pit', 2, 5, TTL, 10);
    expect(await store.setGa(EVENT, 'alice', 'pit', 4, 5, TTL, 10)).toMatchObject({
      ok: false,
      available: 3,
    });
    expect((await store.setGa(EVENT, 'alice', 'pit', 1, 5, TTL, 10)).ok).toBe(true);
    expect((await store.snapshot(EVENT)).gaHeld).toEqual({ pit: 3 });
  });

  it('starts one timer per shopper and never extends it', async () => {
    const first = await store.holdSeats(EVENT, 'alice', ['a/A-1'], TTL, 10);
    await sleep(20);
    const second = await store.holdSeats(EVENT, 'alice', ['a/A-2'], TTL, 10);
    expect(first.ok && second.ok && second.expiresAt).toBe(first.ok && first.expiresAt);
  });

  it('releases expired holds on the next operation', async () => {
    await store.holdSeats(EVENT, 'alice', ['a/A-1'], 50, 10);
    await store.setGa(EVENT, 'alice', 'pit', 2, 5, 50, 10);
    await sleep(80);
    const r = await store.holdSeats(EVENT, 'bob', ['a/A-1'], TTL, 10);
    expect(r).toMatchObject({ ok: true, held: ['a/A-1'], released: ['a/A-1'] });
    expect(r.ga).toEqual({ pit: { held: 0, sold: 0 } });
    expect((await store.snapshot(EVENT, 'alice')).mine).toEqual({
      seats: [],
      ga: {},
      expiresAt: null,
    });
  });

  it('sweeps due events and keeps the index accurate', async () => {
    await store.holdSeats(EVENT, 'alice', ['a/A-1'], 50, 10);
    await store.holdSeats(EVENT, 'bob', ['a/A-2'], TTL, 10);
    await sleep(80);
    expect(await store.dueEvents(Date.now())).toEqual([EVENT]);

    const changes = await store.sweep(EVENT);
    expect(changes.released).toEqual(['a/A-1']);
    // Bob still holds a seat, so the event stays indexed for his expiry.
    expect(await store.dueEvents(Date.now())).toEqual([]);
    const score = Number(await testRedis().zscore(store.indexKey, EVENT));
    expect(score).toBeGreaterThan(Date.now());

    await store.releaseAll(EVENT, 'bob');
    await testRedis().zadd(store.indexKey, 0, EVENT);
    await store.sweep(EVENT);
    expect(await testRedis().zscore(store.indexKey, EVENT)).toBeNull();
  });

  it('respects seats sold by checkout', async () => {
    await testRedis().sadd(`${TEST_PREFIX}{ev:${EVENT}}:sold`, 'a/A-1');
    await testRedis().hset(`${TEST_PREFIX}{ev:${EVENT}}:gasold`, 'pit', 4);
    expect(await store.holdSeats(EVENT, 'alice', ['a/A-1'], TTL, 10)).toMatchObject({
      reason: 'unavailable',
    });
    expect(await store.setGa(EVENT, 'alice', 'pit', 2, 5, TTL, 10)).toMatchObject({ available: 1 });
  });
});

// ---------------------------------------------------------------------------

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

async function setUp(app: ReturnType<typeof buildTestApp>) {
  const { agent: owner } = await signUp(app, 'owner@example.com');
  const orgId: string = (await owner.post('/api/v1/orgs').send({ name: 'Jazz Fest' })).body.org.id;
  const venueId: string = (
    await owner.post(`/api/v1/orgs/${orgId}/venues`).send({
      name: 'Lotus Hall',
      address: { line1: '1 Galle Face', city: 'Colombo', country: 'LK' },
      timezone: 'Asia/Colombo',
      seatMap,
    })
  ).body.venue.id;
  const eventId = await publishEvent(owner, orgId, venueId);
  return { owner, orgId, venueId, eventId };
}

async function publishEvent(
  owner: Agent,
  orgId: string,
  venueId: string,
  eventOverrides: Record<string, unknown> = {},
) {
  const created = await owner.post(`/api/v1/orgs/${orgId}/events`).send({
    venueId,
    title: 'Jazz Night',
    category: 'music',
    startsAt: inDays(10),
    endsAt: inDays(10, 3),
    currency: 'USD',
    maxTicketsPerOrder: 4,
    tiers: [
      { id: 'front', name: 'Front', price: 5000, sectionIds: ['front'] },
      { id: 'pit', name: 'Pit', price: 2000, sectionIds: ['pit'] },
    ],
    ...eventOverrides,
  });
  const eventId: string = created.body.event.id;
  const published = await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/publish`);
  expect(published.status, JSON.stringify(published.body)).toBe(200);
  return eventId;
}

describe('hold API', () => {
  const broadcaster = new RecordingBroadcaster();
  const app = buildTestApp({ services: buildServices({ broadcaster }) });
  let eventId: string;
  let orgId: string;
  let venueId: string;
  let owner: Agent;
  let alice: Agent;
  let bob: Agent;
  const url = (path: string) => `/api/v1/events/${eventId}${path}`;

  beforeEach(async () => {
    broadcaster.changes.length = 0;
    ({ eventId, orgId, venueId, owner } = await setUp(app));
    alice = (await signUp(app, 'alice@example.com')).agent;
    bob = (await signUp(app, 'bob@example.com')).agent;
  });

  it('shows live seat state to anyone, without who holds what', async () => {
    await alice.post(url('/hold/seats')).send({ seatIds: ['front/A-1'] });
    broadcaster.changes.length = 0;
    const res = await request(app).get(url('/seats'));
    expect(res.status).toBe(200);
    expect(res.body.seats).toEqual({ held: ['front/A-1'], sold: [], ga: { pit: 3 } });
    // Reading state is not a change: nothing is broadcast.
    expect(broadcaster.changes).toEqual([]);
  });

  it('requires signing in to hold seats', async () => {
    expect(
      (
        await request(app)
          .post(url('/hold/seats'))
          .send({ seatIds: ['front/A-1'] })
      ).status,
    ).toBe(401);
    expect((await request(app).get(url('/hold'))).status).toBe(401);
  });

  it('holds seats, prices them and broadcasts the change', async () => {
    const res = await alice.post(url('/hold/seats')).send({ seatIds: ['front/B-2', 'front/A-1'] });
    expect(res.status).toBe(200);
    expect(res.body.hold).toMatchObject({
      ticketCount: 2,
      subtotal: 10000,
      currency: 'USD',
      maxTicketsPerOrder: 4,
      seats: [
        {
          id: 'front/A-1',
          section: 'Front',
          row: 'A',
          number: 1,
          price: 5000,
          tier: { id: 'front', name: 'Front' },
        },
        { id: 'front/B-2', section: 'Front', row: 'B', number: 2, price: 5000 },
      ],
    });
    const expiresIn = Date.parse(res.body.hold.expiresAt) - Date.now();
    expect(expiresIn).toBeGreaterThan(590_000);
    expect(expiresIn).toBeLessThanOrEqual(600_000);

    expect(broadcaster.changes).toEqual([
      { eventId, change: { held: ['front/B-2', 'front/A-1'], released: [], ga: {} } },
    ]);
  });

  it('tells a shopper which seats were taken', async () => {
    await alice.post(url('/hold/seats')).send({ seatIds: ['front/A-1'] });
    const res = await bob.post(url('/hold/seats')).send({ seatIds: ['front/A-1', 'front/A-2'] });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'SEATS_UNAVAILABLE',
      message: 'That seat was just taken by someone else',
      details: { unavailable: ['front/A-1'] },
    });
    expect((await bob.get(url('/hold'))).body.hold.ticketCount).toBe(0);
  });

  it('enforces the per-order limit', async () => {
    const res = await alice
      .post(url('/hold/seats'))
      .send({ seatIds: ['front/A-1', 'front/A-2', 'front/A-3', 'front/A-4', 'front/A-5'] });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({ code: 'HOLD_LIMIT', details: { max: 4 } });
  });

  it('rejects seats that are not in the event', async () => {
    const res = await alice.post(url('/hold/seats')).send({ seatIds: ['front/Z-9'] });
    expect(res.status).toBe(422);
    expect((await alice.post(url('/hold/seats')).send({ seatIds: ['not a seat'] })).status).toBe(
      422,
    );
  });

  it('holds standing tickets by quantity', async () => {
    const res = await alice.put(url('/hold/standing/pit')).send({ quantity: 2 });
    expect(res.body.hold).toMatchObject({
      ticketCount: 2,
      subtotal: 4000,
      standing: [{ sectionId: 'pit', section: 'Pit', quantity: 2, unitPrice: 2000, price: 4000 }],
    });
    expect(broadcaster.changes.at(-1)?.change.ga).toEqual({ pit: 1 });

    const tooMany = await bob.put(url('/hold/standing/pit')).send({ quantity: 2 });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.error).toMatchObject({
      code: 'SEATS_UNAVAILABLE',
      message: 'Only 1 left in Pit',
    });
    expect((await alice.put(url('/hold/standing/front')).send({ quantity: 1 })).status).toBe(404);
  });

  it('releases some or all seats', async () => {
    await alice.post(url('/hold/seats')).send({ seatIds: ['front/A-1', 'front/A-2'] });
    await alice.put(url('/hold/standing/pit')).send({ quantity: 1 });

    const some = await alice.post(url('/hold/seats/release')).send({ seatIds: ['front/A-1'] });
    expect(some.body.hold.seats.map((s: { id: string }) => s.id)).toEqual(['front/A-2']);

    // Bob can't release Alice's seat.
    await bob.post(url('/hold/seats/release')).send({ seatIds: ['front/A-2'] });
    expect((await request(app).get(url('/seats'))).body.seats.held).toEqual(['front/A-2']);

    const all = await alice.delete(url('/hold'));
    expect(all.body.hold).toMatchObject({ ticketCount: 0, expiresAt: null });
    expect(broadcaster.changes.at(-1)?.change).toEqual({
      held: [],
      released: ['front/A-2'],
      ga: { pit: 3 },
    });
  });

  it('refuses holds when the event is not on sale', async () => {
    await owner.post(`/api/v1/orgs/${orgId}/events/${eventId}/cancel`).send({ reason: 'Storm' });
    const res = await alice.post(url('/hold/seats')).send({ seatIds: ['front/A-1'] });
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'NOT_ON_SALE',
      message: 'This event has been cancelled',
    });
  });

  it('refuses holds before sales open, and hides drafts', async () => {
    const later = await publishEvent(owner, orgId, venueId, {
      title: 'Later',
      salesStartAt: inDays(2),
    });
    const res = await alice
      .post(`/api/v1/events/${later}/hold/seats`)
      .send({ seatIds: ['front/A-1'] });
    expect(res.body.error.message).toBe('Tickets for this event are not on sale yet');

    const draft = await owner.post(`/api/v1/orgs/${orgId}/events`).send({
      venueId,
      title: 'Draft',
      category: 'music',
      startsAt: inDays(10),
      endsAt: inDays(10, 3),
      currency: 'USD',
    });
    expect((await request(app).get(`/api/v1/events/${draft.body.event.id}/seats`)).status).toBe(
      404,
    );
  });
});

describe('real-time updates (Socket.IO)', () => {
  let server: Server;
  let base: string;
  let app: ReturnType<typeof buildTestApp>;
  const sockets: Socket[] = [];

  beforeEach(async () => {
    const broadcaster = new SocketBroadcaster();
    const services = buildServices({ broadcaster });
    const { holds } = services;
    app = buildTestApp({ services });
    server = createServer(app);
    const signer = createAccessTokenSigner(testConfig.JWT_ACCESS_SECRET, 900);
    const io = attachRealtime(server, {
      holds,
      checkIn: services.checkIn,
      verifyAccessToken: (token) => signer.verify(token),
      corsOrigins: ['http://localhost:5173'],
      logger: createLogger({ level: 'silent' }),
    });
    broadcaster.attach(io);
    await new Promise<void>((resolve) => server.listen(0, resolve));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    sockets.splice(0).forEach((s) => s.disconnect());
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  function client(): Socket {
    const socket = connect(base, { transports: ['websocket'], forceNew: true });
    sockets.push(socket);
    return socket;
  }

  const watch = (socket: Socket, eventId: string) =>
    new Promise<{ ok: boolean; state?: unknown; error?: string }>((resolve) =>
      socket.emit('event:watch', eventId, resolve),
    );

  it('sends the current state on watch, then pushes changes to every viewer', async () => {
    const { eventId } = await setUp(app);
    const { agent: alice } = await signUp(app, 'alice@example.com');
    await alice.post(`/api/v1/events/${eventId}/hold/seats`).send({ seatIds: ['front/A-1'] });

    const viewer = client();
    const other = client();
    expect(await watch(viewer, eventId)).toEqual({
      ok: true,
      state: { held: ['front/A-1'], sold: [], ga: { pit: 3 } },
    });
    await watch(other, eventId);

    const received = Promise.all(
      [viewer, other].map((s) => new Promise((resolve) => s.once('seats:changed', resolve))),
    );
    await alice.put(`/api/v1/events/${eventId}/hold/standing/pit`).send({ quantity: 2 });
    expect(await received).toEqual([
      { eventId, held: [], released: [], ga: { pit: 1 } },
      { eventId, held: [], released: [], ga: { pit: 1 } },
    ]);
  });

  it('rejects invalid or unknown events', async () => {
    const socket = client();
    expect(await watch(socket, 'nope')).toEqual({ ok: false, error: 'Invalid event id' });
    expect(await watch(socket, EVENT)).toEqual({ ok: false, error: 'Event not found' });
  });
});
