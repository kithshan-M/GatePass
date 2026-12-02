import { beforeEach, describe, expect, it } from 'vitest';
import { OrganizationModel } from '../src/modules/orgs/organization.model.js';
import { slugify } from '../src/modules/orgs/orgs.service.js';
import { buildTestApp, signUp } from './helpers.js';

const app = buildTestApp();
type Agent = Awaited<ReturnType<typeof signUp>>['agent'];

describe('slugify', () => {
  it('produces url-safe slugs', () => {
    expect(slugify('Colombo Jazz Fest 2027!')).toBe('colombo-jazz-fest-2027');
    expect(slugify('Café Théâtre')).toBe('cafe-theatre');
    expect(slugify('A')).toBe('org-a');
  });
});

describe('creating organizations', () => {
  it('makes the creator the owner', async () => {
    const { agent } = await signUp(app, 'owner@example.com');
    const res = await agent.post('/api/v1/orgs').send({ name: 'Colombo Jazz Fest' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      org: { name: 'Colombo Jazz Fest', slug: 'colombo-jazz-fest' },
      role: 'owner',
    });
  });

  it('generates a unique slug when the name is taken', async () => {
    const { agent } = await signUp(app, 'owner@example.com');
    await agent.post('/api/v1/orgs').send({ name: 'Jazz' });
    const res = await agent.post('/api/v1/orgs').send({ name: 'Jazz' });
    expect(res.status).toBe(201);
    expect(res.body.org.slug).toMatch(/^jazz-[a-f0-9]{4}$/);
  });

  it('rejects an explicit slug that is taken', async () => {
    const { agent } = await signUp(app, 'owner@example.com');
    await agent.post('/api/v1/orgs').send({ name: 'Jazz', slug: 'jazz-club' });
    const res = await agent.post('/api/v1/orgs').send({ name: 'Other', slug: 'jazz-club' });
    expect(res.status).toBe(409);
  });

  it('requires authentication', async () => {
    const { agent } = await signUp(app, 'owner@example.com');
    await agent.post('/api/v1/auth/logout');
    expect((await agent.post('/api/v1/orgs').send({ name: 'Jazz' })).status).toBe(401);
  });
});

describe('roles and tenant isolation', () => {
  let owner: Agent;
  let admin: Agent;
  let staff: Agent;
  let outsider: Agent;
  let orgId: string;
  const ids: Record<string, string> = {};

  beforeEach(async () => {
    const o = await signUp(app, 'owner@example.com');
    const a = await signUp(app, 'admin@example.com');
    const s = await signUp(app, 'staff@example.com');
    const x = await signUp(app, 'outsider@example.com');
    [owner, admin, staff, outsider] = [o.agent, a.agent, s.agent, x.agent];
    Object.assign(ids, {
      owner: o.user.id,
      admin: a.user.id,
      staff: s.user.id,
      outsider: x.user.id,
    });

    orgId = (await owner.post('/api/v1/orgs').send({ name: 'Jazz Fest' })).body.org.id;
    await owner
      .post(`/api/v1/orgs/${orgId}/members`)
      .send({ email: 'admin@example.com', role: 'admin' });
    await owner
      .post(`/api/v1/orgs/${orgId}/members`)
      .send({ email: 'staff@example.com', role: 'staff' });
  });

  const org = (path = '') => `/api/v1/orgs/${orgId}${path}`;

  it('hides the org from non-members with a 404', async () => {
    expect((await outsider.get(org())).status).toBe(404);
    expect((await outsider.get(org('/members'))).status).toBe(404);
    expect((await outsider.patch(org()).send({ name: 'Hacked' })).status).toBe(404);
  });

  it('returns 404 for malformed org ids', async () => {
    expect((await owner.get('/api/v1/orgs/not-an-id')).status).toBe(404);
  });

  it('lets staff view the org but not manage it', async () => {
    const view = await staff.get(org());
    expect(view.status).toBe(200);
    expect(view.body.role).toBe('staff');
    expect((await staff.get(org('/members'))).status).toBe(403);
    expect((await staff.patch(org()).send({ name: 'New' })).status).toBe(403);
    expect(
      (await staff.post(org('/members')).send({ email: 'outsider@example.com', role: 'staff' }))
        .status,
    ).toBe(403);
  });

  it('lets admins update the org and list members', async () => {
    const res = await admin.patch(org()).send({ name: 'Jazz Fest 2027' });
    expect(res.status).toBe(200);
    expect(res.body.org.name).toBe('Jazz Fest 2027');

    const members = await admin.get(org('/members'));
    expect(
      members.body.members.map((m: { user: { email: string }; role: string }) => [
        m.user.email,
        m.role,
      ]),
    ).toEqual([
      ['owner@example.com', 'owner'],
      ['admin@example.com', 'admin'],
      ['staff@example.com', 'staff'],
    ]);
  });

  it('only lets owners create owners', async () => {
    const byAdmin = await admin
      .post(org('/members'))
      .send({ email: 'outsider@example.com', role: 'owner' });
    expect(byAdmin.status).toBe(403);
    expect((await admin.patch(org(`/members/${ids.staff}`)).send({ role: 'owner' })).status).toBe(
      403,
    );

    const byOwner = await owner
      .post(org('/members'))
      .send({ email: 'outsider@example.com', role: 'owner' });
    expect(byOwner.status).toBe(201);
  });

  it('rejects unknown users and duplicate members', async () => {
    expect(
      (await owner.post(org('/members')).send({ email: 'ghost@example.com', role: 'staff' }))
        .status,
    ).toBe(404);
    expect(
      (await owner.post(org('/members')).send({ email: 'staff@example.com', role: 'staff' }))
        .status,
    ).toBe(409);
  });

  it('lets admins promote staff and applies the new role immediately', async () => {
    expect((await admin.patch(org(`/members/${ids.staff}`)).send({ role: 'admin' })).status).toBe(
      200,
    );
    expect((await staff.get(org('/members'))).status).toBe(200);
  });

  it('stops admins from changing or removing owners', async () => {
    expect((await admin.patch(org(`/members/${ids.owner}`)).send({ role: 'staff' })).status).toBe(
      403,
    );
    expect((await admin.delete(org(`/members/${ids.owner}`))).status).toBe(403);
  });

  it('never leaves an org without an owner', async () => {
    expect((await owner.patch(org(`/members/${ids.owner}`)).send({ role: 'admin' })).status).toBe(
      409,
    );
    expect((await owner.delete(org(`/members/${ids.owner}`))).status).toBe(409);

    // With a second owner, the first may step down.
    await owner.patch(org(`/members/${ids.admin}`)).send({ role: 'owner' });
    expect((await owner.patch(org(`/members/${ids.owner}`)).send({ role: 'admin' })).status).toBe(
      200,
    );
  });

  it('lets any member leave, but staff cannot remove others', async () => {
    expect((await staff.delete(org(`/members/${ids.admin}`))).status).toBe(403);
    expect((await staff.delete(org(`/members/${ids.staff}`))).status).toBe(204);
    expect((await staff.get(org())).status).toBe(404);
  });

  it('lets admins remove staff', async () => {
    expect((await admin.delete(org(`/members/${ids.staff}`))).status).toBe(204);
    expect((await admin.delete(org(`/members/${ids.staff}`))).status).toBe(404);
  });

  it('keeps each org’s members separate', async () => {
    const otherOrg = (await outsider.post('/api/v1/orgs').send({ name: 'Other Org' })).body.org.id;
    // The owner of Jazz Fest cannot touch members of Other Org.
    expect((await owner.get(`/api/v1/orgs/${otherOrg}/members`)).status).toBe(404);
    expect((await owner.delete(`/api/v1/orgs/${otherOrg}/members/${ids.outsider}`)).status).toBe(
      404,
    );

    const me = await owner.get('/api/v1/auth/me');
    expect(me.body.memberships).toHaveLength(1);
  });

  it('validates the member id and role', async () => {
    expect((await owner.patch(org('/members/xyz')).send({ role: 'admin' })).status).toBe(422);
    expect(
      (await owner.patch(org(`/members/${ids.staff}`)).send({ role: 'superuser' })).status,
    ).toBe(422);
  });
});

describe('the last owner', () => {
  it('survives two owners demoting each other at the same instant', async () => {
    const { agent: a, user: ua } = await signUp(app, 'owner-a@example.com');
    const { agent: b, user: ub } = await signUp(app, 'owner-b@example.com');
    const orgId = (await a.post('/api/v1/orgs').send({ name: 'Race Org' })).body.org.id;
    await a
      .post(`/api/v1/orgs/${orgId}/members`)
      .send({ email: 'owner-b@example.com', role: 'owner' });

    for (let round = 0; round < 5; round++) {
      const [ra, rb] = await Promise.all([
        a.patch(`/api/v1/orgs/${orgId}/members/${ub.id}`).send({ role: 'admin' }),
        b.patch(`/api/v1/orgs/${orgId}/members/${ua.id}`).send({ role: 'admin' }),
      ]);
      // Never both; at least one owner always remains.
      expect([ra.status, rb.status].sort()).not.toEqual([200, 200]);
      const members = (await (ra.status === 200 ? a : b).get(`/api/v1/orgs/${orgId}/members`)).body
        .members as { role: string }[];
      expect(members.filter((m) => m.role === 'owner').length).toBeGreaterThanOrEqual(1);

      // Make both owners again for the next round.
      const remaining = ra.status === 200 ? a : b;
      const demoted = ra.status === 200 ? ub : ua;
      if (ra.status === 200 || rb.status === 200) {
        await remaining
          .patch(`/api/v1/orgs/${orgId}/members/${demoted.id}`)
          .send({ role: 'owner' });
      }
    }
  });

  it('survives two owners leaving at the same instant', async () => {
    const { agent: a, user: ua } = await signUp(app, 'leave-a@example.com');
    const { agent: b, user: ub } = await signUp(app, 'leave-b@example.com');
    const orgId = (await a.post('/api/v1/orgs').send({ name: 'Leave Org' })).body.org.id;
    await a
      .post(`/api/v1/orgs/${orgId}/members`)
      .send({ email: 'leave-b@example.com', role: 'owner' });

    const [ra, rb] = await Promise.all([
      a.delete(`/api/v1/orgs/${orgId}/members/${ua.id}`),
      b.delete(`/api/v1/orgs/${orgId}/members/${ub.id}`),
    ]);
    expect([ra.status, rb.status].sort()).toEqual([204, 409]);
  });

  it('fills in the owner count for organizations created before it existed', async () => {
    const { agent: a } = await signUp(app, 'legacy@example.com');
    const { user: ub } = await signUp(app, 'legacy-b@example.com');
    const orgId = (await a.post('/api/v1/orgs').send({ name: 'Legacy Org' })).body.org.id;
    await a
      .post(`/api/v1/orgs/${orgId}/members`)
      .send({ email: 'legacy-b@example.com', role: 'owner' });
    await OrganizationModel.updateOne({ _id: orgId }, { $unset: { ownerCount: 1 } });

    expect(
      (await a.patch(`/api/v1/orgs/${orgId}/members/${ub.id}`).send({ role: 'admin' })).status,
    ).toBe(200);
    expect((await OrganizationModel.findById(orgId).lean())!.ownerCount).toBe(1);
  });
});
