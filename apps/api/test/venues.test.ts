import { beforeEach, describe, expect, it } from 'vitest';
import { buildTestApp, signUp } from './helpers.js';

const app = buildTestApp();
type Agent = Awaited<ReturnType<typeof signUp>>['agent'];

const address = { line1: '1 Galle Face', city: 'Colombo', country: 'lk' };

const seatMap = (sections: unknown[] = []) => ({
  width: 1000,
  height: 700,
  stage: { x: 350, y: 20, width: 300, height: 60 },
  sections,
});

const stalls = {
  kind: 'seated',
  id: 'stalls',
  name: 'Stalls',
  x: 100,
  y: 200,
  rows: 10,
  seatsPerRow: 20,
  removedSeats: ['A-1', 'A-2'],
};
const pit = {
  kind: 'ga',
  id: 'pit',
  name: 'Pit',
  x: 650,
  y: 200,
  width: 200,
  height: 150,
  capacity: 400,
};

describe('venues', () => {
  let owner: Agent;
  let staff: Agent;
  let outsider: Agent;
  let orgId: string;
  const base = () => `/api/v1/orgs/${orgId}/venues`;

  beforeEach(async () => {
    owner = (await signUp(app, 'owner@example.com')).agent;
    staff = (await signUp(app, 'staff@example.com')).agent;
    outsider = (await signUp(app, 'outsider@example.com')).agent;
    orgId = (await owner.post('/api/v1/orgs').send({ name: 'Jazz Fest' })).body.org.id;
    await owner
      .post(`/api/v1/orgs/${orgId}/members`)
      .send({ email: 'staff@example.com', role: 'staff' });
  });

  async function createVenue(body: Record<string, unknown> = {}) {
    const res = await owner
      .post(base())
      .send({ name: 'Lotus Hall', address, timezone: 'Asia/Colombo', ...body });
    expect(res.status).toBe(201);
    return res.body.venue as { id: string; seatMapVersion: number };
  }

  it('creates a venue with a default empty seat map', async () => {
    const res = await owner
      .post(base())
      .send({ name: 'Lotus Hall', address, timezone: 'Asia/Colombo' });
    expect(res.status).toBe(201);
    expect(res.body.venue).toMatchObject({
      name: 'Lotus Hall',
      address: { line1: '1 Galle Face', city: 'Colombo', country: 'LK' },
      timezone: 'Asia/Colombo',
      seatMapVersion: 1,
      capacity: { seated: 0, standing: 0, total: 0 },
      seatMap: { schemaVersion: 1, sections: [], stage: { label: 'Stage' } },
    });
  });

  it('computes capacity from the seat map', async () => {
    const venue = await createVenue({ seatMap: seatMap([stalls, pit]) });
    const res = await owner.get(`${base()}/${venue.id}`);
    expect(res.body.venue.capacity).toEqual({ seated: 198, standing: 400, total: 598 });
  });

  it('validates address, time zone and seat map layout', async () => {
    const res = await owner.post(base()).send({
      name: 'Bad',
      address: { line1: '', city: 'Colombo', country: 'Sri Lanka' },
      timezone: 'Mars/Olympus',
      seatMap: seatMap([stalls, { ...stalls, id: 'stalls-2', name: 'Stalls 2', x: 120 }]),
    });
    expect(res.status).toBe(422);
    const paths = res.body.error.details.issues.map((i: { path: string }) => i.path);
    expect(paths).toEqual(expect.arrayContaining(['address.line1', 'address.country', 'timezone']));
  });

  it('reports layout problems with their path', async () => {
    const venue = await createVenue();
    const res = await owner.put(`${base()}/${venue.id}/seat-map`).send({
      expectedVersion: 1,
      seatMap: seatMap([stalls, { ...stalls, id: 'stalls-2', name: 'Stalls 2', x: 120 }]),
    });
    expect(res.status).toBe(422);
    expect(res.body.error.details.issues).toContainEqual({
      path: 'seatMap.sections.1',
      message: '"Stalls 2" overlaps "Stalls"',
    });
  });

  it('rejects duplicate venue names within an org, ignoring case', async () => {
    await createVenue();
    const res = await owner.post(base()).send({ name: 'LOTUS hall', address, timezone: 'UTC' });
    expect(res.status).toBe(409);
  });

  it('lists venues with summaries and no full seat map', async () => {
    await createVenue({ seatMap: seatMap([stalls, pit]) });
    await createVenue({ name: 'Arena' });
    const res = await staff.get(base());
    expect(res.status).toBe(200);
    expect(res.body.venues.map((v: { name: string }) => v.name)).toEqual(['Arena', 'Lotus Hall']);
    expect(res.body.venues[1]).toMatchObject({
      city: 'Colombo',
      sectionCount: 2,
      capacity: { total: 598 },
    });
    expect(res.body.venues[1]).not.toHaveProperty('seatMap');
  });

  it('saves seat maps with optimistic concurrency', async () => {
    const venue = await createVenue();
    const url = `${base()}/${venue.id}/seat-map`;

    const first = await owner.put(url).send({ expectedVersion: 1, seatMap: seatMap([stalls]) });
    expect(first.status).toBe(200);
    expect(first.body.venue).toMatchObject({ seatMapVersion: 2, capacity: { seated: 198 } });

    // A second editor still holding version 1 must not overwrite the first save.
    const stale = await owner.put(url).send({ expectedVersion: 1, seatMap: seatMap([pit]) });
    expect(stale.status).toBe(409);
    expect(stale.body.error.details).toEqual({ currentVersion: 2 });

    const latest = await owner.get(`${base()}/${venue.id}`);
    expect(latest.body.venue.seatMap.sections.map((s: { id: string }) => s.id)).toEqual(['stalls']);
  });

  it('updates venue details and deletes venues', async () => {
    const venue = await createVenue();
    const updated = await owner.patch(`${base()}/${venue.id}`).send({ name: 'Lotus Theatre' });
    expect(updated.body.venue.name).toBe('Lotus Theatre');

    expect((await owner.delete(`${base()}/${venue.id}`)).status).toBe(204);
    expect((await owner.get(`${base()}/${venue.id}`)).status).toBe(404);
  });

  it('lets staff view venues but not change them', async () => {
    const venue = await createVenue();
    expect((await staff.get(`${base()}/${venue.id}`)).status).toBe(200);
    expect((await staff.post(base()).send({ name: 'X', address, timezone: 'UTC' })).status).toBe(
      403,
    );
    expect((await staff.patch(`${base()}/${venue.id}`).send({ name: 'X' })).status).toBe(403);
    expect(
      (
        await staff
          .put(`${base()}/${venue.id}/seat-map`)
          .send({ expectedVersion: 1, seatMap: seatMap() })
      ).status,
    ).toBe(403);
    expect((await staff.delete(`${base()}/${venue.id}`)).status).toBe(403);
  });

  it('keeps venues inside their organization', async () => {
    const venue = await createVenue();
    expect((await outsider.get(base())).status).toBe(404);
    expect((await outsider.get(`${base()}/${venue.id}`)).status).toBe(404);

    // The outsider's own org cannot reach this venue by id either.
    const otherOrg = (await outsider.post('/api/v1/orgs').send({ name: 'Other' })).body.org.id;
    const other = `/api/v1/orgs/${otherOrg}/venues/${venue.id}`;
    expect((await outsider.get(other)).status).toBe(404);
    expect((await outsider.patch(other).send({ name: 'Stolen' })).status).toBe(404);
    expect((await outsider.delete(other)).status).toBe(404);
    expect(
      (await outsider.put(`${other}/seat-map`).send({ expectedVersion: 1, seatMap: seatMap() }))
        .status,
    ).toBe(404);
  });

  it('returns 422 for malformed venue ids', async () => {
    expect((await owner.get(`${base()}/nope`)).status).toBe(422);
  });
});
