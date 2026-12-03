import mongoose from 'mongoose';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { RateLimiter } from '../src/lib/rateLimit.js';
import { AccountTokenModel } from '../src/modules/account/accountToken.model.js';
import { UserModel, backfillEmailVerification } from '../src/modules/users/user.model.js';
import { PASSWORD, buildTestApp, signUp, testConfig } from './helpers.js';
import { TEST_PREFIX, buildServices, requireRedis, testRedis } from './redis.js';

beforeAll(requireRedis);

const NEW_PASSWORD = 'a-brand-new-passphrase';
let services: ReturnType<typeof buildServices>;
let app: ReturnType<typeof buildTestApp>;

beforeEach(() => {
  services = buildServices();
  app = buildTestApp({ services });
});

/** Emails sent to an address, newest last. */
const mailsTo = (to: string) => services.mailer.sent.filter((m) => m.to === to);
/** The one-time token in the newest email to `to` whose subject matches. */
function linkToken(to: string, subject: RegExp): string {
  const mail = mailsTo(to)
    .filter((m) => subject.test(m.subject))
    .at(-1);
  const match = mail?.text.match(/#token=([A-Za-z0-9_-]+)/);
  if (!match) throw new Error(`no link email to ${to} matching ${subject}`);
  return match[1]!;
}

const login = (email: string, password: string) =>
  request(app).post('/api/v1/auth/login').send({ email, password });

async function signIn(email: string, password = PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post('/api/v1/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return agent;
}

describe('email verification', () => {
  it('emails a link on sign-up, blocks buying and creating orgs until it is used', async () => {
    const { agent } = await signUp(app, 'bea@example.com', 'Bea', { verified: false });
    expect((await agent.get('/api/v1/auth/me')).body.user.emailVerified).toBe(false);

    const [mail] = mailsTo('bea@example.com');
    expect(mail!.subject).toBe('Confirm your email address');
    expect(mail!.text).toContain('http://localhost:5173/verify-email#token=');

    const blocked = await agent.post('/api/v1/orgs').send({ name: 'Bea Events' });
    expect(blocked.status).toBe(403);
    expect(blocked.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    const checkout = await agent
      .post('/api/v1/events/64b7f0c2a1b2c3d4e5f60718/checkout')
      .set('Idempotency-Key', 'k-123456789');
    expect(checkout.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    // The link works without being signed in (often opened on a phone).
    const token = linkToken('bea@example.com', /Confirm your email/);
    const verified = await request(app).post('/api/v1/auth/email/verify').send({ token });
    expect(verified.status).toBe(200);
    expect(verified.body.user).toMatchObject({ email: 'bea@example.com', emailVerified: true });

    expect((await agent.post('/api/v1/orgs').send({ name: 'Bea Events' })).status).toBe(201);
    // Past the gate now: the made-up event is simply not found.
    const after = await agent
      .post('/api/v1/events/64b7f0c2a1b2c3d4e5f60718/checkout')
      .set('Idempotency-Key', 'k-123456789');
    expect(after.body.error.code).not.toBe('EMAIL_NOT_VERIFIED');

    // Each link works once.
    const again = await request(app).post('/api/v1/auth/email/verify').send({ token });
    expect(again.status).toBe(400);
    expect(again.body.error.code).toBe('INVALID_LINK');
  });

  it('resends a fresh link (the old one stops working), and says when already verified', async () => {
    const { agent } = await signUp(app, 'cal@example.com', 'Cal', { verified: false });
    const first = linkToken('cal@example.com', /Confirm/);
    const resent = await agent.post('/api/v1/auth/email/verify/resend');
    expect(resent.status).toBe(202);
    expect(resent.body.status).toBe('sent');
    const second = linkToken('cal@example.com', /Confirm/);
    expect(second).not.toBe(first);

    expect(
      (await request(app).post('/api/v1/auth/email/verify').send({ token: first })).status,
    ).toBe(400);
    expect(
      (await request(app).post('/api/v1/auth/email/verify').send({ token: second })).status,
    ).toBe(200);

    const done = await agent.post('/api/v1/auth/email/verify/resend');
    expect(done.status).toBe(200);
    expect(done.body.status).toBe('already_verified');
  });

  it('rejects expired and malformed links', async () => {
    await signUp(app, 'dee@example.com', 'Dee', { verified: false });
    const token = linkToken('dee@example.com', /Confirm/);
    await AccountTokenModel.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const expired = await request(app).post('/api/v1/auth/email/verify').send({ token });
    expect(expired.body.error.code).toBe('INVALID_LINK');

    for (const bad of ['', 'short', 'has spaces in it 1234567890', 'x'.repeat(500)]) {
      const res = await request(app).post('/api/v1/auth/email/verify').send({ token: bad });
      expect(res.status).toBe(422);
    }
  });

  it('stores only a hash of each link token', async () => {
    await signUp(app, 'eve@example.com', 'Eve', { verified: false });
    const token = linkToken('eve@example.com', /Confirm/);
    const stored = await AccountTokenModel.findOne().lean();
    expect(stored!.tokenHash).not.toContain(token);
    expect(JSON.stringify(stored)).not.toContain(token);
  });

  it('can be switched off (isolated load tests)', async () => {
    const relaxed = buildTestApp({
      services,
      config: { ...testConfig, EMAIL_VERIFICATION_REQUIRED: false },
    });
    const { agent } = await signUp(relaxed, 'flo@example.com', 'Flo', { verified: false });
    expect((await agent.post('/api/v1/orgs').send({ name: 'Flo Events' })).status).toBe(201);
  });

  it('treats accounts from before verification existed as verified', async () => {
    const createdAt = new Date('2026-01-15T10:00:00Z');
    await mongoose.connection.db!.collection('users').insertOne({
      email: 'old@example.com',
      name: 'Old Timer',
      passwordHash: 'scrypt$x',
      createdAt,
      updatedAt: createdAt,
    });
    expect(await backfillEmailVerification()).toBe(1);
    const user = await UserModel.findOne({ email: 'old@example.com' }).lean();
    expect(user!.emailVerifiedAt).toEqual(createdAt);
    // New, unverified accounts are left alone, and running it again changes nothing.
    await signUp(app, 'new@example.com', 'New', { verified: false });
    expect(await backfillEmailVerification()).toBe(0);
    const fresh = await UserModel.findOne({ email: 'new@example.com' }).lean();
    expect(fresh!.emailVerifiedAt).toBeNull();
  });
});

describe('forgotten password', () => {
  it('answers the same whether or not the account exists', async () => {
    await signUp(app, 'gil@example.com', 'Gil');
    const known = await request(app)
      .post('/api/v1/auth/password/forgot')
      .send({ email: 'GIL@example.com ' });
    const unknown = await request(app)
      .post('/api/v1/auth/password/forgot')
      .send({ email: 'nobody@example.com' });
    expect(known.status).toBe(202);
    expect(unknown.status).toBe(202);
    expect(unknown.body).toEqual(known.body);
    expect(mailsTo('nobody@example.com')).toHaveLength(0);
    expect(mailsTo('gil@example.com').at(-1)!.subject).toBe('Reset your GatePass password');
  });

  it('resets the password once, signs out every device, and signs this one in', async () => {
    const { agent: laptop } = await signUp(app, 'hal@example.com', 'Hal');
    const phone = await signIn('hal@example.com');

    await request(app).post('/api/v1/auth/password/forgot').send({ email: 'hal@example.com' });
    const token = linkToken('hal@example.com', /Reset/);
    expect(mailsTo('hal@example.com').at(-1)!.text).toContain(
      'http://localhost:5173/reset-password#token=',
    );

    const browser = request.agent(app);
    const reset = await browser
      .post('/api/v1/auth/password/reset')
      .send({ token, password: NEW_PASSWORD });
    expect(reset.status).toBe(200);
    expect(reset.body.user.email).toBe('hal@example.com');
    expect((await browser.get('/api/v1/auth/me')).status).toBe(200);

    expect((await login('hal@example.com', PASSWORD)).status).toBe(401);
    expect((await login('hal@example.com', NEW_PASSWORD)).status).toBe(200);
    // Earlier sessions can't be renewed.
    expect((await laptop.post('/api/v1/auth/refresh')).status).toBe(401);
    expect((await phone.post('/api/v1/auth/refresh')).status).toBe(401);

    expect(mailsTo('hal@example.com').at(-1)!.subject).toBe('Your GatePass password was changed');
    const reused = await request(app)
      .post('/api/v1/auth/password/reset')
      .send({ token, password: 'yet-another-password' });
    expect(reused.body.error.code).toBe('INVALID_LINK');
  });

  it('only the newest reset link works, and it expires', async () => {
    await signUp(app, 'ivy@example.com', 'Ivy');
    const ask = () =>
      request(app).post('/api/v1/auth/password/forgot').send({ email: 'ivy@example.com' });
    await ask();
    const older = linkToken('ivy@example.com', /Reset/);
    await ask();
    const newer = linkToken('ivy@example.com', /Reset/);
    const reset = (token: string) =>
      request(app).post('/api/v1/auth/password/reset').send({ token, password: NEW_PASSWORD });
    expect((await reset(older)).status).toBe(400);

    await AccountTokenModel.updateMany({}, { $set: { expiresAt: new Date(Date.now() - 1) } });
    expect((await reset(newer)).body.error.code).toBe('INVALID_LINK');
  });

  it('verifies the email too: the link proved they read that inbox', async () => {
    await signUp(app, 'jo@example.com', 'Jo', { verified: false });
    await request(app).post('/api/v1/auth/password/forgot').send({ email: 'jo@example.com' });
    const token = linkToken('jo@example.com', /Reset/);
    const res = await request(app)
      .post('/api/v1/auth/password/reset')
      .send({ token, password: NEW_PASSWORD });
    expect(res.body.user.emailVerified).toBe(true);
  });

  it('enforces the password rules on the new password', async () => {
    await signUp(app, 'kit@example.com', 'Kit');
    await request(app).post('/api/v1/auth/password/forgot').send({ email: 'kit@example.com' });
    const token = linkToken('kit@example.com', /Reset/);
    const res = await request(app)
      .post('/api/v1/auth/password/reset')
      .send({ token, password: 'short' });
    expect(res.status).toBe(422);
    // A rejected password doesn't use up the link.
    const ok = await request(app)
      .post('/api/v1/auth/password/reset')
      .send({ token, password: NEW_PASSWORD });
    expect(ok.status).toBe(200);
  });
});

describe('changing the password', () => {
  it('needs the current password and a different new one', async () => {
    const { agent } = await signUp(app, 'lee@example.com', 'Lee');
    const wrong = await agent
      .post('/api/v1/auth/password/change')
      .send({ currentPassword: 'not-my-password', newPassword: NEW_PASSWORD });
    expect(wrong.status).toBe(422);
    expect(wrong.body.error.details.fieldErrors.currentPassword).toEqual(['is incorrect']);

    const same = await agent
      .post('/api/v1/auth/password/change')
      .send({ currentPassword: PASSWORD, newPassword: PASSWORD });
    expect(same.status).toBe(422);
    expect(same.body.error.details.fieldErrors.newPassword).toBeDefined();
  });

  it('keeps this device signed in and signs out the others', async () => {
    const { agent: here } = await signUp(app, 'max@example.com', 'Max');
    const elsewhere = await signIn('max@example.com');
    const res = await here
      .post('/api/v1/auth/password/change')
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(200);

    expect((await here.post('/api/v1/auth/refresh')).status).toBe(200);
    expect((await elsewhere.post('/api/v1/auth/refresh')).status).toBe(401);
    expect((await login('max@example.com', NEW_PASSWORD)).status).toBe(200);
    expect(mailsTo('max@example.com').at(-1)!.text).toContain('changed from your account settings');
  });

  it('requires signing in', async () => {
    const res = await request(app)
      .post('/api/v1/auth/password/change')
      .send({ currentPassword: PASSWORD, newPassword: NEW_PASSWORD });
    expect(res.status).toBe(401);
  });
});

describe('changing the email address', () => {
  it('confirms from the new inbox, warns the old one, and switches sign-in', async () => {
    const { agent } = await signUp(app, 'ned@example.com', 'Ned');
    const res = await agent
      .post('/api/v1/auth/email/change')
      .send({ password: PASSWORD, newEmail: 'Ned.New@Example.com' });
    expect(res.status).toBe(202);
    expect(res.body.pendingEmail).toBe('ned.new@example.com');

    // Nothing changes until the link is used.
    expect((await agent.get('/api/v1/auth/me')).body.user.email).toBe('ned@example.com');
    expect(mailsTo('ned@example.com').at(-1)!.subject).toBe(
      'Email change requested on your GatePass account',
    );

    const token = linkToken('ned.new@example.com', /Confirm your new email/);
    expect(mailsTo('ned.new@example.com').at(-1)!.text).toContain('/confirm-email#token=');
    const confirmed = await request(app).post('/api/v1/auth/email/change/confirm').send({ token });
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.user).toMatchObject({
      email: 'ned.new@example.com',
      emailVerified: true,
    });
    expect(mailsTo('ned@example.com').at(-1)!.subject).toBe(
      'Your GatePass email address was changed',
    );

    expect((await login('ned.new@example.com', PASSWORD)).status).toBe(200);
    expect((await login('ned@example.com', PASSWORD)).status).toBe(401);
  });

  it('needs the password, a different address, and one nobody else uses', async () => {
    const { agent } = await signUp(app, 'oli@example.com', 'Oli');
    await signUp(app, 'taken@example.com', 'Taken');
    const change = (body: object) => agent.post('/api/v1/auth/email/change').send(body);

    const wrong = await change({ password: 'not-my-password', newEmail: 'x@example.com' });
    expect(wrong.body.error.details.fieldErrors.password).toEqual(['is incorrect']);
    expect((await change({ password: PASSWORD, newEmail: 'oli@example.com' })).status).toBe(422);
    expect((await change({ password: PASSWORD, newEmail: 'taken@example.com' })).status).toBe(409);
  });

  it("refuses if someone else took the address before it's confirmed", async () => {
    const { agent } = await signUp(app, 'pat@example.com', 'Pat');
    await agent
      .post('/api/v1/auth/email/change')
      .send({ password: PASSWORD, newEmail: 'wanted@example.com' });
    const token = linkToken('wanted@example.com', /Confirm your new email/);
    await signUp(app, 'wanted@example.com', 'Quick');
    const res = await request(app).post('/api/v1/auth/email/change/confirm').send({ token });
    expect(res.status).toBe(409);
    expect((await agent.get('/api/v1/auth/me')).body.user.email).toBe('pat@example.com');
  });

  it('old verification links stop working once the address changes', async () => {
    const { agent } = await signUp(app, 'rae@example.com', 'Rae', { verified: false });
    const oldVerify = linkToken('rae@example.com', /Confirm your email/);
    await agent
      .post('/api/v1/auth/email/change')
      .send({ password: PASSWORD, newEmail: 'rae2@example.com' });
    await request(app)
      .post('/api/v1/auth/email/change/confirm')
      .send({ token: linkToken('rae2@example.com', /Confirm your new email/) });
    const res = await request(app).post('/api/v1/auth/email/verify').send({ token: oldVerify });
    expect(res.body.error.code).toBe('INVALID_LINK');
  });
});

describe('signing out everywhere', () => {
  it('ends every session, including this one', async () => {
    const { agent: here } = await signUp(app, 'sam@example.com', 'Sam');
    const elsewhere = await signIn('sam@example.com');
    expect((await here.post('/api/v1/auth/logout-everywhere')).status).toBe(204);
    expect((await here.post('/api/v1/auth/refresh')).status).toBe(401);
    expect((await elsewhere.post('/api/v1/auth/refresh')).status).toBe(401);
  });
});

describe('account emails', () => {
  it('escape names in HTML', async () => {
    await signUp(app, 'tom@example.com', '<img src=x onerror=alert(1)>', { verified: false });
    const [mail] = mailsTo('tom@example.com');
    expect(mail!.html).not.toContain('<img src=x');
    expect(mail!.html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('rate limits on account emails', () => {
  it('limits reset requests per targeted account', async () => {
    const limited = buildTestApp({
      services,
      rateLimiter: new RateLimiter(testRedis(), `${TEST_PREFIX}acct:`),
    });
    await signUp(limited, 'uma@example.com', 'Uma');
    const ask = (ip: string) =>
      request(limited)
        .post('/api/v1/auth/password/forgot')
        .set('X-Forwarded-For', ip)
        .send({ email: 'uma@example.com' });
    // Different addresses, same target account: still capped at 3 an hour.
    expect((await ask('10.0.0.1')).status).toBe(202);
    expect((await ask('10.0.0.2')).status).toBe(202);
    expect((await ask('10.0.0.3')).status).toBe(202);
    const fourth = await ask('10.0.0.4');
    expect(fourth.status).toBe(429);
    expect(mailsTo('uma@example.com').filter((m) => /Reset/.test(m.subject))).toHaveLength(3);
  });
});
