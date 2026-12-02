import { createHmac, scrypt } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAccessTokenSigner } from '../src/modules/auth/tokens.js';

const SECRET = 'access-secret-for-token-tests-0123456789';
const signer = createAccessTokenSigner(SECRET, 900);

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString('base64url');
/** Builds a token by hand, so tests control every field. */
function forge(header: object, claims: object, secret = SECRET) {
  const body = `${b64(header)}.${b64(claims)}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}
const now = () => Math.floor(Date.now() / 1000);
const good = () => ({
  sub: 'user-1',
  iss: 'gatepass',
  aud: 'gatepass-api',
  iat: now(),
  exp: now() + 60,
});

afterEach(() => vi.useRealTimers());

describe('access tokens', () => {
  it('round-trips a user id as a standard HS256 JWT', async () => {
    const token = await signer.sign('64b7f0c2a1b2c3d4e5f60718');
    const [header, payload] = token
      .split('.')
      .slice(0, 2)
      .map((p) => JSON.parse(Buffer.from(p, 'base64url').toString()));
    expect(header).toEqual({ alg: 'HS256', typ: 'JWT' });
    expect(payload).toMatchObject({
      sub: '64b7f0c2a1b2c3d4e5f60718',
      iss: 'gatepass',
      aud: 'gatepass-api',
    });
    expect(payload.exp - payload.iat).toBe(900);
    expect(await signer.verify(token)).toBe('64b7f0c2a1b2c3d4e5f60718');
  });

  it('accepts tokens issued before this change (header without typ)', async () => {
    expect(await signer.verify(forge({ alg: 'HS256' }, good()))).toBe('user-1');
  });

  it('rejects tampering, other keys, and other algorithms', async () => {
    const token = await signer.sign('user-1');
    const [h, , s] = token.split('.');
    const swapped = `${h}.${b64({ ...good(), sub: 'admin' })}.${s}`;
    expect(await signer.verify(swapped)).toBeNull();
    expect(
      await signer.verify(forge({ alg: 'HS256' }, good(), 'some-other-secret-value-0000')),
    ).toBeNull();
    // alg "none" with an empty signature, and an algorithm switch.
    expect(await signer.verify(`${b64({ alg: 'none' })}.${b64(good())}.`)).toBeNull();
    expect(await signer.verify(forge({ alg: 'HS512' }, good()))).toBeNull();
    expect(await signer.verify(forge({ alg: 'HS256', crit: ['b64'] }, good()))).toBeNull();
  });

  it('checks expiry, not-before, issuer, audience and subject', async () => {
    expect(await signer.verify(forge({ alg: 'HS256' }, { ...good(), exp: now() - 1 }))).toBeNull();
    expect(await signer.verify(forge({ alg: 'HS256' }, { ...good(), exp: undefined }))).toBeNull();
    expect(await signer.verify(forge({ alg: 'HS256' }, { ...good(), nbf: now() + 60 }))).toBeNull();
    expect(
      await signer.verify(forge({ alg: 'HS256' }, { ...good(), iss: 'someone-else' })),
    ).toBeNull();
    expect(
      await signer.verify(forge({ alg: 'HS256' }, { ...good(), aud: 'other-api' })),
    ).toBeNull();
    expect(
      await signer.verify(forge({ alg: 'HS256' }, { ...good(), aud: ['x', 'gatepass-api'] })),
    ).toBe('user-1');
    expect(await signer.verify(forge({ alg: 'HS256' }, { ...good(), sub: 42 }))).toBeNull();

    const token = await signer.sign('user-1');
    vi.useFakeTimers();
    vi.setSystemTime(Date.now() + 901_000);
    expect(await signer.verify(token)).toBeNull();
  });

  it('rejects malformed input without throwing', async () => {
    for (const junk of [
      '',
      'a.b',
      'a.b.c.d',
      'not a token',
      '...',
      `${'a'.repeat(5000)}.b.c`,
      'é.é.é',
    ]) {
      expect(await signer.verify(junk)).toBeNull();
    }
    const notObject = `${Buffer.from('[1]').toString('base64url')}.${b64(good())}.x`;
    expect(await signer.verify(notObject)).toBeNull();
  });

  it('does not queue behind password hashing on the libuv threadpool', async () => {
    // Saturate the threadpool the way a burst of sign-ins does.
    const hashes = Array.from(
      { length: 12 },
      () =>
        new Promise((resolve) =>
          scrypt('pw', 'salt', 64, { N: 2 ** 15, r: 8, p: 1, maxmem: 64 << 20 }, resolve),
        ),
    );
    const token = await signer.sign('user-1');
    const started = performance.now();
    expect(await signer.verify(token)).toBe('user-1');
    const elapsed = performance.now() - started;
    await Promise.all(hashes);
    expect(elapsed).toBeLessThan(20);
  });
});
