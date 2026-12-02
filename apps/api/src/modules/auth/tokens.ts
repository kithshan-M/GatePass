import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ISSUER = 'gatepass';
const AUDIENCE = 'gatepass-api';

export interface AccessTokenSigner {
  sign(userId: string): Promise<string>;
  /** Returns the user id, or null when the token is invalid or expired. */
  verify(token: string): Promise<string | null>;
}

const b64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function parseJson(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * HS256 JWTs signed and verified with synchronous node:crypto HMAC.
 *
 * Deliberately not WebCrypto (which libraries like jose use): Node runs
 * WebCrypto on the libuv threadpool, the same four threads that hash
 * passwords. A burst of sign-ins then queued every authenticated request
 * (seat holds, checkout, payment) behind ~100 ms scrypt jobs; under load
 * tests verification went from 2 ms to seconds. An HMAC over a few hundred
 * bytes takes microseconds, so doing it inline is the cheaper choice.
 *
 * Tokens are standard compact JWTs: { alg: HS256 } header, sub/iss/aud/iat/exp.
 */
export function createAccessTokenSigner(secret: string, ttlSeconds: number): AccessTokenSigner {
  const key = Buffer.from(secret, 'utf8');
  const mac = (data: string) => createHmac('sha256', key).update(data).digest();

  const signSync = (userId: string) => {
    const now = Math.floor(Date.now() / 1000);
    const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
    const payload = b64url(
      JSON.stringify({ sub: userId, iss: ISSUER, aud: AUDIENCE, iat: now, exp: now + ttlSeconds }),
    );
    return `${header}.${payload}.${b64url(mac(`${header}.${payload}`))}`;
  };

  const verifySync = (token: string): string | null => {
    if (typeof token !== 'string' || token.length > 4096) return null;
    const parts = token.split('.');
    if (parts.length !== 3 || !parts.every((p) => BASE64URL.test(p))) return null;
    const [h, p, s] = parts as [string, string, string];

    const header = parseJson(h);
    // Only HS256 — never "none" or an algorithm the caller picks — and no
    // critical extensions we don't understand.
    if (!header || header.alg !== 'HS256' || 'crit' in header) return null;

    const expected = mac(`${h}.${p}`);
    const actual = Buffer.from(s, 'base64url');
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;

    const claims = parseJson(p);
    if (!claims) return null;
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== ISSUER) return null;
    const aud = claims.aud;
    if (!(aud === AUDIENCE || (Array.isArray(aud) && aud.includes(AUDIENCE)))) return null;
    if (typeof claims.exp !== 'number' || claims.exp <= now) return null;
    if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > now)) {
      return null;
    }
    return typeof claims.sub === 'string' && claims.sub.length > 0 ? claims.sub : null;
  };

  return {
    sign: async (userId) => signSync(userId),
    verify: async (token) => verifySync(token),
  };
}

/** Refresh tokens are opaque random strings; only their hash is stored. */
export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
