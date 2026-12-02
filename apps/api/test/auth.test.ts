import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { SessionModel } from '../src/modules/auth/session.model.js';
import { PASSWORD, buildTestApp, parseSetCookie, signUp } from './helpers.js';

const app = buildTestApp();
const api = '/api/v1/auth';

describe('POST /auth/register', () => {
  it('creates the user, normalizes the email and sets auth cookies', async () => {
    const res = await request(app)
      .post(`${api}/register`)
      .send({ email: '  Ada@Example.COM ', name: 'Ada', password: PASSWORD });

    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'ada@example.com', name: 'Ada' });
    expect(res.body.user).not.toHaveProperty('passwordHash');

    const cookies = parseSetCookie(res.headers['set-cookie']);
    expect(cookies.gp_access?.attrs).toEqual(
      expect.arrayContaining(['httponly', 'samesite=lax', 'path=/']),
    );
    expect(cookies.gp_refresh?.attrs).toEqual(
      expect.arrayContaining(['httponly', 'samesite=lax', 'path=/api/v1/auth']),
    );
    // The session hint is readable by the web app and carries no secret.
    // Holds only when the access token expires, so the app can renew it in time.
    const accessExpiresAt = Number(cookies.gp_session?.value);
    expect(accessExpiresAt - Date.now()).toBeGreaterThan(890_000);
    expect(accessExpiresAt - Date.now()).toBeLessThanOrEqual(900_000);
    expect(cookies.gp_session?.attrs).toEqual(expect.arrayContaining(['path=/', 'samesite=lax']));
    expect(cookies.gp_session?.attrs).not.toContain('httponly');
  });

  it('rejects a duplicate email regardless of case', async () => {
    await signUp(app, 'ada@example.com');
    const res = await request(app)
      .post(`${api}/register`)
      .send({ email: 'ADA@example.com', name: 'Ada 2', password: PASSWORD });
    expect(res.status).toBe(409);
  });

  it('validates input', async () => {
    const res = await request(app)
      .post(`${api}/register`)
      .send({ email: 'not-an-email', name: '', password: 'short' });
    expect(res.status).toBe(422);
    expect(Object.keys(res.body.error.details.fieldErrors).sort()).toEqual([
      'email',
      'name',
      'password',
    ]);
  });
});

describe('POST /auth/login', () => {
  beforeEach(async () => {
    await signUp(app, 'ada@example.com');
  });

  it('signs in with the right password', async () => {
    const res = await request(app)
      .post(`${api}/login`)
      .send({ email: 'ADA@example.com', password: PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('ada@example.com');
    expect(parseSetCookie(res.headers['set-cookie'])).toHaveProperty('gp_access');
  });

  it('gives the same error for a wrong password and an unknown email', async () => {
    const wrong = await request(app)
      .post(`${api}/login`)
      .send({ email: 'ada@example.com', password: 'wrong-password' });
    const unknown = await request(app)
      .post(`${api}/login`)
      .send({ email: 'nobody@example.com', password: PASSWORD });
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(wrong.body.error.message).toBe(unknown.body.error.message);
  });
});

describe('GET /auth/me', () => {
  it('requires authentication', async () => {
    const res = await request(app).get(`${api}/me`);
    expect(res.status).toBe(401);
  });

  it('rejects a tampered access token', async () => {
    const res = await request(app)
      .get(`${api}/me`)
      .set('Cookie', 'gp_access=eyJhbGciOiJIUzI1NiJ9.e30.x');
    expect(res.status).toBe(401);
  });

  it('returns the user and their memberships', async () => {
    const { agent } = await signUp(app, 'ada@example.com');
    await agent.post('/api/v1/orgs').send({ name: 'Ada Events' });

    const res = await agent.get(`${api}/me`);
    expect(res.status).toBe(200);
    expect(res.body.user.email).toBe('ada@example.com');
    expect(res.body.memberships).toEqual([
      { org: expect.objectContaining({ name: 'Ada Events', slug: 'ada-events' }), role: 'owner' },
    ]);
  });
});

describe('refresh token rotation', () => {
  it('issues a new refresh token and revokes the old one', async () => {
    const register = await request(app)
      .post(`${api}/register`)
      .send({ email: 'ada@example.com', name: 'Ada', password: PASSWORD });
    const first = parseSetCookie(register.headers['set-cookie']).gp_refresh!.value;

    const refreshed = await request(app)
      .post(`${api}/refresh`)
      .set('Cookie', `gp_refresh=${first}`);
    expect(refreshed.status).toBe(200);
    const second = parseSetCookie(refreshed.headers['set-cookie']).gp_refresh!.value;
    expect(second).not.toBe(first);

    const third = await request(app).post(`${api}/refresh`).set('Cookie', `gp_refresh=${second}`);
    expect(third.status).toBe(200);
  });

  it('revokes the whole session family when a used token is replayed', async () => {
    const register = await request(app)
      .post(`${api}/register`)
      .send({ email: 'ada@example.com', name: 'Ada', password: PASSWORD });
    const stolen = parseSetCookie(register.headers['set-cookie']).gp_refresh!.value;

    // The legitimate client rotates...
    const legit = await request(app).post(`${api}/refresh`).set('Cookie', `gp_refresh=${stolen}`);
    const current = parseSetCookie(legit.headers['set-cookie']).gp_refresh!.value;

    // ...then an attacker replays the old token.
    const replay = await request(app).post(`${api}/refresh`).set('Cookie', `gp_refresh=${stolen}`);
    expect(replay.status).toBe(401);

    // The legitimate client's newer token is now dead too.
    const after = await request(app).post(`${api}/refresh`).set('Cookie', `gp_refresh=${current}`);
    expect(after.status).toBe(401);
    expect(await SessionModel.countDocuments({ revokedAt: null })).toBe(0);
  });

  it('rejects a missing or unknown refresh token and clears cookies', async () => {
    expect((await request(app).post(`${api}/refresh`)).status).toBe(401);
    const res = await request(app).post(`${api}/refresh`).set('Cookie', 'gp_refresh=bogus');
    expect(res.status).toBe(401);
    expect(parseSetCookie(res.headers['set-cookie']).gp_refresh?.value).toBe('');
  });

  it('works through a cookie agent end to end', async () => {
    const { agent } = await signUp(app, 'ada@example.com');
    expect((await agent.post(`${api}/refresh`)).status).toBe(200);
    expect((await agent.get(`${api}/me`)).status).toBe(200);
  });
});

describe('POST /auth/logout', () => {
  it('revokes the session and clears cookies', async () => {
    const { agent } = await signUp(app, 'ada@example.com');
    const res = await agent.post(`${api}/logout`);
    expect(res.status).toBe(204);
    expect(parseSetCookie(res.headers['set-cookie']).gp_session?.value).toBe('');
    expect(await SessionModel.countDocuments({ revokedAt: null })).toBe(0);
    expect((await agent.get(`${api}/me`)).status).toBe(401);
    expect((await agent.post(`${api}/refresh`)).status).toBe(401);
  });

  it('succeeds without a session', async () => {
    expect((await request(app).post(`${api}/logout`)).status).toBe(204);
  });
});

describe('CSRF origin check', () => {
  it('blocks state-changing requests from other origins', async () => {
    const res = await request(app)
      .post(`${api}/login`)
      .set('Origin', 'https://evil.example')
      .send({ email: 'a@b.com', password: 'x' });
    expect(res.status).toBe(403);
  });

  it('allows the configured web origin', async () => {
    const res = await request(app)
      .post(`${api}/register`)
      .set('Origin', 'http://localhost:5173')
      .send({ email: 'ada@example.com', name: 'Ada', password: PASSWORD });
    expect(res.status).toBe(201);
  });
});
