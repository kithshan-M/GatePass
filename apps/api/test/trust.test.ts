import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSecretBox } from '../src/lib/secretBox.js';
import { base32Encode, currentStep, totpAt, verifyTotp } from '../src/lib/totp.js';
import { AuditModel } from '../src/modules/audit/audit.model.js';
import { SessionModel } from '../src/modules/auth/session.model.js';
import { MembershipModel } from '../src/modules/orgs/membership.model.js';
import { OrganizationModel } from '../src/modules/orgs/organization.model.js';
import { TicketModel } from '../src/modules/tickets/ticket.model.js';
import { UserModel } from '../src/modules/users/user.model.js';
import { PASSWORD, buildTestApp, parseSetCookie, signUp } from './helpers.js';
import { buildServices, requireRedis } from './redis.js';

/**
 * Phase 14: two-step sign-in, the organization rule that requires it, the
 * audit log, and a person's own data (export and deletion).
 */

describe('TOTP', () => {
  // RFC 6238 appendix B (SHA-1), last six digits.
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [2000000000, '279037'],
  ])('matches the RFC test vector at %i', (seconds, code) => {
    expect(totpAt(secret, Math.floor(seconds / 30))).toBe(code);
    expect(verifyTotp(secret, code, seconds * 1000)).toBe(Math.floor(seconds / 30));
  });

  it('accepts one step of drift either way, and nothing else', () => {
    const now = 1_700_000_000_000;
    const step = currentStep(now);
    expect(verifyTotp(secret, totpAt(secret, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, step + 1), now)).toBe(step + 1);
    expect(verifyTotp(secret, totpAt(secret, step + 2), now)).toBeNull();
    expect(verifyTotp(secret, '12345', now)).toBeNull();
    expect(verifyTotp(secret, 'abcdef', now)).toBeNull();
  });
});

describe('secretBox', () => {
  it('round-trips, and refuses altered values or another key', () => {
    const box = createSecretBox({ key: 'k'.repeat(40), fallbackSecret: 'x'.repeat(40) });
    const sealed = box.seal('JBSWY3DPEHPK3PXP');
    expect(sealed).not.toContain('JBSWY3DPEHPK3PXP');
    expect(box.open(sealed)).toBe('JBSWY3DPEHPK3PXP');

    const parts = sealed.split('.');
    parts[3] = Buffer.from('tampered').toString('base64url');
    expect(box.open(parts.join('.'))).toBeNull();
    expect(createSecretBox({ fallbackSecret: 'x'.repeat(40) }).open(sealed)).toBeNull();
    expect(box.open('garbage')).toBeNull();
  });
});

// ---------------------------------------------------------------------------

beforeAll(requireRedis);

let services: ReturnType<typeof buildServices>;
let app: ReturnType<typeof buildTestApp>;
type Agent = Awaited<ReturnType<typeof signUp>>['agent'];

/**
 * The tests control the clock that codes are checked against, so each code
 * comes from a fresh 30-second step (a code is accepted only once).
 */
let clock = 0;
const tick = () => {
  clock += 30_000;
  vi.spyOn(Date, 'now').mockReturnValue(clock);
};
const code = (secret: string) => totpAt(secret, currentStep(clock));

beforeEach(() => {
  services = buildServices();
  app = buildTestApp({ services });
  clock = Math.floor(Date.now() / 30_000) * 30_000 + 1_000;
  vi.spyOn(Date, 'now').mockReturnValue(clock);
});
afterEach(() => {
  vi.restoreAllMocks();
});

const mailsTo = (to: string) => services.mailer.sent.filter((m) => m.to === to);

/** Turns on two-step sign-in for a signed-in agent; returns the key and recovery codes. */
async function enableTwoFactor(agent: Agent) {
  const setup = await agent.post('/api/v1/auth/two-factor/setup').send({ password: PASSWORD });
  expect(setup.status).toBe(200);
  const secret: string = setup.body.secret;
  tick();
  const enabled = await agent.post('/api/v1/auth/two-factor/enable').send({ code: code(secret) });
  expect(enabled.status).toBe(200);
  return { secret, recoveryCodes: enabled.body.recoveryCodes as string[] };
}

/** Password, then a code: returns the signed-in agent. */
async function signInWithCode(email: string, secondFactor: string) {
  const agent = request.agent(app);
  const first = await agent.post('/api/v1/auth/login').send({ email, password: PASSWORD });
  expect(first.body).toEqual({ twoFactorRequired: true, challenge: expect.any(String) });
  const second = await agent
    .post('/api/v1/auth/login/two-factor')
    .send({ challenge: first.body.challenge, code: secondFactor });
  return { agent, res: second };
}

describe('two-step sign-in', () => {
  it('is set up with the password and a first code, and signs out other devices', async () => {
    const { agent } = await signUp(app, 'tara@example.com', 'Tara');
    const laptop = request.agent(app);
    await laptop.post('/api/v1/auth/login').send({ email: 'tara@example.com', password: PASSWORD });

    const wrongPassword = await agent
      .post('/api/v1/auth/two-factor/setup')
      .send({ password: 'not-my-password' });
    expect(wrongPassword.status).toBe(422);

    const setup = await agent.post('/api/v1/auth/two-factor/setup').send({ password: PASSWORD });
    expect(setup.body.secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(setup.body.otpauthUrl).toMatch(
      /^otpauth:\/\/totp\/GatePass%3Atara%40example\.com\?secret=[A-Z2-7]+&issuer=GatePass/,
    );
    expect(setup.body.qrSvg).toContain('<svg');
    // Nothing is on until the app proves it has the key.
    expect((await agent.get('/api/v1/auth/two-factor')).body.enabled).toBe(false);
    expect(
      (await agent.post('/api/v1/auth/two-factor/enable').send({ code: '000000' })).body.error.code,
    ).toBe('VALIDATION_FAILED');

    tick();
    const enabled = await agent
      .post('/api/v1/auth/two-factor/enable')
      .send({ code: code(setup.body.secret) });
    expect(enabled.status).toBe(200);
    expect(enabled.body.user.twoFactorEnabled).toBe(true);
    expect(enabled.body.recoveryCodes).toHaveLength(10);
    expect(new Set(enabled.body.recoveryCodes).size).toBe(10);
    expect(enabled.body.recoveryCodes[0]).toMatch(/^[a-z2-9]{5}-[a-z2-9]{5}$/);
    expect(mailsTo('tara@example.com').at(-1)!.subject).toBe('Two-step sign-in is on');

    // This device has a fresh session; the laptop's is gone.
    expect((await agent.get('/api/v1/auth/me')).status).toBe(200);
    expect((await laptop.post('/api/v1/auth/refresh')).status).toBe(401);

    // Stored encrypted, recovery codes only as hashes.
    const stored = await UserModel.findOne({ email: 'tara@example.com' }).select(
      '+twoFactorSecret +recoveryCodeHashes',
    );
    expect(stored!.twoFactorSecret).toMatch(/^v1\./);
    expect(stored!.twoFactorSecret).not.toContain(setup.body.secret);
    expect(stored!.recoveryCodeHashes).not.toContain(enabled.body.recoveryCodes[0]);
    expect(await agent.get('/api/v1/auth/two-factor')).toMatchObject({
      body: { enabled: true, recoveryCodesLeft: 10 },
    });
  });

  it('signing in needs the password and then a code; each code works once', async () => {
    const { agent } = await signUp(app, 'tara@example.com', 'Tara');
    const { secret } = await enableTwoFactor(agent);

    const first = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'tara@example.com', password: PASSWORD });
    expect(first.status).toBe(200);
    expect(first.body.twoFactorRequired).toBe(true);
    expect(first.body.user).toBeUndefined();
    // No session from the password alone.
    expect(Object.keys(parseSetCookie(first.headers['set-cookie']))).toEqual([]);

    const wrong = await request(app)
      .post('/api/v1/auth/login/two-factor')
      .send({ challenge: first.body.challenge, code: '123456' });
    expect(wrong.status).toBe(422);

    tick();
    const fresh = code(secret);
    const ok = await request(app)
      .post('/api/v1/auth/login/two-factor')
      .send({ challenge: first.body.challenge, code: fresh });
    expect(ok.status).toBe(200);
    expect(ok.body.user.email).toBe('tara@example.com');
    expect(Object.keys(parseSetCookie(ok.headers['set-cookie']))).toContain('gp_access');

    // The challenge is spent, and the same code can't sign in again.
    expect(
      (
        await request(app)
          .post('/api/v1/auth/login/two-factor')
          .send({ challenge: first.body.challenge, code: fresh })
      ).body.error.code,
    ).toBe('CHALLENGE_EXPIRED');
    const replay = await signInWithCode('tara@example.com', fresh);
    expect(replay.res.status).toBe(422);
  });

  it('a challenge allows five tries', async () => {
    const { agent } = await signUp(app, 'tara@example.com', 'Tara');
    const { secret } = await enableTwoFactor(agent);
    const { challenge } = (
      await request(app)
        .post('/api/v1/auth/login')
        .send({ email: 'tara@example.com', password: PASSWORD })
    ).body;
    for (let i = 0; i < 5; i++) {
      const res = await request(app)
        .post('/api/v1/auth/login/two-factor')
        .send({ challenge, code: String(100000 + i) });
      expect(res.status).toBe(422);
    }
    tick();
    const late = await request(app)
      .post('/api/v1/auth/login/two-factor')
      .send({ challenge, code: code(secret) });
    expect(late.status).toBe(401);
    expect(late.body.error.code).toBe('CHALLENGE_EXPIRED');
  });

  it('a recovery code signs in once, and the owner is told', async () => {
    const { agent } = await signUp(app, 'tara@example.com', 'Tara');
    const { recoveryCodes } = await enableTwoFactor(agent);
    const [first] = recoveryCodes;

    // Typed in capitals, without the hyphen: still fine.
    const used = await signInWithCode('tara@example.com', first!.replace('-', '').toUpperCase());
    expect(used.res.status).toBe(200);
    expect(mailsTo('tara@example.com').at(-1)!.text).toContain('9 codes are left');
    expect((await used.agent.get('/api/v1/auth/two-factor')).body.recoveryCodesLeft).toBe(9);

    expect((await signInWithCode('tara@example.com', first!)).res.status).toBe(422);
  });

  it('a password reset link does not get past the second step', async () => {
    const { agent } = await signUp(app, 'tara@example.com', 'Tara');
    await enableTwoFactor(agent);
    await request(app).post('/api/v1/auth/password/forgot').send({ email: 'tara@example.com' });
    const token = mailsTo('tara@example.com')
      .at(-1)!
      .text.match(/#token=([A-Za-z0-9_-]+)/)![1];
    const reset = await request(app)
      .post('/api/v1/auth/password/reset')
      .send({ token, password: 'a-brand-new-passphrase' });
    expect(reset.status).toBe(200);
    expect(reset.body.twoFactorRequired).toBe(true);
    expect(Object.keys(parseSetCookie(reset.headers['set-cookie']))).toEqual([]);
  });

  it('turning it off and making new recovery codes need a current code', async () => {
    const { agent } = await signUp(app, 'tara@example.com', 'Tara');
    const { secret, recoveryCodes } = await enableTwoFactor(agent);

    tick();
    const regenerated = await agent
      .post('/api/v1/auth/two-factor/recovery-codes')
      .send({ password: PASSWORD, code: code(secret) });
    expect(regenerated.status).toBe(200);
    expect(regenerated.body.recoveryCodes).toHaveLength(10);
    // The old codes stopped working.
    expect((await signInWithCode('tara@example.com', recoveryCodes[0]!)).res.status).toBe(422);

    const noCode = await agent
      .post('/api/v1/auth/two-factor/disable')
      .send({ password: PASSWORD, code: '000000' });
    expect(noCode.status).toBe(422);
    tick();
    const off = await agent
      .post('/api/v1/auth/two-factor/disable')
      .send({ password: PASSWORD, code: code(secret) });
    expect(off.status).toBe(200);
    expect(off.body.user.twoFactorEnabled).toBe(false);
    expect(mailsTo('tara@example.com').at(-1)!.subject).toBe('Two-step sign-in was turned off');

    // Back to a password alone.
    const login = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'tara@example.com', password: PASSWORD });
    expect(login.body.user.email).toBe('tara@example.com');
  });
});

// ---------------------------------------------------------------------------

const DAY = 86_400_000;
const inDays = (d: number, h = 0) => new Date(Date.now() + d * DAY + h * 3_600_000).toISOString();

/** An org with an owner (Olivia), an admin (Adam), staff (Sam) and a published event. */
async function orgSetup() {
  const owner = await signUp(app, 'olivia@example.com', 'Olivia Owner');
  const admin = await signUp(app, 'adam@example.com', 'Adam Admin');
  const staff = await signUp(app, 'sam@example.com', 'Sam Staff');
  const orgId: string = (await owner.agent.post('/api/v1/orgs').send({ name: 'Trust Fest' })).body
    .org.id;
  const org = (path = '') => `/api/v1/orgs/${orgId}${path}`;
  await owner.agent.post(org('/members')).send({ email: 'adam@example.com', role: 'admin' });
  await owner.agent.post(org('/members')).send({ email: 'sam@example.com', role: 'staff' });
  const venueId: string = (
    await owner.agent.post(org('/venues')).send({
      name: 'Hall',
      address: { line1: '1 Road', city: 'Colombo', country: 'LK' },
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
      title: 'Trust Night',
      category: 'music',
      startsAt: inDays(7),
      endsAt: inDays(7, 3),
      currency: 'USD',
      tiers: [{ id: 'front', name: 'Front', price: 2500, sectionIds: ['front'] }],
    })
  ).body.event.id;
  await owner.agent.post(org(`/events/${eventId}/publish`));
  return { owner, admin, staff, orgId, org, eventId };
}

let n = 0;
async function buy(agent: Agent, eventId: string, seatIds: string[]) {
  const ev = `/api/v1/events/${eventId}`;
  await agent.post(`${ev}/hold/seats`).send({ seatIds });
  const order = (await agent.post(`${ev}/checkout`).set('Idempotency-Key', `trust-${++n}-${clock}`))
    .body.order;
  await agent.post(`/api/v1/orders/${order.id}/simulate`).send({ outcome: 'succeed' });
  return order as { id: string; reference: string };
}

describe('requiring two-step sign-in in an organization', () => {
  it('only an owner who uses it can turn the rule on', async () => {
    const { owner, admin, org } = await orgSetup();
    const notYet = await owner.agent.patch(org()).send({ requireTwoFactor: true });
    expect(notYet.status).toBe(422);
    expect(notYet.body.error.details.fieldErrors.requireTwoFactor).toBeDefined();

    await enableTwoFactor(admin.agent);
    const notOwner = await admin.agent.patch(org()).send({ requireTwoFactor: true });
    expect(notOwner.status).toBe(403);

    await enableTwoFactor(owner.agent);
    const on = await owner.agent.patch(org()).send({ requireTwoFactor: true });
    expect(on.status).toBe(200);
    expect(on.body.org.requireTwoFactor).toBe(true);
  });

  it('holds admins without it to staff work until they turn it on', async () => {
    const { owner, admin, staff, org, eventId } = await orgSetup();
    await enableTwoFactor(owner.agent);
    await owner.agent.patch(org()).send({ requireTwoFactor: true });

    // The member list shows who still needs to.
    const members = (await owner.agent.get(org('/members'))).body.members;
    expect(
      Object.fromEntries(
        members.map((m: { user: { name: string }; twoFactor: boolean }) => [
          m.user.name,
          m.twoFactor,
        ]),
      ),
    ).toEqual({ 'Olivia Owner': true, 'Adam Admin': false, 'Sam Staff': false });

    const view = await admin.agent.get(org());
    expect(view.body).toMatchObject({ role: 'staff', restrictedFrom: 'admin' });
    const blocked = await admin.agent.get(org('/members'));
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('TWO_FACTOR_REQUIRED');
    const cancel = await admin.agent
      .post(org(`/events/${eventId}/cancel`))
      .send({ reason: 'Storm' });
    expect(cancel.body.error.code).toBe('TWO_FACTOR_REQUIRED');
    // Service-level checks see the reduced role too: no removing people.
    expect((await admin.agent.delete(org(`/members/${staff.user.id}`))).body.error.code).toBe(
      'FORBIDDEN',
    );
    // Door work carries on.
    expect((await admin.agent.get(org(`/events/${eventId}/check-in`))).status).toBe(200);
    // Staff were never affected.
    expect((await staff.agent.get(org())).body).toMatchObject({ role: 'staff' });
    expect((await staff.agent.get(org())).body.restrictedFrom).toBeUndefined();

    await enableTwoFactor(admin.agent);
    expect((await admin.agent.get(org('/members'))).status).toBe(200);
    expect((await admin.agent.get(org())).body.role).toBe('admin');
  });
});

// ---------------------------------------------------------------------------

describe('audit log', () => {
  it('records role changes, refunds, cancellations and settings, newest first', async () => {
    const { owner, admin, staff, org, orgId, eventId } = await orgSetup();
    const buyer = await signUp(app, 'bea@example.com', 'Bea Buyer');
    const order = await buy(buyer.agent, eventId, ['front/A-1', 'front/A-2']);

    await owner.agent.patch(org(`/members/${staff.user.id}`)).send({ role: 'admin' });
    await owner.agent.patch(org(`/members/${staff.user.id}`)).send({ role: 'admin' }); // no change
    const { tickets } = (await admin.agent.get(org(`/orders/${order.id}`))).body;
    await admin.agent
      .post(org(`/orders/${order.id}/refund`))
      .send({ reason: 'Asked nicely', ticketIds: [tickets[0].id] });
    await admin.agent.post(org(`/events/${eventId}/cancel`)).send({ reason: 'Storm warning' });
    await owner.agent.patch(org()).send({ name: 'Trust Festival' });
    await owner.agent.delete(org(`/members/${staff.user.id}`));
    await admin.agent.delete(org(`/members/${admin.user.id}`)); // leaves

    const { entries, nextBefore } = (await owner.agent.get(org('/audit'))).body;
    expect(nextBefore).toBeNull();
    expect(entries.map((e: { action: string }) => e.action)).toEqual([
      'member.left',
      'member.removed',
      'org.renamed',
      'event.cancelled',
      'order.refunded',
      'member.role_changed',
      'member.added',
      'member.added',
    ]);
    const byAction = Object.fromEntries(entries.map((e: { action: string }) => [e.action, e]));
    expect(byAction['member.role_changed']).toMatchObject({
      actor: { name: 'Olivia Owner', email: 'olivia@example.com' },
      target: { type: 'user', id: staff.user.id, label: 'Sam Staff', email: 'sam@example.com' },
      details: { from: 'staff', to: 'admin' },
    });
    expect(byAction['order.refunded']).toMatchObject({
      actor: { name: 'Adam Admin' },
      target: { type: 'order', id: order.id, label: order.reference },
      details: { amount: 2500, currency: 'USD', tickets: 1, whole: false, reason: 'Asked nicely' },
    });
    expect(byAction['event.cancelled']).toMatchObject({
      target: { type: 'event', id: eventId, label: 'Trust Night' },
      details: { reason: 'Storm warning' },
    });
    expect(byAction['org.renamed'].details).toEqual({ from: 'Trust Fest', to: 'Trust Festival' });
    expect(byAction['member.removed'].details).toEqual({ role: 'admin' });
    expect(byAction['member.left'].actor.name).toBe('Adam Admin');
    expect(typeof byAction['order.refunded'].ip).toBe('string');

    // The cancellation refunded the rest in the background: that is not a person's action.
    expect(entries.filter((e: { action: string }) => e.action === 'order.refunded')).toHaveLength(
      1,
    );
    // Filtered, and a page at a time.
    const refunds = (await owner.agent.get(org('/audit?action=order.refunded'))).body.entries;
    expect(refunds).toHaveLength(1);
    const page1 = (await owner.agent.get(org('/audit?limit=3'))).body;
    expect(page1.entries).toHaveLength(3);
    const page2 = (await owner.agent.get(org(`/audit?limit=3&before=${page1.nextBefore}`))).body;
    expect(page2.entries[0].action).toBe('event.cancelled');
    expect(await AuditModel.countDocuments({ orgId })).toBe(8);
  });

  it('is for admins and owners of that organization only', async () => {
    const { staff, org } = await orgSetup();
    expect((await staff.agent.get(org('/audit'))).status).toBe(403);
    const outsider = await signUp(app, 'out@example.com');
    expect((await outsider.agent.get(org('/audit'))).status).toBe(404);
    expect((await staff.agent.get(org('/audit?action=nonsense'))).status).toBe(403);
  });
});

// ---------------------------------------------------------------------------

describe('personal data', () => {
  it('exports everything held about the account, without secrets', async () => {
    const { eventId } = await orgSetup();
    const bea = await signUp(app, 'bea@example.com', 'Bea Buyer');
    await enableTwoFactor(bea.agent);
    await buy(bea.agent, eventId, ['front/B-1']);

    const res = await bea.agent.get('/api/v1/auth/account/export');
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(
      /^attachment; filename="gatepass-data-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    expect(res.headers['cache-control']).toBe('private, no-store');
    const data = JSON.parse(res.text);
    expect(data).toMatchObject({
      format: 'gatepass-personal-data',
      account: { name: 'Bea Buyer', email: 'bea@example.com' },
      memberships: [],
      transfers: { sent: [], received: [] },
    });
    expect(data.orders).toHaveLength(1);
    expect(data.orders[0]).toMatchObject({ status: 'paid', total: 2500 });
    expect(data.tickets).toHaveLength(1);
    expect(data.tickets[0]).toMatchObject({
      seat: 'Front · Row B, Seat 1',
      holderName: 'Bea Buyer',
    });
    expect(data.sessions.length).toBeGreaterThan(0);
    for (const secret of [
      'passwordHash',
      'twoFactorSecret',
      'recoveryCodeHashes',
      'clientSecret',
      'tokenHash',
    ]) {
      expect(res.text).not.toContain(secret);
    }
  });

  it('deletes the account: personal details gone, orders kept, organizations intact', async () => {
    const { owner, admin, org, orgId, eventId } = await orgSetup();
    await owner.agent.patch(org(`/members/${admin.user.id}`)).send({ role: 'owner' });
    const order = await buy(admin.agent, eventId, ['front/B-2']);
    const { secret } = await enableTwoFactor(admin.agent);

    const check = (await admin.agent.get('/api/v1/auth/account/deletion')).body;
    expect(check).toEqual({ soleOwnerOf: [], upcomingTickets: 1, canDelete: true });

    // Password and, with two-step sign-in on, a code.
    expect(
      (await admin.agent.post('/api/v1/auth/account/delete').send({ password: 'wrong-password' }))
        .status,
    ).toBe(422);
    const noCode = await admin.agent
      .post('/api/v1/auth/account/delete')
      .send({ password: PASSWORD });
    expect(noCode.body.error.details.fieldErrors.code).toBeDefined();
    tick();
    const deleted = await admin.agent
      .post('/api/v1/auth/account/delete')
      .send({ password: PASSWORD, code: code(secret) });
    expect(deleted.status).toBe(204);
    expect(mailsTo('adam@example.com').at(-1)!.subject).toBe('Your GatePass account was deleted');

    // Signed out everywhere, can't sign back in, and the address is free again.
    expect((await admin.agent.get('/api/v1/auth/me')).status).toBe(401);
    expect(await SessionModel.countDocuments({ userId: admin.user.id })).toBe(0);
    expect(
      (
        await request(app)
          .post('/api/v1/auth/login')
          .send({ email: 'adam@example.com', password: PASSWORD })
      ).status,
    ).toBe(401);
    expect((await signUp(app, 'adam@example.com', 'New Adam')).user.name).toBe('New Adam');

    const user = await UserModel.findById(admin.user.id).select('+twoFactorSecret');
    expect(user).toMatchObject({
      name: 'Deleted user',
      twoFactorEnabledAt: null,
      twoFactorSecret: null,
    });
    expect(user!.email).toMatch(/@deleted\.invalid$/);
    expect(user!.deletedAt).toBeInstanceOf(Date);

    // The organization keeps its owner and its sales; the ticket loses the name.
    expect(await MembershipModel.countDocuments({ orgId, userId: admin.user.id })).toBe(0);
    expect((await OrganizationModel.findById(orgId).lean())!.ownerCount).toBe(1);
    const ticket = await TicketModel.findOne({ orgId, orderId: order.id }).lean();
    expect(ticket!.holderName).toBe('Deleted user');
    expect((await owner.agent.get(org(`/orders/${order.id}`))).body.order.status).toBe('paid');

    // The audit log no longer names them.
    const entries = (await owner.agent.get(org('/audit'))).body.entries;
    const roleChange = entries.find((e: { action: string }) => e.action === 'member.role_changed');
    expect(roleChange.target).toMatchObject({ label: 'Deleted user', email: null });
  });

  it('refuses while they are the only owner of an organization', async () => {
    const { owner, org } = await orgSetup();
    const check = (await owner.agent.get('/api/v1/auth/account/deletion')).body;
    expect(check.canDelete).toBe(false);
    expect(check.soleOwnerOf).toEqual([{ id: expect.any(String), name: 'Trust Fest' }]);
    const res = await owner.agent.post('/api/v1/auth/account/delete').send({ password: PASSWORD });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SOLE_OWNER');
    expect((await owner.agent.get(org())).status).toBe(200);
  });

  it('remembers the language they chose', async () => {
    const { agent } = await signUp(app, 'lina@example.com', 'Lina');
    expect((await agent.get('/api/v1/auth/me')).body.user.locale).toBeNull();
    expect((await agent.patch('/api/v1/auth/me').send({ locale: 'si' })).body.user.locale).toBe(
      'si',
    );
    expect((await agent.get('/api/v1/auth/me')).body.user.locale).toBe('si');
    expect((await agent.patch('/api/v1/auth/me').send({ locale: 'fr' })).status).toBe(422);
  });
});
