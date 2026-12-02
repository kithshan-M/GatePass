import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, signUp } from './helpers.js';

const app = buildTestApp();
type Agent = Awaited<ReturnType<typeof signUp>>['agent'];

const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number, hours = 0) =>
  new Date(Date.now() + days * DAY + hours * 3600_000).toISOString();

const seatMap = {
  width: 1000,
  height: 700,
  stage: { x: 350, y: 20, width: 300, height: 60 },
  sections: [
    { kind: 'seated', id: 'front', name: 'Front', x: 100, y: 150, rows: 2, seatsPerRow: 5 },
    { kind: 'ga', id: 'pit', name: 'Pit', x: 600, y: 150, width: 200, height: 100, capacity: 50 },
  ],
};
const tiers = [
  { id: 'vip', name: 'VIP', price: 500000, sectionIds: ['front'] },
  { id: 'standing', name: 'Standing', price: 150000, sectionIds: ['pit'] },
];

let owner: Agent;
let staff: Agent;
let outsider: Agent;
let orgId: string;
let venueId: string;
const base = () => `/api/v1/orgs/${orgId}/events`;

beforeEach(async () => {
  owner = (await signUp(app, 'owner@example.com')).agent;
  staff = (await signUp(app, 'staff@example.com')).agent;
  outsider = (await signUp(app, 'outsider@example.com')).agent;
  orgId = (await owner.post('/api/v1/orgs').send({ name: 'Jazz Fest' })).body.org.id;
  await owner
    .post(`/api/v1/orgs/${orgId}/members`)
    .send({ email: 'staff@example.com', role: 'staff' });
  venueId = (
    await owner.post(`/api/v1/orgs/${orgId}/venues`).send({
      name: 'Lotus Hall',
      address: { line1: '1 Galle Face', city: 'Colombo', country: 'LK' },
      timezone: 'Asia/Colombo',
      seatMap,
    })
  ).body.venue.id;
});

async function createEvent(body: Record<string, unknown> = {}) {
  const res = await owner.post(base()).send({
    venueId,
    title: 'Colombo Jazz Night',
    category: 'music',
    startsAt: inDays(10),
    endsAt: inDays(10, 4),
    currency: 'lkr',
    tiers,
    ...body,
  });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.event as { id: string; [k: string]: unknown };
}

async function publishedEvent(body: Record<string, unknown> = {}) {
  const event = await createEvent(body);
  const res = await owner.post(`${base()}/${event.id}/publish`);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return res.body.event as { id: string; [k: string]: unknown };
}

describe('creating events', () => {
  it('creates a draft with a copy of the venue seat map', async () => {
    const event = await createEvent();
    expect(event).toMatchObject({
      status: 'draft',
      phase: 'draft',
      currency: 'LKR',
      venue: { name: 'Lotus Hall', city: 'Colombo', timezone: 'Asia/Colombo' },
      capacity: { seated: 10, standing: 50, total: 60 },
      priceRange: { min: 150000, max: 500000 },
      publishIssues: [],
    });
    expect((event.seatMap as { sections: unknown[] }).sections).toHaveLength(2);
    expect(event.tiers).toEqual([
      expect.objectContaining({ id: 'vip', capacity: 10 }),
      expect.objectContaining({ id: 'standing', capacity: 50 }),
    ]);
  });

  it('validates dates, currency, tiers and the venue', async () => {
    const res = await owner.post(base()).send({
      venueId: '0123456789abcdef01234567',
      title: 'Bad',
      category: 'music',
      startsAt: inDays(10),
      endsAt: inDays(9),
      currency: 'XX',
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details.fieldErrors).toHaveProperty('currency');

    const wrongVenue = await owner.post(base()).send({
      venueId: '0123456789abcdef01234567',
      title: 'Bad',
      category: 'music',
      startsAt: inDays(10),
      endsAt: inDays(9),
      currency: 'LKR',
    });
    expect(wrongVenue.body.error.details.issues).toEqual([
      { path: 'venueId', message: 'no such venue in this organization' },
    ]);

    const badTiers = await owner.post(base()).send({
      venueId,
      title: 'Bad',
      category: 'music',
      startsAt: inDays(10),
      endsAt: inDays(9),
      currency: 'LKR',
      tiers: [{ id: 'a', name: 'A', price: 100, sectionIds: ['front', 'ghost'] }],
    });
    expect(badTiers.body.error.details.issues.map((i: { path: string }) => i.path)).toEqual([
      'endsAt',
      'tiers.0.sectionIds',
    ]);
  });

  it('lists what still blocks publishing', async () => {
    const event = await createEvent({ tiers: [tiers[0]] });
    expect(event.publishIssues).toEqual(['Put every section in a tier. Not priced yet: Pit.']);
  });
});

describe('publishing and lifecycle', () => {
  it('publishes a complete draft and puts it on sale', async () => {
    const event = await publishedEvent();
    expect(event).toMatchObject({ status: 'published', phase: 'on_sale' });
    expect(event.publishedAt).toBeTruthy();
  });

  it('keeps an event off sale until its sales start', async () => {
    const event = await publishedEvent({ salesStartAt: inDays(3) });
    expect(event.phase).toBe('published');
  });

  it('refuses to publish an incomplete draft and says why', async () => {
    const event = await createEvent({ tiers: [] });
    const res = await owner.post(`${base()}/${event.id}/publish`);
    expect(res.status).toBe(422);
    expect(res.body.error.message).toBe('This event is not ready to publish');
    expect(res.body.error.details.issues).toEqual([
      { path: '', message: 'Add at least one ticket tier.' },
    ]);
  });

  it('refuses to publish twice', async () => {
    const event = await publishedEvent();
    expect((await owner.post(`${base()}/${event.id}/publish`)).status).toBe(409);
  });

  it('locks tiers and currency after publishing but allows other edits', async () => {
    const event = await publishedEvent();
    const url = `${base()}/${event.id}`;
    const locked = await owner.patch(url).send({ tiers: [], currency: 'USD' });
    expect(locked.status).toBe(409);
    expect(locked.body.error.details).toEqual({ fields: ['tiers', 'currency'] });

    const ok = await owner
      .patch(url)
      .send({ title: 'Colombo Jazz Night 2027', description: 'Live!' });
    expect(ok.status).toBe(200);
    expect(ok.body.event.title).toBe('Colombo Jazz Night 2027');

    const past = await owner.patch(url).send({ startsAt: inDays(-1), endsAt: inDays(-1, 2) });
    expect(past.status).toBe(422);
  });

  it('validates merged dates on partial updates', async () => {
    const event = await createEvent();
    const res = await owner.patch(`${base()}/${event.id}`).send({ endsAt: inDays(5) });
    expect(res.status).toBe(422);
    expect(res.body.error.details.issues).toEqual([
      { path: 'endsAt', message: 'must be after the start time' },
    ]);
  });

  it('cancels published events with a reason, after which they are read-only', async () => {
    const event = await publishedEvent();
    const url = `${base()}/${event.id}`;
    expect((await owner.post(`${url}/cancel`).send({})).status).toBe(422);

    const res = await owner.post(`${url}/cancel`).send({ reason: 'Artist illness' });
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({
      status: 'cancelled',
      phase: 'cancelled',
      cancelReason: 'Artist illness',
    });
    expect((await owner.patch(url).send({ title: 'x' })).status).toBe(409);
    expect((await owner.post(`${url}/cancel`).send({ reason: 'again' })).status).toBe(409);
  });

  it('deletes drafts only', async () => {
    const draft = await createEvent();
    const event = await publishedEvent();
    expect((await owner.post(`${base()}/${draft.id}/cancel`).send({ reason: 'x' })).status).toBe(
      409,
    );
    expect((await owner.delete(`${base()}/${event.id}`)).status).toBe(409);
    expect((await owner.delete(`${base()}/${draft.id}`)).status).toBe(204);
    expect((await owner.get(`${base()}/${draft.id}`)).status).toBe(404);
  });
});

describe('seat map snapshots', () => {
  it('re-copies the venue seat map into drafts and drops tiers for removed sections', async () => {
    const event = await createEvent();
    const venueUrl = `/api/v1/orgs/${orgId}/venues/${venueId}`;
    await owner.put(`${venueUrl}/seat-map`).send({
      expectedVersion: 1,
      seatMap: { ...seatMap, sections: [seatMap.sections[0]] },
    });

    const before = await owner.get(`${base()}/${event.id}`);
    expect(before.body.event.venueSeatMapChanged).toBe(true);
    expect(before.body.event.capacity.total).toBe(60);

    const res = await owner.post(`${base()}/${event.id}/sync-seat-map`);
    expect(res.status).toBe(200);
    expect(res.body.removedSectionIds).toEqual(['pit']);
    expect(res.body.event.capacity.total).toBe(10);
    expect(res.body.event.tiers[1].sectionIds).toEqual([]);
    expect(res.body.event.publishIssues).toEqual(['The "Standing" tier has no sections.']);
  });

  it('freezes the seat map of published events', async () => {
    const event = await publishedEvent();
    expect((await owner.post(`${base()}/${event.id}/sync-seat-map`)).status).toBe(409);
  });

  it('stops venues with events from being deleted', async () => {
    await createEvent();
    const res = await owner.delete(`/api/v1/orgs/${orgId}/venues/${venueId}`);
    expect(res.status).toBe(409);
  });
});

describe('permissions and tenancy', () => {
  it('lets staff view but not manage events', async () => {
    const event = await createEvent();
    expect((await staff.get(base())).body.events).toHaveLength(1);
    expect((await staff.get(`${base()}/${event.id}`)).status).toBe(200);
    expect((await staff.patch(`${base()}/${event.id}`).send({ title: 'x' })).status).toBe(403);
    expect((await staff.post(`${base()}/${event.id}/publish`)).status).toBe(403);
    expect((await staff.delete(`${base()}/${event.id}`)).status).toBe(403);
  });

  it('hides events from other organizations', async () => {
    const event = await createEvent();
    const otherOrg = (await outsider.post('/api/v1/orgs').send({ name: 'Other' })).body.org.id;
    const other = `/api/v1/orgs/${otherOrg}/events/${event.id}`;
    expect((await outsider.get(other)).status).toBe(404);
    expect((await outsider.patch(other).send({ title: 'x' })).status).toBe(404);
    expect((await outsider.post(`${other}/publish`)).status).toBe(404);
    // ...and venues from other orgs can't be used.
    const res = await outsider.post(`/api/v1/orgs/${otherOrg}/events`).send({
      venueId,
      title: 'Stolen venue',
      category: 'music',
      startsAt: inDays(10),
      endsAt: inDays(10, 2),
      currency: 'LKR',
    });
    expect(res.status).toBe(422);
  });

  it('filters the org list by status', async () => {
    await createEvent({ title: 'Draft one' });
    await publishedEvent({ title: 'Live one' });
    const res = await owner.get(`${base()}?status=published`);
    expect(res.body.events.map((e: { title: string }) => e.title)).toEqual(['Live one']);
    expect(res.body.events[0]).not.toHaveProperty('seatMap');
  });
});

describe('public catalog', () => {
  it('lists only upcoming published events, without signing in', async () => {
    await createEvent({ title: 'Secret draft' });
    await publishedEvent({ title: 'Jazz Night', startsAt: inDays(20), endsAt: inDays(20, 3) });
    await publishedEvent({ title: 'Blues Evening', startsAt: inDays(5), endsAt: inDays(5, 3) });
    const cancelled = await publishedEvent({ title: 'Cancelled gig' });
    await owner.post(`${base()}/${cancelled.id}/cancel`).send({ reason: 'Rain' });

    const res = await request(app).get('/api/v1/events');
    expect(res.status).toBe(200);
    expect(res.body.events.map((e: { title: string }) => e.title)).toEqual([
      'Blues Evening',
      'Jazz Night',
    ]);
    expect(res.body).toMatchObject({ total: 2, page: 1, totalPages: 1 });
    expect(res.body.events[0]).toMatchObject({
      organizer: { name: 'Jazz Fest', slug: 'jazz-fest' },
      venue: { city: 'Colombo' },
      phase: 'on_sale',
    });
    expect(res.body.events[0]).not.toHaveProperty('seatMap');
  });

  it('finds events by the beginning of a word, literally', async () => {
    await publishedEvent({ title: 'Colombo Jazz Night' });
    await publishedEvent({ title: 'Café Théâtre (Late show)' });

    const titles = async (q: string) =>
      (await request(app).get(`/api/v1/events?q=${encodeURIComponent(q)}`)).body.events.map(
        (e: { title: string }) => e.title,
      );
    expect(await titles('jaz')).toEqual(['Colombo Jazz Night']); // word start
    expect(await titles('JAZZ')).toEqual(['Colombo Jazz Night']); // whole word (text index)
    expect(await titles('azz')).toEqual([]); // middle of a word: no
    expect(await titles('caf')).toEqual(['Café Théâtre (Late show)']);
    expect(await titles('(late')).toEqual(['Café Théâtre (Late show)']); // punctuation is literal
    expect(await titles('.*')).toEqual([]); // not a pattern
    expect(await titles('lotus')).toHaveLength(2); // venue names count too
  });

  it('searches, filters and paginates', async () => {
    await publishedEvent({ title: 'Jazz Night', category: 'music' });
    await publishedEvent({
      title: 'Stand-up Comedy Hour',
      category: 'comedy',
      description: 'Laughs all night',
    });
    await publishedEvent({
      title: 'Jazz Brunch',
      category: 'music',
      startsAt: inDays(15),
      endsAt: inDays(15, 2),
    });

    const titles = async (query: string) =>
      (await request(app).get(`/api/v1/events?${query}`)).body.events.map(
        (e: { title: string }) => e.title,
      );

    expect(await titles('q=jazz')).toEqual(['Jazz Night', 'Jazz Brunch']);
    expect(await titles('category=comedy')).toEqual(['Stand-up Comedy Hour']);
    expect(await titles('city=COLOMBO')).toHaveLength(3);
    expect(await titles('city=Kandy')).toEqual([]);
    expect(await titles(`from=${encodeURIComponent(inDays(12))}`)).toEqual(['Jazz Brunch']);

    const page2 = await request(app).get('/api/v1/events?limit=2&page=2');
    expect(page2.body).toMatchObject({ total: 3, totalPages: 2, page: 2 });
    expect(page2.body.events).toHaveLength(1);
  });

  it('serves public event pages but never drafts', async () => {
    const draft = await createEvent();
    const event = await publishedEvent({ description: 'An evening of jazz' });

    expect((await request(app).get(`/api/v1/events/${draft.id}`)).status).toBe(404);
    const res = await request(app).get(`/api/v1/events/${event.id}`);
    expect(res.status).toBe(200);
    expect(res.body.event).toMatchObject({
      title: 'Colombo Jazz Night',
      description: 'An evening of jazz',
      organizer: { name: 'Jazz Fest' },
      tiers: [
        expect.objectContaining({ name: 'VIP', price: 500000, capacity: 10 }),
        expect.objectContaining({ name: 'Standing', price: 150000, capacity: 50 }),
      ],
    });
    expect(res.body.event.seatMap.sections).toHaveLength(2);
    for (const internal of ['publishIssues', 'venueSeatMapVersion', 'createdBy', 'orgId']) {
      expect(res.body.event).not.toHaveProperty(internal);
    }
  });

  it('validates catalog queries', async () => {
    expect((await request(app).get('/api/v1/events?limit=500')).status).toBe(422);
    expect((await request(app).get('/api/v1/events?category=opera')).status).toBe(422);
  });
});

describe('single-line text', () => {
  it('rejects line breaks and control characters in names and titles', async () => {
    const res = await owner.post(base()).send({
      venueId,
      title: 'Jazz Night\r\nBcc: everyone@example.com',
      category: 'music',
      startsAt: inDays(10),
      endsAt: inDays(10, 4),
      currency: 'LKR',
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details.issues).toContainEqual({
      path: 'title',
      message: 'must be a single line of text',
    });
    const reg = await request(app)
      .post('/api/v1/auth/register')
      .send({ email: 'ctl@example.com', name: 'Eve\u0000', password: 'correct-horse-battery' });
    expect(reg.status).toBe(422);
  });
});
